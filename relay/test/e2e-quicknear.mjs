// 端到端：开快速查询前和在跑的事项比一遍（relay/src/overlap.ts nearQuery）。有相近的先不开、交回给 Awen，带 independent 放行，不相干的直接开；
// 聊天和「待你处理」都不多东西。真 relay + 假电脑端 / 假网页，不跑模型；真模型的在 e2e-quicknear-real.mjs。
// 用法（在仓库根目录）：node relay/test/e2e-quicknear.mjs relay
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
const RELAY = process.argv[2] ?? 'relay';
const port = await new Promise((r) => { const s = net.createServer(); s.listen(0, () => { const p = s.address().port; s.close(() => r(p)); }); });
const data = fs.mkdtempSync(path.join(os.tmpdir(), 'e2e-quicknear-'));
const env = { ...process.env, PORT: String(port), DATA_DIR: data, RELAY_SECRET: 'x'.repeat(40), RELAY_PASSWORD: 'pw123456', RELAY_AGENT_TOKEN: 'agtok-123456', SECRETARY_RELAY_DELAY_MS: '300', LEAD_BATCH_MS: '50', LEAD_BATCH_MAX_MS: '100', QUICK_TIMEOUT_MS: '4000' };
const relay = spawn(process.execPath, ['--import', 'tsx', 'src/server.ts'], { cwd: RELAY, env, stdio: ['ignore', 'pipe', 'pipe'] });
let log = '';
relay.stdout.on('data', (d) => (log += d));
relay.stderr.on('data', (d) => (log += d));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let ok = 0, bad = 0;
const check = (cond, name, extra) => { if (cond) { ok++; console.log('✔', name); } else { bad++; console.log('✘', name, extra ?? ''); } };
for (let i = 0; i < 100; i++) { try { await fetch(`http://127.0.0.1:${port}/api/version`); break; } catch { await sleep(200); } }

const FEATURES = ['projects', 'report_status', 'worktree', 'files', 'supervisor', 'sup_memory', 'orchestration', 'sup_chat', 'lead', 'secretary', 'help', 'ship', 'mem'];
const msgs = [];
const replies = new Map();
const ws = new WebSocket(`ws://127.0.0.1:${port}/ws?role=agent&token=agtok-123456`);
ws.onmessage = (e) => {
  const m = JSON.parse(e.data);
  if (m.t === 'sup_reply') return replies.get(m.reqId)?.(m);
  msgs.push(m);
  if (m.reqId && m.t !== 'sup_run') ws.send(JSON.stringify({ t: 'reply', reqId: m.reqId, ok: true, data: {} }));
};
await new Promise((r) => (ws.onopen = r));
const hello = (features) => ws.send(JSON.stringify({ t: 'hello', machine: { id: 'mac', name: '家里Mac' }, projects: [{ id: 'p1', name: 'proj', path: '/tmp/proj', isGit: true }, { id: 'chat', name: '普通对话', path: '/tmp/chat', chat: true }], running: [], features }));
hello([...FEATURES, 'readonly_query', 'quick_back', 'quick_independent']);
let rq = 0;
const call = (roundId, tool, args) => new Promise((r) => { const reqId = `c${++rq}`; replies.set(reqId, r); ws.send(JSON.stringify({ t: 'sup_call', reqId, roundId, tool, args })); });
const done = (roundId) => ws.send(JSON.stringify({ t: 'sup_done', roundId, ok: true, text: '' }));
const ev = (sid, event) => ws.send(JSON.stringify({ t: 'event', sessionId: sid, event }));
const waitFor = async (pred, what, ms = 6000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { const m = msgs.find(pred); if (m) { msgs.splice(msgs.indexOf(m), 1); return m; } await sleep(30); } throw new Error(`等不到 ${what}\n${log.slice(-2000)}`); };
await sleep(200);

