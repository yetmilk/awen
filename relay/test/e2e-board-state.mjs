// 端到端：真 relay + 假 agent / 假网页 / 假手机：事项看板的状态由 relay 按工人事件实时算（taskstate.ts），永远是确定的一类。
// 在干活 → 没动作按时间降级成已停 → 有动作回到在干活；工人声明在等 → 在等条件；负责 AI 没跟进 → 已停；工人崩溃 → 已停并推送一次；等你回答。
// 用法（在仓库根目录）：node relay/test/e2e-board-state.mjs relay
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
const RELAY = process.argv[2];
const port = await new Promise((r) => { const s = net.createServer(); s.listen(0, () => { const p = s.address().port; s.close(() => r(p)); }); });
const data = fs.mkdtempSync(path.join(os.tmpdir(), 'e2e-data-'));
const env = {
  ...process.env, PORT: String(port), DATA_DIR: data, RELAY_SECRET: 'x'.repeat(40), RELAY_PASSWORD: 'pw123456', RELAY_AGENT_TOKEN: 'agtok-123456',
  SECRETARY_RELAY_DELAY_MS: '50', LEAD_BATCH_MS: '50', LEAD_BATCH_MAX_MS: '100', SUPERVISOR_AWAY_MS: '0', PUSH_WS_QUERY_TOKEN: '1', LEAD_PUSH_COALESCE_MS: '0',
  // 看板状态：调快（工人 1.5 秒没动作算已停、负责 AI 1 秒没跟进算已停、每 150ms 重算）；催办关掉（只看看板）
  TASK_STATE_IDLE_MS: '1500', TASK_STATE_FOLLOW_MS: '1000', TASK_STATE_TICK_MS: '150', STALL_TICK_MS: '3600000',
};
const relay = spawn(process.platform === 'win32' ? 'npx.cmd tsx src/server.ts' : 'npx tsx src/server.ts', { cwd: RELAY, env, stdio: ['ignore', 'pipe', 'pipe'], shell: true });
let log = '';
relay.stdout.on('data', (d) => (log += d));
relay.stderr.on('data', (d) => (log += d));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let ok = 0, bad = 0;
const check = (cond, name, extra) => { if (cond) { ok++; console.log('✔', name); } else { bad++; console.log('✘', name, extra ?? ''); } };
for (let i = 0; i < 150; i++) { try { await fetch(`http://127.0.0.1:${port}/api/version`); break; } catch { await sleep(200); } }

const agentMsgs = [];
const agent = new WebSocket(`ws://127.0.0.1:${port}/ws?role=agent&token=agtok-123456`);
const replies = new Map();
agent.onmessage = (e) => {
  const m = JSON.parse(e.data);
  agentMsgs.push(m);
  if (m.t === 'sup_reply') return replies.get(m.reqId)?.(m);
  if (m.reqId && m.t !== 'sup_run') agent.send(JSON.stringify({ t: 'reply', reqId: m.reqId, ok: true, data: {} }));
};
await new Promise((r) => (agent.onopen = r));
agent.send(JSON.stringify({ t: 'hello', machine: { id: 'mac', name: '家里Mac' }, projects: [{ id: 'p1', name: 'proj', path: '/tmp/proj', isGit: true }], running: [], features: ['lead', 'secretary', 'supervisor', 'files', 'report_status', 'worktree', 'help', 'done_mark'] }));
let rq = 0;
const call = (roundId, tool, args) => new Promise((r) => { const reqId = `c${++rq}`; replies.set(reqId, r); agent.send(JSON.stringify({ t: 'sup_call', reqId, roundId, tool, args })); });
const done = (roundId) => agent.send(JSON.stringify({ t: 'sup_done', roundId, ok: true, text: '' }));
const waitFor = async (pred, what, ms = 5000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { const m = agentMsgs.find(pred); if (m) { agentMsgs.splice(agentMsgs.indexOf(m), 1); return m; } await sleep(30); } throw new Error('等不到 ' + what + '\n' + log.slice(-2000)); };
const ev = (sid, event) => agent.send(JSON.stringify({ t: 'event', sessionId: sid, event }));
const leadRun = (id, trig, what, ms) => waitFor((m) => m.t === 'sup_run' && m.role === 'lead' && m.taskId === id && (!trig || m.trigger === trig), what, ms);

