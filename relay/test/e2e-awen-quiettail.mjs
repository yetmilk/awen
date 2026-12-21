// 端到端：后台轮（快查结果交回、事项交回等，没有用户的新消息）Awen 用工具办了事、没调用 post_message 时，
// 她最后写的那段收尾旁白不发进聊天（relay/src/roundtext.ts，12-21 14:55 快查结果转给 #385 那次）。
// 同时核对原有兜底不变：后台轮什么都没办只写了话 → 照旧发；用户发消息的轮办了事、没 post_message → 照旧发；
// 后台轮只用了只读工具 → 照旧发。真 relay + 假电脑端 / 假网页，不跑模型。
// 用法（在仓库根目录）：node relay/test/e2e-awen-quiettail.mjs relay
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
const RELAY = process.argv[2] ?? 'relay';
const port = await new Promise((r) => { const s = net.createServer(); s.listen(0, () => { const p = s.address().port; s.close(() => r(p)); }); });
const data = fs.mkdtempSync(path.join(os.tmpdir(), 'e2e-qtail-'));
const env = { ...process.env, PORT: String(port), DATA_DIR: data, RELAY_SECRET: 'x'.repeat(40), RELAY_PASSWORD: 'pw123456', RELAY_AGENT_TOKEN: 'agtok-123456', SECRETARY_RELAY_DELAY_MS: '300', LEAD_BATCH_MS: '50', LEAD_BATCH_MAX_MS: '100', QUICK_TIMEOUT_MS: '60000' };
const relay = spawn(process.execPath, ['--import', 'tsx', 'src/server.ts'], { cwd: RELAY, env, stdio: ['ignore', 'pipe', 'pipe'] });
let log = '';
relay.stdout.on('data', (d) => (log += d));
relay.stderr.on('data', (d) => (log += d));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let ok = 0, bad = 0;
const check = (cond, name, extra) => { if (cond) { ok++; console.log('✔', name); } else { bad++; console.log('✘', name, extra ?? ''); } };
for (let i = 0; i < 100; i++) { try { await fetch(`http://127.0.0.1:${port}/api/version`); break; } catch { await sleep(200); } }

const FEATURES = ['projects', 'report_status', 'worktree', 'files', 'supervisor', 'sup_memory', 'orchestration', 'sup_chat', 'lead', 'secretary', 'help', 'ship', 'mem', 'sec_handled', 'readonly_query', 'quick_back'];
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
ws.send(JSON.stringify({ t: 'hello', machine: { id: 'mac', name: '家里Mac' }, projects: [{ id: 'p1', name: 'proj', path: '/tmp/proj', isGit: true }, { id: 'chat', name: '普通对话', path: '/tmp/chat', chat: true }], running: [], features: FEATURES }));
let rq = 0;
const call = (roundId, tool, args) => new Promise((r) => { const reqId = `c${++rq}`; replies.set(reqId, r); ws.send(JSON.stringify({ t: 'sup_call', reqId, roundId, tool, args })); });
const done = (roundId, okk = true, error) => ws.send(JSON.stringify({ t: 'sup_done', roundId, ok: okk, text: '', ...(error ? { error } : {}) }));
const ev = (sid, event) => ws.send(JSON.stringify({ t: 'event', sessionId: sid, event }));
const waitFor = async (pred, what, ms = 6000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { const m = msgs.find(pred); if (m) { msgs.splice(msgs.indexOf(m), 1); return m; } await sleep(30); } throw new Error(`等不到 ${what}\n${log.slice(-2000)}`); };
await sleep(200);

