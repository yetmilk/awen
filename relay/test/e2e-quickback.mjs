// 端到端：快速查询的结果交给 Awen 消化后再跟用户说（relay/src/quickback.ts，用户 12-20）。
// 电脑端带 quick_back：查完不往聊天里发“查到了”，Awen 会话里记一条看不见的 quick_back，叫醒 Awen 跑一轮（输入带完整结果）；
// 她 post_message 了就算回过；没说没动照模板发；出错再交一轮、到上限照模板；两个查询先后结束各交一次、不丢不重复；
// 只读办不了自动转事项的不叫醒她。真 relay + 假电脑端 / 假网页，不跑模型。
// 用法（在仓库根目录）：node relay/test/e2e-quickback.mjs relay
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
const RELAY = process.argv[2] ?? 'relay';
const port = await new Promise((r) => { const s = net.createServer(); s.listen(0, () => { const p = s.address().port; s.close(() => r(p)); }); });
const data = fs.mkdtempSync(path.join(os.tmpdir(), 'e2e-qback-'));
const env = { ...process.env, PORT: String(port), DATA_DIR: data, RELAY_SECRET: 'x'.repeat(40), RELAY_PASSWORD: 'pw123456', RELAY_AGENT_TOKEN: 'agtok-123456', SECRETARY_RELAY_DELAY_MS: '300', LEAD_BATCH_MS: '50', LEAD_BATCH_MAX_MS: '100', QUICK_TIMEOUT_MS: '60000' };
const relay = spawn(process.execPath, ['--import', 'tsx', 'src/server.ts'], { cwd: RELAY, env, stdio: ['ignore', 'pipe', 'pipe'] });
let log = '';
relay.stdout.on('data', (d) => (log += d));
relay.stderr.on('data', (d) => (log += d));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let ok = 0, bad = 0;
const check = (cond, name, extra) => { if (cond) { ok++; console.log('✔', name); } else { bad++; console.log('✘', name, extra ?? ''); } };
for (let i = 0; i < 100; i++) { try { await fetch(`http://127.0.0.1:${port}/api/version`); break; } catch { await sleep(200); } }

const FEATURES = ['projects', 'report_status', 'worktree', 'files', 'supervisor', 'sup_memory', 'orchestration', 'sup_chat', 'lead', 'secretary', 'help', 'ship', 'mem', 'sec_handled', 'readonly_query', 'quick_back', 'sec_results'];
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

/** 用户发一句，Awen 这一轮开 n 个快速查询 */
async function ask(text, questions) {
  csend({ t: 'sup_send', text });
  const sec = await waitFor(secUser, `Awen 轮（${text}）`);
  const sids = [];
  for (const question of questions) {
    const r = await call(sec.roundId, 'quick_query', { question, project: 'proj' });
    if (!r.ok) throw new Error('quick_query 失败 ' + r.error);
    sids.push((await waitFor(runOf, '只读查询的 run')).sessionId);
  }
  await call(sec.roundId, 'post_message', { title: '我先查一下', handled: [] });
  done(sec.roundId);
  return sids;
}
const answer = (sid, text) => { ev(sid, { kind: 'status', state: 'running' }); ev(sid, { kind: 'text', text }); ev(sid, { kind: 'status', state: 'idle' }); };

