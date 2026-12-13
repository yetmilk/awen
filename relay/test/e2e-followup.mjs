// 端到端：事项关闭后你在秘书聊天里接着追问 → 秘书 relay_to_task 转回原事项，自动重新打开，负责 AI 带原来的记录接着办，结果再发回秘书聊天。
// 覆盖：负责 AI 标做完自动关闭、办不成关闭、你手动关闭；后台协调轮不能重开。真 relay + 假电脑端 / 假网页，不跑模型。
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

const FEATURES = ['projects', 'report_status', 'worktree', 'files', 'supervisor', 'sup_memory', 'orchestration', 'sup_chat', 'lead', 'secretary', 'help', 'ship'];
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
const leadRun = (id, trigger) => (m) => m.t === 'sup_run' && m.role === 'lead' && m.taskId === id && (!trigger || m.trigger === trigger);

/** 秘书开一个事项，负责 AI 第一轮直接标做完（failed：办不成） */
async function openAndFinish(title, failed) {
  csend({ t: 'sup_send', text: `帮我${title}` });
  const sec = await waitFor(secUser, `秘书轮（${title}）`);
  const ct = await call(sec.roundId, 'create_task', { title, text: title });
  check(ct.ok, `秘书开事项「${title}」`, ct.error);
  done(sec.roundId);
  const id = ct.data.taskId;
  const run = await waitFor(leadRun(id), `${title} 负责 AI 第一轮`);
  const r = await call(run.roundId, 'mark_done', { result: failed ? '没有权限，办不成' : '查到 12 张工单', answer: failed ? '仓库没有读权限' : '一共 12 张：#1 … #12', ...(failed ? { ok: false } : {}) });
  check(r.ok, `「${title}」标做完`, r.error);
  done(run.roundId);
  await sleep(300);
  check(taskNow(id)?.status === 'closed', `「${title}」自动关闭`, JSON.stringify(taskNow(id)));
  return id;
}

