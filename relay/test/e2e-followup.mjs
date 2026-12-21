// 端到端：事项关闭后你在秘书聊天里接着追问 → 秘书 relay_to_task 转回原事项，自动重新打开，原来的执行会话接着办，结果再发回秘书聊天。
// 覆盖：做完后直接收尾关闭（没有“待关闭”了，12-21）、你手动关闭。真 relay + 假电脑端 / 假网页，不跑模型。
// 用法（在仓库根目录）：node relay/test/e2e-followup.mjs relay
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
const RELAY = process.argv[2] ?? 'relay';
const port = await new Promise((r) => { const s = net.createServer(); s.listen(0, () => { const p = s.address().port; s.close(() => r(p)); }); });
const data = fs.mkdtempSync(path.join(os.tmpdir(), 'e2e-followup-'));
const env = { ...process.env, PORT: String(port), DATA_DIR: data, RELAY_SECRET: 'x'.repeat(40), RELAY_PASSWORD: 'pw123456', RELAY_AGENT_TOKEN: 'agtok-123456', SECRETARY_RELAY_DELAY_MS: '300', LEAD_BATCH_MS: '50', LEAD_BATCH_MAX_MS: '100' };
const relay = spawn('npx', ['tsx', 'src/server.ts'], { cwd: RELAY, env, stdio: ['ignore', 'pipe', 'pipe'] });
let log = '';
relay.stdout.on('data', (d) => (log += d));
relay.stderr.on('data', (d) => (log += d));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let ok = 0, bad = 0;
const check = (cond, name, extra) => { if (cond) { ok++; console.log('✔', name); } else { bad++; console.log('✘', name, extra ?? ''); } };
for (let i = 0; i < 100; i++) { try { await fetch(`http://127.0.0.1:${port}/api/version`); break; } catch { await sleep(200); } }

const FEATURES = ['projects', 'report_status', 'worktree', 'files', 'supervisor', 'sup_memory', 'orchestration', 'sup_chat', 'secretary', 'ship', 'manager'];
const msgs = [];
const replies = new Map();
const ws = new WebSocket(`ws://127.0.0.1:${port}/ws?role=agent&token=agtok-123456`);
ws.onmessage = (e) => {
  const m = JSON.parse(e.data);
  if (m.t === 'sup_reply') return replies.get(m.reqId)?.(m);
  // 事项都由 Awen 看管（12-21）：她的判断轮代答——执行 AI 说整件事做完了就验收通过，其他不动
  if (m.t === 'sup_run' && m.trigger === 'manager') {
    const claimed = /整件事做完/.test(JSON.parse(m.prompt).why ?? '');
    return ws.send(JSON.stringify({ t: 'sup_done', roundId: m.roundId, ok: true, text: JSON.stringify(claimed ? { action: 'done', reason: '核对过' } : { action: 'none' }) }));
  }
  msgs.push(m);
  if (m.t === 'git' && m.op === 'info') return ws.send(JSON.stringify({ t: 'reply', reqId: m.reqId, ok: true, data: { mode: 'worktree', dirty: 0, ahead: 0, gh: false } }));
  if (m.reqId && m.t !== 'sup_run') ws.send(JSON.stringify({ t: 'reply', reqId: m.reqId, ok: true, data: {} }));
};
await new Promise((r) => (ws.onopen = r));
ws.send(JSON.stringify({ t: 'hello', machine: { id: 'mac', name: '家里Mac' }, projects: [{ id: 'p1', name: 'proj', path: '/tmp/proj', isGit: true }], running: [], features: FEATURES }));
let rq = 0;
const call = (roundId, tool, args) => new Promise((r) => { const reqId = `c${++rq}`; replies.set(reqId, r); ws.send(JSON.stringify({ t: 'sup_call', reqId, roundId, tool, args })); });
const done = (roundId) => ws.send(JSON.stringify({ t: 'sup_done', roundId, ok: true, text: '' }));
const waitFor = async (pred, what, ms = 6000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { const m = msgs.find(pred); if (m) { msgs.splice(msgs.indexOf(m), 1); return m; } await sleep(30); } throw new Error(`等不到 ${what}\n${log.slice(-2000)}`); };
await sleep(200);