const login = await (await fetch(`http://127.0.0.1:${port}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: 'admin', password: 'pw123456' }) })).json();
const client = new WebSocket(`ws://127.0.0.1:${port}/ws?role=client&token=${login.token}`);
const cmsgs = [];
client.onmessage = (e) => cmsgs.push(JSON.parse(e.data));
await new Promise((r) => (client.onopen = r));
await sleep(200);
const csend = (m) => client.send(JSON.stringify(m));
const creply = async (m) => { const reqId = `r${++rq}`; csend({ ...m, reqId }); for (let i = 0; i < 100; i++) { const x = cmsgs.find((y) => y.reqId === reqId); if (x) return x; await sleep(30); } throw new Error('网页请求没回复 ' + m.t); };
const taskNow = (id) => [...cmsgs].reverse().find((m) => m.t === 'tasks')?.tasks.find((t) => t.id === id);
const leadEvents = (leadId) => cmsgs.filter((m) => m.t === 'events' && m.sessionId === leadId).flatMap((m) => m.events);

const dev = await (await fetch(`http://127.0.0.1:${port}/api/push/devices`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${login.token}` }, body: JSON.stringify({ deviceId: 'test-phone-1', platform: 'android' }) })).json();
const pushes = [];
const pws = new WebSocket(`ws://127.0.0.1:${port}/push-ws?token=${dev.token}`);
pws.onmessage = (e) => { const m = JSON.parse(e.data); if (m.t === 'push' || m.t === 'clear') { if (m.t === 'push') pushes.push(m); pws.send(JSON.stringify({ t: 'ack', id: m.id })); } };
await new Promise((r) => (pws.onopen = r));
pws.send(JSON.stringify({ t: 'hello', deviceId: 'test-phone-1', platform: 'android', appVersion: 'test', features: ['clear'] }));

const boardOf = (id) => {
  // 最新的看板状态：task_board（变了的）或整个事项列表里带的
  for (let i = cmsgs.length - 1; i >= 0; i--) {
    const m = cmsgs[i];
    if (m.t === 'task_board' && id in m.states) return m.states[id];
    if (m.t === 'tasks') { const t = m.tasks.find((x) => x.id === id); if (t) return t.board ?? null; }
  }
  return undefined;
};
const waitBoard = async (id, pred, what, ms = 5000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { const b = boardOf(id); if (b && pred(b)) return b; await sleep(30); } throw new Error(`看板等不到 ${what}：${JSON.stringify(boardOf(id))}`); };

/** 建事项，负责 AI 开一个工人（工人开始跑）；返回 [事项 id, 工人 id] */
const setup = async (title) => {
  const c = await creply({ t: 'task_create', title, lead: true, text: title });
  const id = c.data?.task?.id ?? c.task?.id;
  const r = await leadRun(id, 'user', `${title} 第一轮`);
  const cw = await call(r.roundId, 'create_worker', { project: 'proj', text: title });
  const W = cw.data?.sessionId;
  await waitFor((m) => m.t === 'run' && m.sessionId === W, `${title} 的工人开始`);
  done(r.roundId);
  ev(W, { kind: 'status', state: 'running' });
  return [id, W];
};

try {
  // ---------- 1. 在干活 → 没动作降级成已停；有了新动作回到在干活 ----------
  const [A, WA] = await setup('看板一');
  let b = await waitBoard(A, (x) => x.kind === 'working' && /工人/.test(x.text), '在干活');
  check(/工人「看板一」在干活/.test(b.text), '工人在跑、刚有动作：在干活', JSON.stringify(b));
  b = await waitBoard(A, (x) => x.kind === 'stopped', '没动作降级成已停', 4000);
  check(b.reason === 'idle' && /没有任何动作/.test(b.text), '没有新事件，按时间降级：已停（X 分钟无动作）', JSON.stringify(b));
  ev(WA, { kind: 'text', text: '还在跑测试' });
  b = await waitBoard(A, (x) => x.kind === 'working', '新动作后回到在干活');
  check(true, '有了新动作：马上回到在干活');

  // ---------- 2. 一边轮询一边声明在等内存：在等条件（不是在干活） ----------
  ev(WA, { kind: 'report', status: 'waiting', text: '内存不够，在等', waitingFor: '等内存≥8GB' });
  b = await waitBoard(A, (x) => x.kind === 'waiting' && /≥/.test(x.text), '在等条件');
  check(b.on === 'worker' && /等内存≥8GB/.test(b.text), '工人声明 waiting_for：在等条件，写明等什么', JSON.stringify(b));
  ev(WA, { kind: 'text', text: '内存还不够' });
  await sleep(2200);
  check(boardOf(A)?.kind === 'waiting', '声明在等的，没动作也不算已停', JSON.stringify(boardOf(A)));

  // ---------- 3. 工人做完、负责 AI 没收尾：已停 + 推送 ----------
  const pushN = pushes.length;
  ev(WA, { kind: 'report', status: 'done', text: '看板改好了' });
  ev(WA, { kind: 'status', state: 'idle' });
  // 工人结果交给负责 AI：那一轮在跑时算在干活
  const wr = await leadRun(A, 'worker', '工人结果轮');
  b = await waitBoard(A, (x) => x.kind === 'working' && /负责 AI/.test(x.text), '负责 AI 在处理');
  check(true, '负责 AI 在处理工人结果：在干活');
  // 负责 AI 这一轮失败（没跟进）：之后 1 秒内在等负责 AI，过了算已停
  agent.send(JSON.stringify({ t: 'sup_done', roundId: wr.roundId, ok: false, error: '模型超时' }));
  b = await waitBoard(A, (x) => x.kind === 'stopped', '负责 AI 没收尾', 4000);
  check(b.reason === 'lead_idle' && /出错/.test(b.text), '负责 AI 那一轮出错、之后没动作：已停（写明原因）', JSON.stringify(b));
  check(pushes.length === pushN, '这种已停不推送（只推工人做完没收尾 / 工人崩溃）');

  // 没跑负责 AI（电脑不支持 lead 时就是这样）的工人做完：直接看“未收尾”——用第二个事项、工人结果轮不处理
  const [B, WB] = await setup('看板二');
  ev(WB, { kind: 'report', status: 'done', text: '做完了' });
  ev(WB, { kind: 'status', state: 'idle' });
  const br = await leadRun(B, 'worker', '看板二 工人结果轮');
  // 负责 AI 这轮还没结束，工人又跑了一轮并做完（结果在负责 AI 那轮之后）
  ev(WB, { kind: 'status', state: 'running' });
  ev(WB, { kind: 'report', status: 'done', text: '补了测试' });
  done(br.roundId);
  await sleep(50);
  // 把负责 AI 的下一轮（合批的工人结果）吃掉不结束，再让它结束、不跟进
  ev(WB, { kind: 'status', state: 'idle' });
  const br2 = await leadRun(B, 'worker', '看板二 第二个工人结果轮');
  ev(WB, { kind: 'status', state: 'running' });
  ev(WB, { kind: 'report', status: 'done', text: '又补了文档' });
  done(br2.roundId);
  await sleep(50);
  ev(WB, { kind: 'status', state: 'idle' });
  const br3 = await leadRun(B, 'worker', '看板二 第三个工人结果轮');
  check(!!br3, '工人结果都交给了负责 AI');
  done(br3.roundId);
  b = await waitBoard(B, (x) => x.kind === 'stopped', '看板二已停', 4000);
  check(b.reason === 'lead_idle', '负责 AI 跟进过但没接着做：已停（负责 AI 没接着做）', JSON.stringify(b));

  // ---------- 4. 工人崩溃、负责 AI 没处理：已停 + 推送一次 ----------
  const [C, WC] = await setup('看板三');
  const pushC = pushes.length;
  ev(WC, { kind: 'error', message: 'Claude Code process exited with code 1' });
  ev(WC, { kind: 'status', state: 'error' });
  const cr = await leadRun(C, 'worker', '看板三 工人结果轮');
  done(cr.roundId);
  b = await waitBoard(C, (x) => x.kind === 'stopped', '看板三已停', 4000);
  check(b.reason === 'worker_failed' && /出错/.test(b.text), '工人崩溃、负责 AI 没接着处理：已停（工人崩溃）', JSON.stringify(b));
  await sleep(800);
  const cp = pushes.slice(pushC).filter((p) => /看板三/.test(p.title ?? ''));
  check(cp.length === 1 && /停了/.test(cp[0].title) && /出错/.test(cp[0].body ?? ''), '推送一次“停了”（工人崩溃）', JSON.stringify(pushes.slice(pushC)));

  // ---------- 5. 等你回答：确定的一类，关了就不在看板上 ----------
  csend({ t: 'lead_send', taskId: C, text: '怎么了' });
  const ur = await leadRun(C, 'user', '看板三 你的消息');
  await call(ur.roundId, 'say', { text: '要重试还是换个做法？', awaitUser: true, brief: '重试还是换做法？', options: ['重试', '换做法'] });
  done(ur.roundId);
  b = await waitBoard(C, (x) => x.kind === 'waiting' && x.on === 'user', '等你回答');
  check(b.text === '重试还是换做法？', '负责 AI 问你：在等条件（等你回答）', JSON.stringify(b));
  await sleep(300);
  check(pushes.slice(pushC).filter((p) => /停了/.test(p.title ?? '')).length === 1, '不再重复推送“停了”');
} catch (err) {
  bad++;
  console.log('✘', err.message);
}
console.log(`\n${ok} 通过，${bad} 失败`);
// Windows 上 shell 启动的 relay，kill() 只杀到 shell：整棵进程树一起结束
if (process.platform === 'win32') spawnSync('taskkill', ['/pid', String(relay.pid), '/T', '/F'], { stdio: 'ignore' });
else relay.kill();
fs.rmSync(data, { recursive: true, force: true });
process.exit(bad ? 1 : 0);