try {
  csend({ t: 'sup_presence', present: true });
  await sleep(100);

  // ---------- 1. 查到了：不往聊天里发原文，叫醒 Awen，输入里是完整结果；她说了就算回过 ----------
  const LONG = `relay/src/server.ts 一共 7032 行。\n${'明细：'.padEnd(2600, '行')}\n结尾标记 END-OF-ANSWER`;
  let [s1] = await ask('看下 server.ts 有多少行', ['relay/src/server.ts 有多少行']);
  answer(s1, LONG);
  let r1 = await waitFor(secUser, '查完叫醒 Awen');
  check(/快速查询的结果（1 条/.test(r1.prompt) && r1.prompt.includes('END-OF-ANSWER') && r1.prompt.includes('7032 行'), 'Awen 被叫醒，输入里带完整结果（不按聊天长度截）', r1.prompt.slice(-600));
  check(/## 用户的新消息\n（空）/.test(r1.prompt), '这一轮没有用户的新消息');
  check(quickSays(s1).length === 0, '聊天里没有直接发“查到了”原文');
  // 叫醒 Awen（发给电脑）和这条记录（发给网页）走两条连接，网页这边可能晚到一点
  for (let i = 0; i < 60 && !backs().some((e) => e.id === s1 && e.state === 'done'); i++) await sleep(30);
  check(backs().some((e) => e.id === s1 && e.state === 'done'), 'Awen 会话里记了一条看不见的 quick_back（网页据此把状态行改成查过了）');
  const p1 = await call(r1.roundId, 'post_message', { title: 'server.ts 有 7032 行', detail: '比上周多了 300 行左右。' });
  check(p1.ok, '她用 post_message 回用户', p1.error);
  done(r1.roundId);
  await sleep(300);
  check(supMsgs().some((e) => e.title === 'server.ts 有 7032 行') && quickSays(s1).length === 0, '用户看到的是 Awen 消化后的话，没有模板');
  check(!!sessionNow(s1)?.quick?.back?.told, '记成已回过');
  check(!msgs.some(secUser), '回过了不再叫她');

  // ---------- 2. 两个查询先后结束：各交一次，不丢不重复 ----------
  const [a, b] = await ask('查两件事', ['README 写了什么', 'package.json 版本号']);
  answer(a, 'README 讲的是 Awen。');
  const ra = await waitFor(secUser, '第一个查完叫醒 Awen');
  check(ra.prompt.includes(`查询 ${a}`) && !ra.prompt.includes(`查询 ${b}`), '第一轮只带先查完的那个');
  answer(b, '版本号 0.9.1。');
  await sleep(300);
  check(!msgs.some(secUser), '她还在跑：第二个先压着，不另开一轮');
  await call(ra.roundId, 'post_message', { title: 'README 讲的是 Awen' });
  done(ra.roundId);
  const rb = await waitFor(secUser, '第一轮结束后接着交第二个');
  check(rb.prompt.includes(`查询 ${b}`) && !rb.prompt.includes(`### 查询 ${a}`) && rb.prompt.includes('0.9.1'), '第二轮只带第二个（第一个只在聊天记录里一行）');
  await call(rb.roundId, 'post_message', { title: '版本号是 0.9.1' });
  done(rb.roundId);
  await sleep(300);
  check(!msgs.some(secUser) && quickSays(a).length === 0 && quickSays(b).length === 0, '都回过了，没有重复、没有模板');

  // 两条查询在同一轮未结束时返回，下一轮一次交接，只确认第一条。
  const [x, y] = await ask('查询两份版本', ['中转版本', '电脑版本']);
  csend({ t: 'sup_send', text: '先看中转版本' });
  const foreground = await waitFor(secUser, '插话');
  answer(x, '中转版本甲');
  answer(y, '电脑版本乙');
  await call(foreground.roundId, 'post_message', { title: '收到' });
  done(foreground.roundId);
  const pair = await waitFor(secUser, '两份回传');
  check(pair.background && pair.prompt.includes('## 回传核对') && !pair.delta, '纯后台收到两份结果，不接前台长会话');
  const partial = await call(pair.roundId, 'post_message', { title: '中转版本甲', results: [x], finished: true });
  check(partial.data?.remainingResults?.[0] === y && !partial.data.end, '回传未全部处理，不能提前收工');
  done(pair.roundId);
  const remaining = await waitFor(secUser, '剩余回传');
  check(remaining.prompt.includes('### 查询 ' + y) && !remaining.prompt.includes('### 查询 ' + x), '只有未确认的一条重新交回');
  const finished = await call(remaining.roundId, 'post_message', { title: '电脑版本乙', finished: true });
  check(finished.data?.end, '明确办完后省掉下一次模型调用');
  done(remaining.roundId);
  await sleep(150);

  // ---------- 3. 她那一轮没说话也没动作：照模板发，不石沉大海 ----------
  [s1] = await ask('看下 LICENSE', ['LICENSE 是什么协议']);
  answer(s1, 'MIT 协议。');
  r1 = await waitFor(secUser, '叫醒 Awen（她不说话）');
  done(r1.roundId);
  await sleep(300);
  const fb = quickSays(s1);
  check(fb.length === 1 && /MIT/.test(fb[0].detail ?? ''), '她没接上：照模板发一条（带结果）', JSON.stringify(fb));
  check(!msgs.some(secUser), '兜底之后不再叫她');

  // ---------- 4. 她那一轮出错：再交一轮；还错照模板发；不出“这一轮我没办成” ----------
  [s1] = await ask('看下 .gitignore', ['.gitignore 里有什么']);
  answer(s1, '有 node_modules 和 out/。');
  r1 = await waitFor(secUser, '叫醒 Awen（第一次出错）');
  done(r1.roundId, false, '模型出错了');
  const r2 = await waitFor(secUser, '出错后再交一轮');
  check(r2.prompt.includes(`查询 ${s1}`), '再交的一轮还带着这条结果');
  done(r2.roundId, false, '又出错了');
  await sleep(300);
  check(quickSays(s1).length === 1 && /node_modules/.test(quickSays(s1)[0].detail ?? ''), '两轮都出错：照模板发');
  check(!allEvents().some((e) => e.kind === 'notice' && /没办成/.test(e.text)), '只是消化查询的那一轮出错：不提示“这一轮我没办成”');

  // ---------- 5. 只读办不了：自动转事项，不算结果，不叫醒她、聊天里不贴模板 ----------
  const nTasks = lastTasks().length;
  [s1] = await ask('登录页为什么没反应', ['登录页为什么点登录没反应']);
  ev(s1, { kind: 'status', state: 'running' });
  ev(s1, { kind: 'text', text: '【需要开事项】要改 login.js 第 88 行。\n已查到：按钮没有绑定事件。' });
  ev(s1, { kind: 'status', state: 'idle' });
  const work = await waitFor(runOf, '自动转成事项的执行会话');
  await sleep(600);
  const T = lastTasks().find((t) => t.sessionIds?.includes(work.sessionId));
  check(lastTasks().length === nTasks + 1 && !!T, '开了一个事项');
  check(!msgs.some(secUser) && allEvents().some((e) => e.kind === 'quick_back' && e.id === s1 && e.taskId === T?.id), '半路转成事项：不叫醒 Awen，只把状态行改成那个事项');
  check(quickSays(s1).length === 0, '聊天里不直接贴“转成事项”的模板');
  ev(work.sessionId, { kind: 'status', state: 'running' });
  ev(work.sessionId, { kind: 'status', state: 'idle' });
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
