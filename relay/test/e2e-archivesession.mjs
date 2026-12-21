// 端到端：Awen 的 archive_session 工具（和网页手动归档走同一个 setArchived）：在跑的不能归档；停了能归档、待处理清掉；已归档返回 already；没关的事项里的会话不能单独归档
// 用法（在仓库根目录）：node relay/test/e2e-archivesession.mjs relay
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
const RELAY = process.argv[2] ?? 'relay';
const port = await new Promise((r) => { const s = net.createServer(); s.listen(0, () => { const p = s.address().port; s.close(() => r(p)); }); });
const data = fs.mkdtempSync(path.join(os.tmpdir(), 'e2e-archivesession-'));
const env = { ...process.env, PORT: String(port), DATA_DIR: data, RELAY_SECRET: 'x'.repeat(40), RELAY_PASSWORD: 'pw123456', RELAY_AGENT_TOKEN: 'agtok-123456', SECRETARY_RELAY_DELAY_MS: '50', LEAD_BATCH_MS: '50', LEAD_BATCH_MAX_MS: '100', SUPERVISOR_AWAY_MS: '0', PUSH_WS_QUERY_TOKEN: '1', AUTO_UPDATE_AGENTS: '0' };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let ok = 0, bad = 0;
const check = (cond, name, extra) => { if (cond) { ok++; console.log('✔', name); } else { bad++; console.log('✘', name, extra ?? ''); } };

let relay, log = '';
const startRelay = async () => {
  relay = spawn('npx', ['tsx', 'src/server.ts'], { cwd: RELAY, env, stdio: ['ignore', 'pipe', 'pipe'], shell: process.platform === 'win32' });
  relay.stdout.on('data', (d) => (log += d));
  relay.stderr.on('data', (d) => (log += d));
  for (let i = 0; i < 150; i++) { try { await fetch(`http://127.0.0.1:${port}/api/version`); return; } catch { await sleep(200); } }
  throw new Error('relay 没起来\n' + log.slice(-2000));
};
const stopRelay = async () => {
  if (process.platform === 'win32') spawn('taskkill', ['/pid', String(relay.pid), '/T', '/F']);
  else relay.kill();
  for (let i = 0; i < 50; i++) { try { await fetch(`http://127.0.0.1:${port}/api/version`); await sleep(100); } catch { return; } }
};

let agent, login, rq = 0;
const agentMsgs = [];
const replies = new Map();
const connectAgent = async () => {
  agent = new WebSocket(`ws://127.0.0.1:${port}/ws?role=agent&token=agtok-123456`);
  agent.onmessage = (e) => {
    const m = JSON.parse(e.data);
    if (m.t === 'sup_reply') return replies.get(m.reqId)?.(m);
    agentMsgs.push(m);
    if (m.t === 'git' && m.op === 'info') return agent.send(JSON.stringify({ t: 'reply', reqId: m.reqId, ok: true, data: { mode: 'worktree', dirty: 0, ahead: 0, gh: false } }));
    if (m.reqId && m.t !== 'sup_run') agent.send(JSON.stringify({ t: 'reply', reqId: m.reqId, ok: true, data: {} }));
  };
  await new Promise((r) => (agent.onopen = r));
  agent.send(JSON.stringify({ t: 'hello', machine: { id: 'mac', name: '家里Mac' }, projects: [{ id: 'p1', name: 'proj', path: '/tmp/proj', isGit: true }], running: [], features: ['secretary', 'supervisor', 'files', 'report_status', 'worktree'] }));
  await sleep(200);
};
const call = (roundId, tool, args) => new Promise((r) => { const reqId = `c${++rq}`; replies.set(reqId, r); agent.send(JSON.stringify({ t: 'sup_call', reqId, roundId, tool, args })); });
const done = (roundId) => agent.send(JSON.stringify({ t: 'sup_done', roundId, ok: true, text: '' }));
const waitFor = async (pred, what, ms = 5000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { const m = agentMsgs.find(pred); if (m) { agentMsgs.splice(agentMsgs.indexOf(m), 1); return m; } await sleep(30); } throw new Error('等不到 ' + what + '\n' + log.slice(-2000)); };