try {
  csend({ t: 'sup_presence', present: true });
  await sleep(100);

  // ---------- 1. 标做完自动关闭 → 在秘书聊天里紧跟着结果追问 ----------
  const A = await openAndFinish('查工单');
  check(allEvents().some((e) => e.kind === 'sup_msg' && e.result === A && /还有问题直接在这里接着问/.test(e.text)), '结果发回秘书聊天，告诉用户可以直接接着问');
  csend({ t: 'sup_send', text: '那 12 张里哪几张是我的？' });
  let sec = await waitFor(secUser, '追问的秘书轮');
  check(/紧跟在系统发的「查工单」\[task:[^\]]+\] 的结果后面说的/.test(sec.prompt) && /会自动重新打开/.test(sec.prompt), '秘书输入里标出这条多半在追问「查工单」', sec.prompt.slice(-800));
  let rt = await call(sec.roundId, 'relay_to_task', { taskId: A, text: '用户问：那 12 张里哪几张是我的？' });
  check(rt.ok && rt.data?.reopened && /原来已关闭，已经重新打开/.test(rt.data?.note ?? ''), 'relay_to_task 转给已关闭的事项：自动重开，note 如实说', rt.error ?? JSON.stringify(rt.data));
  done(sec.roundId);
  let run = await waitFor(leadRun(A, 'relay'), '重开后负责 AI 的一轮');
  check(/用户在秘书聊天里追问这件事，系统自动重新打开/.test(run.prompt) && /上次关闭时的结果：.{0,40}查到 12 张工单/.test(run.prompt), '负责 AI 输入里有原来的结果和“用户追问、自动重开”');
  check(/哪几张是我的/.test(run.prompt), '负责 AI 收到了追问');
  await sleep(150);
  check(taskNow(A)?.status === 'in_progress', '事项重新打开（进行中）', JSON.stringify(taskNow(A)));
  check(allEvents().some((e) => e.kind === 'lead_msg' && /你在秘书聊天里追问了这件事：已关闭的事项重新打开/.test(e.text)), '事项聊天里记了一句');
  const nRes = allEvents().filter((e) => e.kind === 'sup_msg' && e.result === A).length;
  const r2 = await call(run.roundId, 'mark_done', { result: '你的是 #3 #7', answer: '你名下 2 张：#3、#7' });
  check(r2.ok, '答完再标做完', r2.error);
  done(run.roundId);
  await sleep(300);
  check(taskNow(A)?.status === 'closed', '又自动关闭');
  check(allEvents().filter((e) => e.kind === 'sup_msg' && e.result === A).length === nRes + 1 && allEvents().some((e) => e.kind === 'sup_msg' && e.result === A && /#3、#7/.test(e.text)), '这次的回答也发回秘书聊天');

  // ---------- 2. 办不成关闭的也能追问重开 ----------
  const B = await openAndFinish('查仓库权限', true);
  csend({ t: 'sup_send', text: '我已经给了权限，再试一下' });
  sec = await waitFor(secUser, '追问办不成的秘书轮');
  rt = await call(sec.roundId, 'relay_to_task', { taskId: B, text: '用户说已经给了权限，再试一下' });
  check(rt.ok && rt.data?.reopened, '办不成的事项也能重开', rt.error);
  done(sec.roundId);
  run = await waitFor(leadRun(B, 'relay'), 'B 重开后的一轮');
  await sleep(150);
  check(allEvents().some((e) => e.kind === 'lead_msg' && /办不成关闭的事项重新打开/.test(e.text)), '事项聊天里写明是办不成关闭的', JSON.stringify(allEvents().filter((e) => e.kind === 'lead_msg').map((e) => e.text).slice(-4)) + JSON.stringify(taskNow(B)?.outcome));
  done(run.roundId);

  // ---------- 3. 你自己在网页上开、自己手动关的事项：追问后重开，结果以后也发回秘书聊天 ----------
  const c = await creply({ t: 'task_create', title: '改按钮颜色', lead: true, text: '改按钮颜色' });
  const C = c.data?.task?.id ?? c.task?.id;
  run = await waitFor(leadRun(C), 'C 第一轮');
  done(run.roundId);
  await creply({ t: 'task_status', taskId: C, status: 'closed' });
  await sleep(150);
  check(taskNow(C)?.status === 'closed', '你手动关了 C');
  csend({ t: 'sup_send', text: '改按钮颜色那件事，再改成蓝色' });
  sec = await waitFor(secUser, '追问手动关的秘书轮');
  rt = await call(sec.roundId, 'relay_to_task', { taskId: C, text: '用户要改成蓝色' });
  check(rt.ok && rt.data?.reopened, '你手动关的也能重开', rt.error);
  done(sec.roundId);
  run = await waitFor(leadRun(C, 'relay'), 'C 重开后的一轮');
  const r3 = await call(run.roundId, 'mark_done', { result: '改成蓝色了' });
  check(r3.ok, 'C 标做完', r3.error);
  done(run.roundId);
  await sleep(300);
  check(allEvents().some((e) => e.kind === 'sup_msg' && e.result === C), '网页开的事项经秘书追问后，结果也发回秘书聊天');

  // ---------- 4. 后台协调轮（不是你本人在追问）不能重开 ----------
  const D = await openAndFinish('查日志');
  const cl = await creply({ t: 'task_create', title: '别的事', lead: true, text: '别的事' });
  const E = cl.data?.task?.id ?? cl.task?.id;
  run = await waitFor(leadRun(E), 'E 第一轮');
  const ts = await call(run.roundId, 'tell_secretary', { text: '查日志那件事的结论可能不对' });
  check(ts.ok, '负责 AI 给秘书留话', ts.error);
  done(run.roundId);
  const bg = await waitFor((m) => m.t === 'sup_run' && m.role === 'secretary' && m.trigger === 'relay', '秘书后台协调轮');
  const r4 = await call(bg.roundId, 'relay_to_task', { taskId: D, text: '结论可能不对' });
  check(!r4.ok && /已经关闭了.*用户本人/.test(r4.error ?? ''), '后台协调轮转给已关闭的事项：照旧报错，不重开', r4.error);
  done(bg.roundId);
  await sleep(100);
  check(taskNow(D)?.status === 'closed', 'D 还是关闭的');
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
