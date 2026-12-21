// 推送分两档（relay/src/unreadpush.ts、devicepush.ts）：等你处理的（工人 / 事项在等你）单独推、level=ask，不合进未读；
// App 设置页“发一条测试通知”（push-ws 上的 {t:'test'}）只发给这台设备、level=ask，10 秒内只发一次。
// 用法（在仓库根目录）：node relay/test/e2e-pushlevel.mjs relay
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
const RELAY = process.argv[2];
const port = await new Promise((r) => { const s = net.createServer(); s.listen(0, () => { const p = s.address().port; s.close(() => r(p)); }); });
const data = fs.mkdtempSync(path.join(os.tmpdir(), 'e2e-data-'));
const env = { ...process.env, PORT: String(port), DATA_DIR: data, RELAY_SECRET: 'x'.repeat(40), RELAY_PASSWORD: 'pw123456', RELAY_AGENT_TOKEN: 'agtok-123456', SECRETARY_RELAY_DELAY_MS: '50', LEAD_BATCH_MS: '50', LEAD_BATCH_MAX_MS: '100', SUPERVISOR_AWAY_MS: '0', PUSH_WS_QUERY_TOKEN: '1' };
const relay = spawn('npx', ['tsx', 'src/server.ts'], { cwd: RELAY, env, stdio: ['ignore', 'pipe', 'pipe'] });
let log = '';
relay.stdout.on('data', (d) => (log += d));
relay.stderr.on('data', (d) => (log += d));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let ok = 0, bad = 0;
const check = (cond, name, extra) => { if (cond) { ok++; console.log('✔', name); } else { bad++; console.log('✘', name, extra ?? ''); } };
for (let i = 0; i < 100; i++) { try { await fetch(`http://127.0.0.1:${port}/api/version`); break; } catch { await sleep(200); } }

// 假 agent
const agentMsgs = [];
const agent = new WebSocket(`ws://127.0.0.1:${port}/ws?role=agent&token=agtok-123456`);
const replies = new Map();
agent.onmessage = (e) => {
  const m = JSON.parse(e.data);
  agentMsgs.push(m);
  if (m.t === 'sup_reply') replies.get(m.reqId)?.(m);
  else if (m.reqId && m.t !== 'sup_run') agent.send(JSON.stringify({ t: 'reply', reqId: m.reqId, ok: true, data: {} }));
};
await new Promise((r) => (agent.onopen = r));
agent.send(JSON.stringify({ t: 'hello', machine: { id: 'mac', name: '家里Mac' }, projects: [{ id: 'p1', name: 'proj', path: '/tmp/proj', isGit: true }], running: [], features: ['secretary', 'supervisor', 'files', 'report_status', 'worktree'] }));
let rq = 0;
const call = (roundId, tool, args) => new Promise((r) => { const reqId = `c${++rq}`; replies.set(reqId, r); agent.send(JSON.stringify({ t: 'sup_call', reqId, roundId, tool, args })); });
const done = (roundId) => agent.send(JSON.stringify({ t: 'sup_done', roundId, ok: true, text: '' }));
const waitFor = async (pred, what, ms = 5000) => { const t0 = Date.now(); let seen = 0; while (Date.now() - t0 < ms) { const m = agentMsgs.slice(seen).find(pred); if (m) { agentMsgs.splice(agentMsgs.indexOf(m), 1); return m; } await sleep(30); } throw new Error('等不到 ' + what + '\n' + log.slice(-2000)); };