async function webClient() {
  const ws = new WebSocket(`ws://127.0.0.1:${port}/ws?role=client&token=${login.token}`);
  const msgs = [];
  ws.onmessage = (e) => msgs.push(JSON.parse(e.data));
  await new Promise((r) => (ws.onopen = r));
  let n = 0;
  const req = (m) => new Promise((r) => { const reqId = `w${++n}`; const t0 = Date.now(); ws.send(JSON.stringify({ ...m, reqId }));
    const tick = () => { const x = msgs.find((y) => y.t === 'reply' && y.reqId === reqId); if (x) return r(x); if (Date.now() - t0 > 5000) return r({ ok: false, error: 'timeout' }); setTimeout(tick, 30); }; tick(); });
  return { ws, msgs, send: (m) => ws.send(JSON.stringify(m)), req };
}

await startRelay();
await connectAgent();
login = await (await fetch(`http://127.0.0.1:${port}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: 'admin', password: 'pw123456' }) })).json();
const web = await webClient();
const lastSession = (id) => [...web.msgs].reverse().map((m) => (m.t === 'session' && m.session.id === id ? m.session : null)).find(Boolean);
async function secRound(text, fn) {
  web.send({ t: 'sup_send', text });
  const sec = await waitFor((m) => m.t === 'sup_run' && m.role === 'secretary' && m.trigger === 'user', `Awen 轮（${text}）`);
  try { return await fn(sec.roundId); } finally { done(sec.roundId); await sleep(150); }
}

try {
  // 单独的会话（不属于事项），在跑
  const cr = await web.req({ t: 'create_session', projectId: 'mac/p1', text: '只读评估一下' });
  check(cr.ok, '建一个单独会话', cr.error);
  const S = cr.data.session.id;
  const run = await waitFor((m) => m.t === 'run' && m.sessionId === S, '会话第一轮');
  const ev = (event) => agent.send(JSON.stringify({ t: 'event', sessionId: S, event }));
  ev({ kind: 'status', state: 'running' });
  await sleep(200);

  // 1. 在跑：不能归档（和网页一样）
  let r = await secRound('把那个旧会话归档', (rid) => call(rid, 'archive_session', { sessionId: S }));
  check(!r.ok && /正在运行/.test(r.error || ''), '在跑的会话不能归档', JSON.stringify(r));

  // 2. 停了、留了待处理：归档成功，待处理清掉，网页收到已归档
  ev({ kind: 'report', status: 'needs_decision', text: '要你选一下', options: ['A', 'B'], recommend: 'A', context: 'x', tradeoffs: ['a', 'b'], why: 'y' });
  ev({ kind: 'status', state: 'idle' });
  await sleep(300);
  r = await secRound('把那个旧会话归档', (rid) => call(rid, 'archive_session', { sessionId: S }));
  check(r.ok && !r.data?.already, '归档成功', JSON.stringify(r));
  await sleep(200);
  const s2 = lastSession(S);
  check(!!s2?.archivedAt && !s2.pending, '网页收到：已归档、待处理清掉', JSON.stringify(s2 && { archivedAt: s2.archivedAt, pending: s2.pending }));

  // 3. 再归档一次：已经是归档的
  r = await secRound('再归档一次', (rid) => call(rid, 'archive_session', { sessionId: S }));
  check(r.ok && r.data?.already, '已经归档的：返回 already', JSON.stringify(r));

  // 4. 不存在的 id
  r = await secRound('归档个不存在的', (rid) => call(rid, 'archive_session', { sessionId: 'nope' }));
  check(!r.ok, '不存在的会话：报错', JSON.stringify(r));

  // 5. 还没关的事项里的会话：不能单独归档
  const T = await secRound('开个事项', (rid) => call(rid, 'create_task', { title: '查清：日志在哪', text: '查下日志在哪', project: 'proj' }));
  check(T.ok, '开事项', T.error);
  const trun = await waitFor((m) => m.t === 'run' && m.sessionId !== S, '事项执行会话');
  agent.send(JSON.stringify({ t: 'event', sessionId: trun.sessionId, event: { kind: 'status', state: 'idle' } }));
  await sleep(200);
  r = await secRound('把事项那个会话归档', (rid) => call(rid, 'archive_session', { sessionId: trun.sessionId }));
  check(!r.ok && /还没关闭的事项/.test(r.error || ''), '没关的事项里的会话不能单独归档', JSON.stringify(r));
} catch (e) {
  bad++;
  console.log('✘ 出错', e.message);
} finally {
  await stopRelay();
  console.log(`\n${ok} 通过，${bad} 失败`);
  process.exit(bad ? 1 : 0);
}