const login = await (await fetch(`http://127.0.0.1:${port}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: 'admin', password: 'pw123456' }) })).json();
const client = new WebSocket(`ws://127.0.0.1:${port}/ws?role=client&token=${login.token}`);
const cmsgs = [];
client.onmessage = (e) => cmsgs.push(JSON.parse(e.data));
await new Promise((r) => (client.onopen = r));
const csend = (m) => client.send(JSON.stringify(m));
const allEvents = () => cmsgs.filter((m) => m.t === 'events').flatMap((m) => m.events);
const supMsgs = () => allEvents().filter((e) => e.kind === 'sup_msg');
const backs = () => allEvents().filter((e) => e.kind === 'quick_back');
const lastTasks = () => [...cmsgs].reverse().find((m) => m.t === 'tasks')?.tasks ?? [];
const sessionNow = (id) => [...cmsgs].reverse().find((m) => m.t === 'session' && m.session.id === id)?.session;
const secUser = (m) => m.t === 'sup_run' && m.role === 'secretary' && m.trigger === 'user';
const runOf = (m) => m.t === 'run';
/** 不是“正在查”状态行的、跟这个查询有关的聊天消息（旧做法的“查到了”、兜底模板） */
const quickSays = (sid) => supMsgs().filter((e) => e.quick?.id === sid && e.quick.state !== 'running');

const answer = (sid, text) => { ev(sid, { kind: 'status', state: 'running' }); ev(sid, { kind: 'text', text }); ev(sid, { kind: 'status', state: 'idle' }); };
const doneText = (roundId, text) => ws.send(JSON.stringify({ t: 'sup_done', roundId, ok: true, text }));
const said = (s) => supMsgs().filter((e) => (e.text ?? '').includes(s) || (e.title ?? '').includes(s));

/** 用户发一句，Awen 这一轮开一个快速查询；结果交回后叫醒她 */
async function quickBackRound(text, question, result) {
  csend({ t: 'sup_send', text });
  const sec = await waitFor(secUser, `Awen 轮（${text}）`);
  const r = await call(sec.roundId, 'quick_query', { question, project: 'proj' });
  if (!r.ok) throw new Error('quick_query 失败 ' + r.error);
  const sid = (await waitFor(runOf, '只读查询的 run')).sessionId;
  await call(sec.roundId, 'post_message', { title: '我先查一下', handled: [] });
  done(sec.roundId);
  answer(sid, result);
  const back = await waitFor(secUser, '查完叫醒 Awen');
  return { sid, back };
}

try {
  csend({ t: 'sup_presence', present: true });
  await sleep(100);

  // ---------- 0. 用户让开个事项（之后把查询结果转给它） ----------
  csend({ t: 'sup_send', text: '开个事项排查登录报错' });
  const s0 = await waitFor(secUser, '用户轮：开事项');
  const made = await call(s0.roundId, 'create_task', { title: '排查登录报错', project: 'proj', text: '排查登录报错' });
  check(made.ok && made.data?.taskId, '开了事项', JSON.stringify(made));
  const taskId = made.data.taskId;
  await waitFor(runOf, '事项的执行会话开跑');
  // 用户轮：办了事、没 post_message，最后那段照旧发（你问的话总要有个回音）
  doneText(s0.roundId, '开好了：排查登录报错\n已经开始查。');
  await sleep(400);
  check(said('开好了：排查登录报错').length === 1, '用户发消息的轮：办了事没 post_message，最后那段照旧发进聊天');

  // ---------- 1. 快查结果交回：转给事项、没 post_message，收尾旁白不发 ----------
  const q1 = await quickBackRound('查下登录报错日志', '登录报错日志在哪', '日志在 /var/log/app/login.log，最近一条是 token 过期。');
  check(/## 用户的新消息\n（空）/.test(q1.back.prompt), '这一轮没有用户的新消息（后台轮）');
  const rel = await call(q1.back.roundId, 'relay_to_task', { taskId, text: '只读查到：日志在 /var/log/app/login.log，最近一条是 token 过期', relation: 'continue' });
  check(rel.ok, 'Awen 把结果转给了事项', rel.error);
  doneText(q1.back.roundId, '已将只读排查结果作为依据转给事项，未额外在聊天里打扰用户。');
  await sleep(400);
  check(said('未额外在聊天里打扰用户').length === 0, '收尾旁白没有发进聊天', JSON.stringify(supMsgs().slice(-3)));
  check(quickSays(q1.sid).length === 0, '也没有照模板发查询结果（她转了话，算接住了）');
  check(!!sessionNow(q1.sid)?.quick?.back?.told, '查询结果记成已处理');
  check(!msgs.some(secUser), '不再叫她');

  // ---------- 2. 快查结果交回：挂“待你处理”、没 post_message，旁白不发 ----------
  const q2 = await quickBackRound('查下证书什么时候过期', '证书过期时间', '证书 12-30 过期。');
  const ak = await call(q2.back.roundId, 'ask_user', { kind: 'decision', title: '证书 12-30 过期，要不要现在续？', text: '证书 12-30 过期' });
  check(ak.ok, 'Awen 挂了一件待你处理', ak.error);
  doneText(q2.back.roundId, '已把续证书的事挂进待你处理，没在聊天里说。');
  await sleep(400);
  check(said('没在聊天里说').length === 0, '挂待你处理之后的旁白也不发');

  // ---------- 3. 快查结果交回：什么都没办、只写了话 → 照旧发 ----------
  const q3 = await quickBackRound('查下 node 版本', 'node 版本', 'v22.10.0');
  doneText(q3.back.roundId, 'node 是 v22.10.0\n查过了，版本够新。');
  await sleep(400);
  check(said('node 是 v22.10.0').length === 1, '后台轮没调工具只写了话：照旧发进聊天');
  check(quickSays(q3.sid).length === 0, '发了她的话就不再发模板');

  // ---------- 4. 快查结果交回：只用了只读工具 → 照旧发 ----------
  const q4 = await quickBackRound('查下磁盘', '磁盘还剩多少', '还剩 40G。');
  const rd = await call(q4.back.roundId, 'list_tasks', {});
  check(rd.ok, '她只读了事项列表', rd.error);
  doneText(q4.back.roundId, '磁盘还剩 40G\n够用。');
  await sleep(400);
  check(said('磁盘还剩 40G').length === 1, '后台轮只用了只读工具：最后那段照旧发');
} catch (err) {
  bad++;
  console.log('✘ 出错', err.message);
} finally {
  ws.close(); client.close(); relay.kill();
  fs.rmSync(data, { recursive: true, force: true });
  console.log(`\n${ok} 通过，${bad} 失败`);
  process.exit(bad ? 1 : 0);
}