const login = await (await fetch(`http://127.0.0.1:${port}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: 'admin', password: 'pw123456' }) })).json();
const client = new WebSocket(`ws://127.0.0.1:${port}/ws?role=client&token=${login.token}`);
const cmsgs = [];
client.onmessage = (e) => cmsgs.push(JSON.parse(e.data));
await new Promise((r) => (client.onopen = r));
const csend = (m) => client.send(JSON.stringify(m));
const creply = async (m) => { const reqId = `r${++rq}`; csend({ ...m, reqId }); for (let i = 0; i < 100; i++) { const x = cmsgs.find((y) => y.reqId === reqId); if (x) return x; await sleep(30); } throw new Error('网页请求没回复 ' + m.t); };
const taskNow = (id) => [...cmsgs].reverse().find((m) => m.t === 'tasks')?.tasks.find((t) => t.id === id);
const allEvents = () => cmsgs.filter((m) => m.t === 'events').flatMap((m) => m.events);
const secUser = (m) => m.t === 'sup_run' && m.role === 'secretary' && m.trigger === 'user';
const ev = (sessionId, event) => ws.send(JSON.stringify({ t: 'event', sessionId, event }));
const runOf = (sid) => (m) => m.t === 'run' && m.sessionId === sid;
/** 执行会话跑完一轮、报做完 */
function finish(sid, text) {
  ev(sid, { kind: 'status', state: 'running' });
  ev(sid, { kind: 'report', status: 'done', goalDone: true, text });
  ev(sid, { kind: 'status', state: 'idle' });
}
const waitTask = async (id, pred, what) => { for (let i = 0; i < 200; i++) { if (pred(taskNow(id))) return taskNow(id); await sleep(30); } throw new Error(`等不到 ${what}\n${JSON.stringify(taskNow(id))}`); };

/** 秘书开一个事项，执行会话第一轮就做完，系统直接收尾关闭；返回 [事项 id, 执行会话 id] */
async function openAndFinish(title) {
  csend({ t: 'sup_send', text: `帮我${title}` });
  const sec = await waitFor(secUser, `Awen 轮（${title}）`);
  const ct = await call(sec.roundId, 'create_task', { title, text: title, project: 'proj' });
  check(ct.ok, `Awen 开事项「${title}」`, ct.error);
  done(sec.roundId);
  const id = ct.data.taskId;
  const run = await waitFor((m) => m.t === 'run', `${title} 执行会话第一轮`);
  finish(run.sessionId, '查到 12 张工单');
  const task = await waitTask(id, (t) => t?.status === 'closed', '做完直接收尾关闭');
  check(!task.done, `「${title}」做完直接收尾关闭，没有“待关闭”标记`);
  return [id, run.sessionId];
}

try {
  csend({ t: 'sup_presence', present: true });
  await sleep(100);

  // ---------- 1. 做完后直接收尾关闭 → 在秘书聊天里追问 ----------
  const [A, sA] = await openAndFinish('查工单');
  check(allEvents().some((e) => e.kind === 'sup_msg' && e.result === A), '结果发回秘书聊天');
  csend({ t: 'sup_send', text: '那 12 张里哪几张是我的？' });
  let sec = await waitFor(secUser, '追问的秘书轮');
  let rt = await call(sec.roundId, 'relay_to_task', { taskId: A, text: '用户问：那 12 张里哪几张是我的？', relation: 'continue' });
  check(rt.ok && rt.data?.delivered, 'relay_to_task 转给已关闭的事项', rt.error ?? JSON.stringify(rt.data));
  done(sec.roundId);
  let run = await waitFor(runOf(sA), '重开后原来的执行会话接着跑');
  check(/哪几张是我的/.test(run.text), '执行会话收到了追问', run.text);
  check(!!(await waitTask(A, (t) => t?.status === 'in_progress', '事项重新打开（进行中）')), '事项重新打开（进行中）');
  const nRes = allEvents().filter((e) => e.kind === 'sup_msg' && e.result === A).length;
  finish(sA, '你的是 #3 #7');
  check(!!(await waitTask(A, (t) => t?.status === 'closed' && !t.done, '追问答完再次收尾关闭')), '追问答完再次收尾关闭');
  await sleep(300);
  check(allEvents().filter((e) => e.kind === 'sup_msg' && e.result === A).length === nRes + 1, '这次的回答也发回秘书聊天');

  // ---------- 2. 你自己在网页上开、自己手动关的事项：追问后重开，结果以后也发回秘书聊天 ----------
  const c = await creply({ t: 'task_create', title: '改按钮颜色', text: '改按钮颜色', projectId: 'mac/p1', machineId: 'mac' });
  const C = c.data?.task?.id ?? c.task?.id;
  const sC = c.data?.task?.sessionIds?.[0] ?? c.task?.sessionIds?.[0];
  await waitFor(runOf(sC), 'C 第一轮');
  ev(sC, { kind: 'status', state: 'running' });
  ev(sC, { kind: 'status', state: 'idle' });
  await creply({ t: 'task_status', taskId: C, status: 'closed' });
  await sleep(150);
  check(taskNow(C)?.status === 'closed', '你手动关了 C');
  check(!allEvents().some((e) => e.kind === 'sup_msg' && e.result === C), '网页开的事项关闭时秘书聊天里不发');
  csend({ t: 'sup_send', text: '改按钮颜色那件事，再改成蓝色' });
  sec = await waitFor(secUser, '追问手动关的秘书轮');
  rt = await call(sec.roundId, 'relay_to_task', { taskId: C, text: '用户要改成蓝色', relation: 'continue' });
  check(rt.ok && rt.data?.delivered, '你手动关的也能重开', rt.error ?? JSON.stringify(rt.data));
  done(sec.roundId);
  run = await waitFor(runOf(sC), 'C 重开后的一轮');
  finish(sC, '改成蓝色了');
  await waitTask(C, (t) => t?.status === 'closed', 'C 做完收尾关闭');
  await sleep(300);
  check(allEvents().some((e) => e.kind === 'sup_msg' && e.result === C), '网页开的事项经秘书追问后，结果也发回秘书聊天');
} catch (e) {
  bad++;
  console.log('✘ 出错', e.message);
} finally {
  relay.kill();
  ws.close();
  client.close();
  console.log(`\n${ok} 通过，${bad} 失败`);
  fs.rmSync(data, { recursive: true, force: true });
  process.exit(bad ? 1 : 0);
}