// 假网页
const login = await (await fetch(`http://127.0.0.1:${port}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: 'admin', password: 'pw123456' }) })).json();

const client = new WebSocket(`ws://127.0.0.1:${port}/ws?role=client&token=${login.token}`);
const cmsgs = [];
client.onmessage = (e) => cmsgs.push(JSON.parse(e.data));
await new Promise((r) => (client.onopen = r));
await sleep(200);
const csend = (m) => client.send(JSON.stringify(m));
const creply = async (m) => { const reqId = `r${++rq}`; csend({ ...m, reqId }); for (let i = 0; i < 100; i++) { const x = cmsgs.find((y) => y.reqId === reqId); if (x) return x; await sleep(30); } throw new Error('网页请求没回复 ' + m.t); };

const dev = await (await fetch(`http://127.0.0.1:${port}/api/push/devices`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${login.token}` }, body: JSON.stringify({ deviceId: 'test-phone-1', platform: 'android' }) })).json();
const dev2 = await (await fetch(`http://127.0.0.1:${port}/api/push/devices`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${login.token}` }, body: JSON.stringify({ deviceId: 'test-phone-2', platform: 'android' }) })).json();
const phone = (token, id) => {
  const p = { pushes: [] };
  p.ws = new WebSocket(`ws://127.0.0.1:${port}/push-ws?token=${token}`);
  p.ws.onmessage = (e) => { const m = JSON.parse(e.data); if (m.t === 'push') { p.pushes.push(m); p.ws.send(JSON.stringify({ t: 'ack', id: m.id })); } };
  p.ready = new Promise((r) => (p.ws.onopen = () => { p.ws.send(JSON.stringify({ t: 'hello', deviceId: id, platform: 'android', appVersion: 'test', features: ['clear', 'level'] })); r(); }));
  return p;
};
const p1 = phone(dev.token, 'test-phone-1');
const p2 = phone(dev2.token, 'test-phone-2');
await p1.ready; await p2.ready;
const waitPush = async (p, pred, what) => { for (let i = 0; i < 150; i++) { const x = p.pushes.find(pred); if (x) return x; await sleep(30); } throw new Error('等不到推送 ' + what + '\n' + JSON.stringify(p.pushes)); };

try {
  // 等你处理：工人停下来等你
  const cs = await creply({ t: 'create_session', projectId: 'mac/p1', text: '整理一下日志' });
  const W = cs.data?.session?.id;
  await waitFor((m) => m.t === 'run' && m.sessionId === W, '工人开始');
  agent.send(JSON.stringify({ t: 'event', sessionId: W, event: { kind: 'status', state: 'running' } }));
  agent.send(JSON.stringify({ t: 'event', sessionId: W, event: { kind: 'status', state: 'idle' } }));
  const pw = await waitPush(p1, (x) => x.tag === `s:${W}`, '等你处理的推送');
  check(pw.level === 'ask', '等你处理的推送：level=ask', JSON.stringify(pw));
  check(pw.title !== 'Awen' && !/条未读/.test(pw.title) && pw.url === `/#/s/${W}`, '照原文单独推，不合进未读', JSON.stringify(pw));
  check(!pw.lines && pw.count == null, '等你处理的不带汇总几行 / 条数', JSON.stringify(pw));

  // 测试通知：只发给发请求的那台
  const n2 = p2.pushes.length;
  p1.ws.send(JSON.stringify({ t: 'test' }));
  const t1 = await waitPush(p1, (x) => x.tag === 'test', '测试通知');
  check(t1.level === 'ask' && /测试/.test(t1.title), '测试通知走等你处理那一档', JSON.stringify(t1));
  await sleep(300);
  check(p2.pushes.length === n2, '别的手机收不到这条测试通知', JSON.stringify(p2.pushes.slice(n2)));
  const c1 = p1.pushes.filter((x) => x.tag === 'test').length;
  p1.ws.send(JSON.stringify({ t: 'test' }));
  await sleep(400);
  check(p1.pushes.filter((x) => x.tag === 'test').length === c1, '10 秒内再点不重复发');
} catch (err) { bad++; console.log('✘ 出错', err.message); }
console.log(`\n${ok} 通过，${bad} 失败`);
relay.kill();
await new Promise((r) => (relay.exitCode != null ? r() : relay.once('exit', r)));
fs.rmSync(data, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
process.exit(bad ? 1 : 0);
