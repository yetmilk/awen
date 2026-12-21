// 端到端：等你决定的事放久了还没处理，再推送一次（relay/src/nudge.ts）；12-19 起事情都在“待你处理”里，开始等和再提都不往 Awen 聊天里发（chatroute.ts）。真 relay + 假 agent / 假网页。
// 用法（在仓库根目录）：node relay/test/e2e-nudge.mjs relay
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
const RELAY = process.argv[2];
const port = await new Promise((r) => { const s = net.createServer(); s.listen(0, () => { const p = s.address().port; s.close(() => r(p)); }); });
const data = fs.mkdtempSync(path.join(os.tmpdir(), 'e2e-data-'));
const env = { ...process.env, PORT: String(port), DATA_DIR: data, RELAY_SECRET: 'x'.repeat(40), RELAY_PASSWORD: 'pw123456', RELAY_AGENT_TOKEN: 'agtok-123456', SECRETARY_RELAY_DELAY_MS: '50', LEAD_BATCH_MS: '50', LEAD_BATCH_MAX_MS: '100', SUPERVISOR_AWAY_MS: '0', ASK_NUDGE_MS: '2500', ASK_NUDGE_TICK_MS: '300', ASK_NUDGE_QUIET: 'off' };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let ok = 0, bad = 0;
const check = (cond, name, extra) => { if (cond) { ok++; console.log('✔', name); } else { bad++; console.log('✘', name, extra ?? ''); } };
let log = '';
let relay;
async function start() {
  relay = spawn('npx', ['tsx', 'src/server.ts'], { cwd: RELAY, env, stdio: ['ignore', 'pipe', 'pipe'] });
  relay.stdout.on('data', (d) => (log += d));
  relay.stderr.on('data', (d) => (log += d));
  for (let i = 0; i < 100; i++) { try { await fetch(`http://127.0.0.1:${port}/api/version`); return; } catch { await sleep(200); } }
}
async function stop() {
  const gone = new Promise((r) => relay.once('exit', r));
  relay.kill();
  await gone;
}

let rq = 0;
async function connectAgent() {
  const a = { msgs: [], replies: new Map() };
  a.ws = new WebSocket(`ws://127.0.0.1:${port}/ws?role=agent&token=agtok-123456`);
  a.ws.onmessage = (e) => {
    const m = JSON.parse(e.data);
    a.msgs.push(m);
    if (m.t === 'sup_reply') a.replies.get(m.reqId)?.(m);
    else if (m.reqId && m.t !== 'sup_run') a.ws.send(JSON.stringify({ t: 'reply', reqId: m.reqId, ok: true, data: {} }));
  };
  await new Promise((r) => (a.ws.onopen = r));
  a.ws.send(JSON.stringify({ t: 'hello', machine: { id: 'mac', name: '家里Mac' }, projects: [{ id: 'p1', name: 'proj', path: '/tmp/proj', isGit: true }], running: [], features: ['secretary', 'supervisor', 'files', 'report_status', 'worktree'] }));
  a.call = (roundId, tool, args) => new Promise((r) => { const reqId = `c${++rq}`; a.replies.set(reqId, r); a.ws.send(JSON.stringify({ t: 'sup_call', reqId, roundId, tool, args })); });
  a.done = (roundId) => a.ws.send(JSON.stringify({ t: 'sup_done', roundId, ok: true, text: '' }));
  a.waitFor = async (pred, what, ms = 5000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { const m = a.msgs.find(pred); if (m) { a.msgs.splice(a.msgs.indexOf(m), 1); return m; } await sleep(30); } throw new Error('等不到 ' + what + '\n' + log.slice(-1500)); };
  return a;
}
async function connectClient(token) {
  const c = { msgs: [] };
  c.ws = new WebSocket(`ws://127.0.0.1:${port}/ws?role=client&token=${token}`);
  c.ws.onmessage = (e) => c.msgs.push(JSON.parse(e.data));
  await new Promise((r) => (c.ws.onopen = r));
  await sleep(200);
  c.send = (m) => c.ws.send(JSON.stringify(m));
  c.reply = async (m) => { const reqId = `r${++rq}`; c.send({ ...m, reqId }); for (let i = 0; i < 100; i++) { const x = c.msgs.find((y) => y.reqId === reqId); if (x) return x; await sleep(30); } throw new Error('网页请求没回复 ' + m.t); };
  c.reminds = (id) => c.msgs.filter((m) => m.t === 'events').flatMap((m) => m.events).filter((e) => e.kind === 'sup_msg' && e.alert && (!id || e.cards?.includes(id)));
  return c;
}

try {
  await start();
  const login = await (await fetch(`http://127.0.0.1:${port}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: 'admin', password: 'pw123456' }) })).json();
  const agent = await connectAgent();
  const web = await connectClient(login.token);
  web.send({ t: 'sup_presence', present: true });
  await sleep(200);
  const c = await web.reply({ t: 'task_create', title: '事项A', text: '事项A', projectId: 'mac/p1', machineId: 'mac' });
  const sid = c.data?.task?.sessionIds?.[0] ?? c.task?.sessionIds?.[0];
  await agent.waitFor((m) => m.t === 'run' && m.sessionId === sid, '第一轮');
  await sleep(150);
  const ev = (event) => agent.ws.send(JSON.stringify({ t: 'event', sessionId: sid, event }));
  ev({ kind: 'status', state: 'running' });
  ev({ kind: 'report', status: 'needs_decision', text: 'A 用远程还是近战？', options: ['远程', '近战'] });
  ev({ kind: 'status', state: 'idle' });
  await sleep(800);
  check(web.reminds(sid).length === 0, '开始等：不往 Awen 聊天里发（在待你处理里，推送照发）', JSON.stringify(web.reminds(sid)).slice(0, 300));
  check(web.msgs.some((m) => m.t === 'session' && m.session.id === sid && m.session.pending?.kind === 'decision'), '待你处理里有这件（会话的待处理）');
  await sleep(2800);
  check(/\[nudge\].*再提一次/.test(log), '等够了还没处理：再推送一次（日志有 [nudge]）', log.slice(-800));
  check(web.reminds(sid).length === 0, '再提也不往 Awen 聊天里发', JSON.stringify(web.reminds(sid)).slice(0, 500));
  await sleep(2500);
  check((log.match(/\[nudge\].*再提一次/g) ?? []).length === 1, '同一段等待只再提一次');
  check(fs.existsSync(path.join(data, 'nudges.json')), '再提记录写盘了（重启后不重复）');
} catch (err) { bad++; console.log('✘', err.message); }
console.log(`\n${ok} 通过，${bad} 失败`);
relay?.kill();
fs.rmSync(data, { recursive: true, force: true });
process.exit(bad ? 1 : 0);
