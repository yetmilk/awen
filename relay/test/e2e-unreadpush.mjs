// 普通消息合成“N 条未读消息”（relay/src/unreadpush.ts）：Awen 聊天有未读时，触发推送的事推出去的是未读条数 + 最新几条（同一个 tag，新的替换旧的，level=info）；
// 在别的设备上读完了 → 手机上这条推送清掉。用法（在仓库根目录）：node relay/test/e2e-unreadpush.mjs relay
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
const RELAY = process.argv[2];
const port = await new Promise((r) => { const s = net.createServer(); s.listen(0, () => { const p = s.address().port; s.close(() => r(p)); }); });
const data = fs.mkdtempSync(path.join(os.tmpdir(), 'e2e-data-'));
const env = { ...process.env, PORT: String(port), DATA_DIR: data, RELAY_SECRET: 'x'.repeat(40), RELAY_PASSWORD: 'pw123456', RELAY_AGENT_TOKEN: 'agtok-123456', SECRETARY_RELAY_DELAY_MS: '50', LEAD_BATCH_MS: '50', LEAD_BATCH_MAX_MS: '100', SUPERVISOR_AWAY_MS: '0', PUSH_WS_QUERY_TOKEN: '1', AUTO_UPDATE_AGENTS: '0' };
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
  if (m.t === 'sup_reply') return replies.get(m.reqId)?.(m);
  // 事项都由 Awen 看管（12-21）：她的判断轮代答——执行 AI 说整件事做完了就验收通过，其他不动
  if (m.t === 'sup_run' && m.trigger === 'manager') return agent.send(JSON.stringify({ t: 'sup_done', roundId: m.roundId, ok: true,
    text: JSON.stringify(/整件事做完/.test(JSON.parse(m.prompt).why ?? '') ? { action: 'done', reason: '核对过' } : { action: 'none' }) }));
  agentMsgs.push(m);
  if (m.t === 'git' && m.op === 'info') return agent.send(JSON.stringify({ t: 'reply', reqId: m.reqId, ok: true, data: { mode: 'worktree', dirty: 0, ahead: 0, gh: false } }));
  if (m.reqId && m.t !== 'sup_run') agent.send(JSON.stringify({ t: 'reply', reqId: m.reqId, ok: true, data: {} }));
};
await new Promise((r) => (agent.onopen = r));
agent.send(JSON.stringify({ t: 'hello', machine: { id: 'mac', name: '家里Mac' }, projects: [{ id: 'p1', name: 'proj', path: '/tmp/proj', isGit: true }], running: [], features: ['secretary', 'supervisor', 'files', 'report_status', 'worktree', 'manager'] }));
let rq = 0;
const call = (roundId, tool, args) => new Promise((r) => { const reqId = `c${++rq}`; replies.set(reqId, r); agent.send(JSON.stringify({ t: 'sup_call', reqId, roundId, tool, args })); });
const done = (roundId) => agent.send(JSON.stringify({ t: 'sup_done', roundId, ok: true, text: '' }));
const waitFor = async (pred, what, ms = 5000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { const m = agentMsgs.find(pred); if (m) { agentMsgs.splice(agentMsgs.indexOf(m), 1); return m; } await sleep(30); } throw new Error('等不到 ' + what + '\n' + log.slice(-2000)); };

