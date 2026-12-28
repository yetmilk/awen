// 端到端：同一句用户话先后 relay_to_task 给两个事项，两边都收到；同一事项重复转拦下并写明“没有发送”；开新事项的去重不变。
// 起因：12-23 17:14 转 #541 时被算到先收过这句话的 #543 头上，没发出去却回“已转达”。真 relay + 假电脑端 / 假网页，不跑模型。
// 用法（在仓库根目录）：node relay/test/e2e-relay-dedupe.mjs relay
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
const RELAY = process.argv[2] ?? 'relay';
const port = await new Promise((r) => { const s = net.createServer(); s.listen(0, () => { const p = s.address().port; s.close(() => r(p)); }); });
const data = fs.mkdtempSync(path.join(os.tmpdir(), 'e2e-relaydedupe-'));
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
/** 网页上开一个事项，第一轮跑完停着（不关） */
async function openTask(title) {
  const c = await creply({ t: 'task_create', title, text: title, projectId: 'mac/p1', machineId: 'mac' });
  const task = c.data?.task ?? c.task;
  await waitFor(runOf(task.sessionIds[0]), `${title} 第一轮`);
  ev(task.sessionIds[0], { kind: 'status', state: 'running' });
  ev(task.sessionIds[0], { kind: 'status', state: 'idle' });
  return { id: task.id, sid: task.sessionIds[0], title };
}
const runsOf = (sid) => msgs.filter(runOf(sid)).length;

try {
  csend({ t: 'sup_presence', present: true });
  await sleep(100);
  const A = await openTask('订单系统耗时拆解');
  const B = await openTask('订单系统发版优化');

  // ---------- 1. 一句话提到两个事项：先后带整句转，两边都收到 ----------
  const said = '你看一下这两件是不是做重了呢？我们可以先聊聊';
  csend({ t: 'sup_send', text: said });
  let sec = await waitFor(secUser, 'Awen 轮');
  const r1 = await call(sec.roundId, 'relay_to_task', { taskId: B.id, text: '第 3 步拿掉', intent: said });
  check(r1.ok && r1.data?.delivered === true && r1.data.taskId === B.id, '整句转给第一个事项', r1.error ?? JSON.stringify(r1.data));
  const r2 = await call(sec.roundId, 'relay_to_task', { taskId: A.id, text: '快轮询由你做', intent: said });
  check(r2.ok && r2.data?.delivered === true && r2.data.taskId === A.id, '同一句再转给第二个事项，照样送到', r2.error ?? JSON.stringify(r2.data));
  const runB = await waitFor(runOf(B.sid), '第一个事项收到');
  const runA = await waitFor(runOf(A.sid), '第二个事项收到');
  check(/第 3 步拿掉/.test(runB.text) && /快轮询由你做/.test(runA.text), '两边收到的是各自的内容', JSON.stringify([runB.text, runA.text]));

  // ---------- 2. 同一事项重复转：拦下，写明没有发送 ----------
  for (const T of [A, B]) {
    const r = await call(sec.roundId, 'relay_to_task', { taskId: T.id, text: '再说一遍', intent: said });
    check(r.ok && r.data?.delivered === false && r.data.taskId === T.id && /没有发送/.test(r.data.note) && r.data.note.includes(T.title), `重复转「${T.title}」拦下，写明没有发送`, r.error ?? JSON.stringify(r.data));
  }
  await sleep(300);
  check(!runsOf(A.sid) && !runsOf(B.sid), '重复的没有发给执行会话');

  // ---------- 3. 开新事项的去重不变：同一句话已有去向，不再开 ----------
  const c = await call(sec.roundId, 'create_task', { title: '查做重', text: '查做重', project: 'proj', intent: said, independent: true });
  check(c.ok && [A.id, B.id].includes(c.data?.taskId) && /已有去向/.test(c.data.note), '同一句话不会再开新事项', c.error ?? JSON.stringify(c.data));
  done(sec.roundId);
} catch (e) {
  bad++;
  console.log('✘ 出错', e.message);
} finally {
  const gone = new Promise((r) => relay.once('exit', r));
  relay.kill();
  await gone;
  ws.close();
  client.close();
  console.log(`\n${ok} 通过，${bad} 失败`);
  fs.rmSync(data, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  process.exit(bad ? 1 : 0);
}