const login = await (await fetch(`http://127.0.0.1:${port}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: 'admin', password: 'pw123456' }) })).json();
const client = new WebSocket(`ws://127.0.0.1:${port}/ws?role=client&token=${login.token}`);
const cmsgs = [];
client.onmessage = (e) => cmsgs.push(JSON.parse(e.data));
await new Promise((r) => (client.onopen = r));
const csend = (m) => client.send(JSON.stringify(m));
const creply = async (m) => { const reqId = `r${++rq}`; csend({ ...m, reqId }); for (let i = 0; i < 100; i++) { const x = cmsgs.find((y) => y.reqId === reqId); if (x) return x; await sleep(30); } throw new Error('网页请求没回复 ' + m.t); };
const allEvents = () => cmsgs.filter((m) => m.t === 'events').flatMap((m) => m.events);
const liveOf = (sid) => allEvents().find((e) => e.kind === 'sup_msg' && e.quick?.id === sid && e.quick.state === 'running');
const supMsgs = () => allEvents().filter((e) => e.kind === 'sup_msg');
const lastTasks = () => [...cmsgs].reverse().find((m) => m.t === 'tasks')?.tasks ?? [];
const sessionNow = (id) => [...cmsgs].reverse().find((m) => m.t === 'session' && m.session.id === id)?.session;
const secUser = (m) => m.t === 'sup_run' && m.role === 'secretary' && m.trigger === 'user';
const runOf = (m) => m.t === 'run';

/** 秘书这一轮开一个快速查询，返回工人会话 id 和发给电脑端的 run */
async function ask(text, args) {
  csend({ t: 'sup_send', text });
  const sec = await waitFor(secUser, `Awen 轮（${text}）`);
  const r = await call(sec.roundId, 'quick_query', args);
  done(sec.roundId);
  if (!r.ok) return { r };
  const run = await waitFor(runOf, '只读工人的 run');
  return { r, run, sid: run.sessionId };
}

try {
  csend({ t: 'sup_presence', present: true });
  const made = await creply({ t: 'task_create', title: '清点名下工单', text: '把手头的研发工单一张张推到结单，#2080 等下次发版点一次重发码', projectId: 'mac/p1', machineId: 'mac' });
  check(made.ok, '先有一个在跑的事项', made.error);
  const T = made.data?.task;
  const work = await waitFor(runOf, '事项的执行会话');
  // 现状里提着这个单子（#356 那次就是这样），事项还没完
  ev(work.sessionId, { kind: 'status', state: 'running' });
  ev(work.sessionId, { kind: 'report', status: 'waiting', text: '#2080 等下次发版点一次「重发码」；另有 6 张单等批结单' });
  await sleep(300);
  const Q = '工单 #2080 的修复上线了没有？看 #2080 的最新评论。不部署、不留言';
  const seen = () => JSON.stringify([supMsgs().length, lastTasks().map((t) => [t.id, t.statusText, t.workLog?.overlap])]);

  // 1. 有相近的：不开，交回给她；聊天、事项都没动静
  csend({ t: 'sup_send', text: '帮我查下 2080 上线没' });
  const sec = await waitFor(secUser, 'Awen 轮');
  await sleep(200);
  const before = seen();
  let r = await call(sec.roundId, 'quick_query', { by: 'user', question: Q, project: 'proj' });
  const s = r.data?.similar?.[0];
  check(r.ok && r.data.ok === false && r.data.created === false && s?.taskId === T.id && s.no === T.no && s.title === '清点名下工单' && 'goal' in s && /#2080/.test(s.status), '相近的在跑事项：编号、标题、目标、现状都交回', JSON.stringify(r));
  check(r.data?.end === false && /independent/.test(r.data?.note ?? ''), '这一轮不提前收工，写明怎么放行');
  await sleep(400);
  check(!msgs.some(runOf) && seen() === before && !allEvents().some((e) => e.kind === 'sup_msg' && e.quick) && !cmsgs.some((m) => m.t === 'session' && m.session.quick), '没派查询，聊天和事项都没多东西', seen());
  // 2. 看过仍要另查：同一轮里放行；被拦的不占名额
  r = await call(sec.roundId, 'quick_query', { by: 'user', question: Q, project: 'proj', independent: true });
  check(r.ok && !!r.data?.id, '带 independent 照常开', r.error);
  let run = await waitFor(runOf, '放行后的只读查询');
  check(run.readOnly === true && run.text.includes('#2080'), '放行后真的派了只读查询');
  // 3. 不相干的：直接开
  r = await call(sec.roundId, 'quick_query', { by: 'user', question: 'relay/src/server.ts 有多少行', project: 'proj' });
  check(r.ok && !!r.data?.id && !r.data.similar, '不相干的直接开', r.error);
  await waitFor(runOf, '不相干的只读查询');
  done(sec.roundId);

  // 4. 老版本电脑端不认 independent：不拦，免得再也开不了
  for (const m of cmsgs.filter((x) => x.t === 'session' && x.session.quick)) { ev(m.session.id, { kind: 'text', text: '查到了' }); ev(m.session.id, { kind: 'status', state: 'idle' }); }
  await sleep(300);
  for (const m of msgs.filter((x) => x.t === 'sup_run')) done(m.roundId);
  msgs.length = 0;
  hello([...FEATURES, 'readonly_query']);
  await sleep(300);
  csend({ t: 'sup_send', text: '再查下 2080 上线没' });
  const old = await waitFor(secUser, '老版本的 Awen 轮', 15000);
  r = await call(old.roundId, 'quick_query', { by: 'user', question: Q, project: 'proj' });
  check(r.ok && !!r.data?.id, '老版本电脑端：照旧直接开', JSON.stringify(r));
  done(old.roundId);
} catch (err) {
  bad++;
  console.log('✘ 异常', err.message);
} finally {
  relay.kill();
  ws.close();
  client.close();
  fs.rmSync(data, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  console.log(`\n${ok} 通过，${bad} 失败`);
  process.exit(bad ? 1 : 0);
}