// 假网页
const login = await (await fetch(`http://127.0.0.1:${port}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: 'admin', password: 'pw123456' }) })).json();
const client = new WebSocket(`ws://127.0.0.1:${port}/ws?role=client&token=${login.token}`);
const cmsgs = [];
client.onmessage = (e) => cmsgs.push(JSON.parse(e.data));
await new Promise((r) => (client.onopen = r));
const csend = (m) => client.send(JSON.stringify(m));
const creply = async (m) => { const reqId = `r${++rq}`; csend({ ...m, reqId }); for (let i = 0; i < 100; i++) { const x = cmsgs.find((y) => y.reqId === reqId); if (x) return x; await sleep(30); } throw new Error('网页请求没回复 ' + m.t); };

// 假手机：收推送帧
const dev = await (await fetch(`http://127.0.0.1:${port}/api/push/devices`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${login.token}` }, body: JSON.stringify({ deviceId: 'test-phone-1', platform: 'android' }) })).json();
const pushes = [];
const clears = [];
const pws = new WebSocket(`ws://127.0.0.1:${port}/push-ws?token=${dev.token}`);
pws.onmessage = (e) => { const m = JSON.parse(e.data); if (m.t === 'push' || m.t === 'clear') { if (m.t === "push") pushes.push(m); else clears.push(m); pws.send(JSON.stringify({ t: 'ack', id: m.id })); } };
await new Promise((r) => (pws.onopen = r));
pws.send(JSON.stringify({ t: 'hello', deviceId: 'test-phone-1', platform: 'android', appVersion: 'test', features: ['clear'] }));

const supMsgs = () => cmsgs.filter((m) => m.t === 'events').flatMap((m) => m.events).filter((e) => e.kind === 'sup_msg');
const waitSup = async (pred, what, ms = 4000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { const e = supMsgs().find(pred); if (e) return e; await sleep(30); } throw new Error('等不到秘书聊天里的 ' + what + '\n' + log.slice(-1500)); };
const ev = (sessionId, event) => agent.send(JSON.stringify({ t: 'event', sessionId, event }));
try {
  // 你在 Awen 聊天里交代的两件事先后有了结果：第一件推结果，之后 Awen 聊天有未读，推的是“你有 N 条未读消息”，N 跟着涨
  async function bigNews(title, key) {
    csend({ t: 'sup_send', text: '帮我查 ' + key });
    const sec = await waitFor((m) => m.t === 'sup_run' && m.role === 'secretary' && m.trigger === 'user', key + ' 秘书轮');
    const ct = await call(sec.roundId, 'create_task', { title: '查 ' + key, text: '查 ' + key, project: 'proj' });
    done(sec.roundId);
    if (!ct.ok) throw new Error('create_task ' + ct.error);
    const run = await waitFor((m) => m.t === 'run', key + ' 第一轮');
    ev(run.sessionId, { kind: 'status', state: 'running' });
    ev(run.sessionId, { kind: 'report', status: 'done', goalDone: true, text: title });
    ev(run.sessionId, { kind: 'status', state: 'idle' });
    await sleep(600);
  }
  await bigNews('推送测试：先有一件结果', 'k0');
  const p0 = pushes.length;
  await bigNews('推送测试：第一件大事', 'k1');
  const a = pushes.slice(p0).at(-1);
  check(a && /^\d+ 条未读消息$/.test(a.title) && a.level === 'info' && a.tag === 'unread' && a.url === '/#/sup' && a.count >= 1, '推送是“N 条未读消息”、普通那一档，点了进 Awen 聊天', JSON.stringify(a));
  check(a && a.body && Array.isArray(a.lines) && a.lines[0] === a.body, '正文是 Awen 聊天里最新那条，展开列最近几条', JSON.stringify(a));
  const n1 = a.count;
  await bigNews('推送测试：第二件大事', 'k2');
  const b = pushes.at(-1);
  const n2 = b.count;
  check(b.tag === 'unread' && n2 > n1, '又来一件：同一个 tag，条数跟着涨', JSON.stringify({ n1, b }));
  const sup = cmsgs.filter((m) => m.supervisor).at(-1)?.supervisor;
  // 事项结果是先推送、Awen 再说那一条（sayAsAwen），推送时数的是之前的未读：不会多于 Awen 聊天里的未读数
  check(sup && n2 <= sup.unread, '条数不多于 Awen 聊天里的未读数', JSON.stringify({ n2, unread: sup?.unread }));
  // 在网页上读完了：手机上这条清掉
  const c0 = clears.length;
  csend({ t: 'sup_read' });
  await sleep(500);
  check(clears.slice(c0).some((m) => m.tag === 'unread'), '读完了：手机上“未读消息”那条推送清掉', JSON.stringify(clears.slice(c0)));
} catch (err) { bad++; console.log('✘ 出错', err.message); }
console.log(`\n${ok} 通过，${bad} 失败`);
relay.kill();
await new Promise((r) => (relay.exitCode != null ? r() : relay.once('exit', r)));
fs.rmSync(data, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
process.exit(bad ? 1 : 0);
