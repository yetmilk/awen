// 端到端：后台轮（快查结果交回、事项交回等，没有用户的新消息）Awen 没调用 post_message 时，
// 她最后写的那段话一律不发进聊天，只记在后台（relay/src/roundtext.ts，12-21 14:55、12-23 14:31 两次）；
// 办没办事、只读没只读、一次交回一条还是几条都一样，也不改发模板、不反复叫她。
// 同时核对：用户发消息的轮没 post_message → 照旧发；后台轮 post_message 了 → 照常发、不自动引用用户的话；已经关掉的事项她没说 → 照样交差一条。真 relay + 假电脑端 / 假网页，不跑模型。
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

const FEATURES = ['projects', 'report_status', 'sec_results', 'worktree', 'files', 'supervisor', 'sup_memory', 'orchestration', 'sup_chat', 'lead', 'secretary', 'help', 'ship', 'mem', 'sec_handled', 'readonly_query', 'quick_back'];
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

  // ---------- 3. 快查结果交回：什么都没办、只写了话 → 不发，后台有记录（12-23 14:31 那次） ----------
  const q3 = await quickBackRound('查下 node 版本', 'node 版本', 'v22.10.0');
  const n3 = supMsgs().length;
  csend({ t: 'sup_send', text: '发版平台的进度咋样了？' }); // 后台轮跑着的时候用户又问了一句
  await sleep(100);
  doneText(q3.back.roundId, '这轮没有需要我办的事，我不重复发。');
  const u3 = await waitFor(secUser, '用户那句的一轮');
  check(said('我不重复发').length === 0 && supMsgs().length === n3, '后台轮只写了话：聊天里没有任何新消息', JSON.stringify(supMsgs().slice(n3)));
  check(!!sessionNow(q3.sid)?.quick?.back?.told, '查询结果记成看过了');
  check(/后台轮没发消息.*我不重复发/.test(log), '后台日志里留了那段话');
  check(/发版平台的进度咋样了/.test(u3.prompt), '用户的话照样单独有一轮');
  doneText(u3.roundId, '还在发\n第一张单正在构建。');
  await sleep(400);
  check(said('第一张单正在构建').length === 1, '用户那一轮没 post_message：最后那段照旧发');
  check(!msgs.some(secUser), '有着落了，不再补一轮');

  // ---------- 4. 只用了只读工具 → 不发 ----------
  const q4 = await quickBackRound('查下磁盘', '磁盘还剩多少', '还剩 40G。');
  const n4 = supMsgs().length;
  const rd = await call(q4.back.roundId, 'list_tasks', {});
  check(rd.ok, '她只读了事项列表', rd.error);
  doneText(q4.back.roundId, '磁盘还剩 40G\n够用。');
  await sleep(400);
  check(supMsgs().length === n4, '后台轮只用了只读工具：也不发');

  // ---------- 5. 一次交回两条结果、都没话说 → 不发、不反复叫她、不改发模板 ----------
  csend({ t: 'sup_send', text: '查下内存和 CPU' });
  const s5 = await waitFor(secUser, '用户轮：开两个查询');
  const sids = [];
  for (const question of ['内存多少', 'CPU 多少核']) {
    const r = await call(s5.roundId, 'quick_query', { question, project: 'proj' });
    if (!r.ok) throw new Error('quick_query 失败 ' + r.error);
    sids.push((await waitFor(runOf, '只读查询的 run')).sessionId);
  }
  for (const sid of sids) answer(sid, '查到了 16');
  await sleep(200);
  await call(s5.roundId, 'post_message', { title: '两个一起查', handled: [] });
  done(s5.roundId);
  const b5 = await waitFor(secUser, '两条结果一起交回');
  check(/2 条，是你之前用 quick_query 开的/.test(b5.prompt), '一轮带着两条结果');
  const n5 = supMsgs().length;
  doneText(b5.roundId, '两条都看了，没有要说的。');
  await sleep(800);
  check(supMsgs().length === n5, '两条都没话说：聊天里没有新消息', JSON.stringify(supMsgs().slice(n5)));
  check(sids.every((id) => !!sessionNow(id)?.quick?.back?.told) && !msgs.some(secUser), '两条都记成看过了，不再叫她');

  // ---------- 6. 后台轮 post_message 了 → 照常发，不挂到用户的话下面 ----------
  const q6 = await quickBackRound('查下时区', '服务器时区', 'Asia/Taipei');
  await call(q6.back.roundId, 'post_message', { title: '时区是 Asia/Taipei' });
  doneText(q6.back.roundId, '说过了。');
  await sleep(400);
  const m6 = said('时区是 Asia/Taipei');
  check(m6.length === 1 && !m6[0].replyTo && said('说过了').length === 0, '显式发的照常进聊天，没有自动挂到用户最近那句下面', JSON.stringify(m6));
} catch (err) {
  bad++;
  console.log('✘ 出错', err.message);
} finally {
  ws.close(); client.close(); relay.kill();
  await sleep(500);
  fs.rmSync(data, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  console.log(`\n${ok} 通过，${bad} 失败`);
  process.exit(bad ? 1 : 0);
}
