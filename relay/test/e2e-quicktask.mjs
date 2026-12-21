// 端到端：快速查询自动转成的事项，第一次做完把结论交回 Awen（relay/src/quicktask.ts，用户 12-20）。
// 没报整件事做完的：叫醒 Awen（输入带事项这一轮的完整结论），她说了算回过；没说照模板发（带事项卡片）；再做完一轮不重复；
// 报了整件事做完的也交给 Awen、不另发系统结果，之后追问按普通事项汇报；要你拍板的不回传。真 relay + 假电脑端 / 假网页，不跑模型。
// 用法（在仓库根目录）：node relay/test/e2e-quicktask.mjs relay
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
const RELAY = process.argv[2] ?? 'relay';
const port = await new Promise((r) => { const s = net.createServer(); s.listen(0, () => { const p = s.address().port; s.close(() => r(p)); }); });
const data = fs.mkdtempSync(path.join(os.tmpdir(), 'e2e-qtask-'));
const env = { ...process.env, PORT: String(port), DATA_DIR: data, RELAY_SECRET: 'x'.repeat(40), RELAY_PASSWORD: 'pw123456', RELAY_AGENT_TOKEN: 'agtok-123456', SECRETARY_RELAY_DELAY_MS: '300', LEAD_BATCH_MS: '50', LEAD_BATCH_MAX_MS: '100', QUICK_TIMEOUT_MS: '60000' };
const relay = spawn(process.execPath, ['--import', 'tsx', 'src/server.ts'], { cwd: RELAY, env, stdio: ['ignore', 'pipe', 'pipe'] });
let log = '';
relay.stdout.on('data', (d) => (log += d));
relay.stderr.on('data', (d) => (log += d));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let ok = 0, bad = 0;
const check = (cond, name, extra) => { if (cond) { ok++; console.log('✔', name); } else { bad++; console.log('✘', name, extra ?? ''); } };
for (let i = 0; i < 100; i++) { try { await fetch(`http://127.0.0.1:${port}/api/version`); break; } catch { await sleep(200); } }

const FEATURES = ['projects', 'report_status', 'worktree', 'files', 'supervisor', 'sup_memory', 'orchestration', 'sup_chat', 'lead', 'secretary', 'help', 'ship', 'mem', 'sec_handled', 'readonly_query', 'manager', 'quick_back'];
const msgs = [];
const replies = new Map();
const ws = new WebSocket(`ws://127.0.0.1:${port}/ws?role=agent&token=agtok-123456`);
ws.onmessage = (e) => {
  const m = JSON.parse(e.data);
  if (m.t === 'sup_reply') return replies.get(m.reqId)?.(m);
  // 事项都由 Awen 看管（12-21）：她的判断轮代答——执行 AI 说整件事做完了就验收通过，其他不动
  if (m.t === 'sup_run' && m.trigger === 'manager') return ws.send(JSON.stringify({ t: 'sup_done', roundId: m.roundId, ok: true,
    text: JSON.stringify(/整件事做完/.test(JSON.parse(m.prompt).why ?? '') ? { action: 'done', reason: '核对过' } : { action: 'none' }) }));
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
/** 等到 f() 有值（网页那边的广播会晚一点到） */
const until = async (f, ms = 3000) => { const t0 = Date.now(); for (;;) { const v = f(); if (v || Date.now() - t0 > ms) return v; await sleep(30); } };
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
/** 系统发的事项结果（「…」有结果了 / 做完了，不是查询的模板） */
const resultMsgs = (tid) => supMsgs().filter((e) => !e.quick && (e.taskCards ?? []).includes(tid) && /有结果了|做完了/.test(e.title ?? ''));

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


/** 开一个只读查询，查询说办不了 → 系统自动转成事项；Awen 消化“转成事项”那一条后返回 { q, work, T } */
async function autoTask(text, question) {
  const [q] = await ask(text, [question]);
  ev(q, { kind: 'status', state: 'running' });
  ev(q, { kind: 'text', text: `【需要开事项】要改东西才能查清：${question}\n已查到：线索 A。` });
  ev(q, { kind: 'status', state: 'idle' });
  const work = await waitFor(runOf, '自动转成事项的执行会话');
  const r = await waitFor(secUser, '转了事项叫醒 Awen');
  const T = await until(() => lastTasks().find((t) => t.sessionIds?.includes(work.sessionId)));
  if (!T) throw new Error(`找不到自动开的事项（会话 ${work.sessionId}）\n${log.slice(-1500)}`);
  await call(r.roundId, 'post_message', { title: '查不完，开了事项接着查', tasks: [T.id] });
  done(r.roundId);
  await sleep(300);
  return { q, work: work.sessionId, T };
}
/** 事项执行会话跑完一轮，报 report */
const finish = (sid, report, text = '') => {
  ev(sid, { kind: 'status', state: 'running' });
  if (text) ev(sid, { kind: 'text', text });
  ev(sid, { kind: 'report', ...report });
  ev(sid, { kind: 'status', state: 'idle' });
};
const taskBacks = (q) => backs().filter((e) => e.id === q && e.taskResult);

try {
  csend({ t: 'sup_presence', present: true });
  await sleep(100);

  // ---------- 1. 转成的事项查完一轮（没报 goalDone）：结论交回 Awen，她说了就算回过 ----------
  let { q, work, T } = await autoTask('登录为什么没反应', '登录页为什么点登录没反应');
  check(!!T, '自动开了事项');
  check(taskBacks(q).length === 0, '事项还没做完：没有回传');
  finish(work, { status: 'done', text: '查清了：login.js 第 88 行按钮没绑事件', goalDone: false }, '根因：按钮没绑 click。\n结尾标记 TASK-ROUND-END');
  let r = await waitFor(secUser, '事项查完一轮叫醒 Awen');
  check(r.prompt.includes(`查询 ${q}`) && r.prompt.includes('TASK-ROUND-END') && /事项查完了一轮/.test(r.prompt) && r.prompt.includes(`[task:${T.id}]`), '输入里带事项这一轮的完整结论、写明是哪个事项', r.prompt.slice(-800));
  await until(() => taskBacks(q).length);
  check(taskBacks(q).length === 1 && taskBacks(q)[0].taskId === T.id, 'Awen 会话里记了一条事项结论的 quick_back', JSON.stringify(backs().slice(-2)));
  check(quickSays(q).length === 0, '聊天里没直接贴模板');
  await call(r.roundId, 'post_message', { title: '登录按钮没绑事件', detail: 'login.js 第 88 行，事项里接着修。', tasks: [T.id] });
  done(r.roundId);
  await sleep(300);
  check(!!sessionNow(q)?.quick?.back?.told && sessionNow(q)?.quick?.taskResult?.via === 'back', '记成已回过（查询上记了 taskResult）');
  check(quickSays(q).length === 0 && !msgs.some(secUser), '没有兜底模板、不再叫她');

  // ---------- 2. 同一个事项再做完一轮：不重复回传 ----------
  finish(work, { status: 'done', text: '又看了一遍，结论不变', goalDone: false });
  await sleep(800);
  check(taskBacks(q).length === 1 && !msgs.some(secUser), '第二次做完不再回传、不叫醒 Awen');

  // ---------- 3. 她没接上：照模板发（带事项卡片） ----------
  ({ q, work, T } = await autoTask('支付为什么失败', '支付为什么失败'));
  finish(work, { status: 'done', text: '签名算法用错了 SHA1', goalDone: false });
  r = await waitFor(secUser, '叫醒 Awen（她不说话）');
  done(r.roundId);
  await sleep(300);
  const fb = quickSays(q).filter((e) => (e.taskCards ?? []).includes(T.id));
  check(fb.length === 1 && /SHA1/.test(fb[0].detail ?? '') && /查完一轮/.test(fb[0].title ?? ''), '照模板发一条，带事项卡片和结论', JSON.stringify(quickSays(q)));

  // ---------- 4. 报了整件事做完（goalDone，#350 识图那种）：也交给 Awen、叫醒她接着办，不另发系统的事项结果 ----------
  ({ q, work, T } = await autoTask('识图后加待办', '图里是哪几件事'));
  finish(work, { status: 'done', text: '识图完了：图里 3 件事', goalDone: true }, '1. 买票 2. 订酒店 3. 交报告\nIMG-DONE-END');
  r = await waitFor(secUser, '说了整件事做完也叫醒 Awen');
  check(r.prompt.includes('IMG-DONE-END') && /说整件事做完了/.test(r.prompt) && r.prompt.includes(`[task:${T.id}]`), '输入里带完整结论、写明执行 AI 说做完了、收尾归她', r.prompt.slice(-800));
  await until(() => taskBacks(q).length);
  check(taskBacks(q).length === 1, '记了一条事项结论的 quick_back');
  await sleep(500);
  check(resultMsgs(T.id).length === 0, '没另发系统的事项结果（不双发）', JSON.stringify(resultMsgs(T.id)));
  check(await until(() => lastTasks().find((t) => t.id === T.id)?.status === 'closed'), '事项直接收尾关闭（结论已交给 Awen，不另发结果、不留“待关闭”）');
  check(!lastTasks().find((t) => t.id === T.id)?.done, '事项上没有“待关闭”标记');
  await call(r.roundId, 'post_message', { title: '加好了 3 条待办', tasks: [T.id] });
  done(r.roundId);
  await sleep(1000);
  check(!!sessionNow(q)?.quick?.back?.told && sessionNow(q)?.quick?.taskResult?.via === 'back', '回过了（taskResult 记一次）');
  check(quickSays(q).length === 0 && resultMsgs(T.id).length === 0, '没有兜底模板、也没有系统结果', JSON.stringify(supMsgs().slice(-3)));
  // 之后在事项里追问、又做完：按普通事项汇报，不再回传
  for (const m of msgs.filter(secUser)) done(m.roundId);
  msgs.splice(0, msgs.length);
  // 关了的事项里追问：重新打开，交给执行会话
  csend({ t: 'send', sessionId: work, text: '再看看还有没有第 4 件' });
  await waitFor((m) => runOf(m) && m.sessionId === work, '追问重新打开后交给执行会话');
  finish(work, { status: 'done', text: '追问后补了第 4 件 FOLLOW-UP', goalDone: true });
  await sleep(1500);
  check(taskBacks(q).length === 1, '追问后再做完：不再交 quick_back');
  check(resultMsgs(T.id).some((e) => /FOLLOW-UP/.test(e.detail ?? e.text ?? '')), '追问后的结果照普通事项发', JSON.stringify(supMsgs().slice(-3)));
  for (const m of msgs.filter(secUser)) done(m.roundId);
  msgs.splice(0, msgs.length);

  // ---------- 4b. 说了整件事做完、她没接上：照模板发“做完了”（带事项卡片），不另发系统结果 ----------
  ({ q, work, T } = await autoTask('头像为什么不显示', '头像为什么不显示'));
  finish(work, { status: 'done', text: 'CDN 地址过期，已查清', goalDone: true });
  r = await waitFor(secUser, '叫醒 Awen（她不说话）');
  done(r.roundId);
  await sleep(500);
  const fb2 = quickSays(q).filter((e) => (e.taskCards ?? []).includes(T.id));
  check(fb2.length === 1 && /CDN/.test(fb2[0].detail ?? '') && /做完了/.test(fb2[0].title ?? ''), '兜底照模板发一条“做完了”', JSON.stringify(quickSays(q)));
  check(resultMsgs(T.id).length === 0, '兜底时也没另发系统结果');
  for (const m of msgs.filter(secUser)) done(m.roundId);
  msgs.splice(0, msgs.length);

  // ---------- 5. 要用户拍板（needs_decision）：不是做完，不回传 ----------
  ({ q, work, T } = await autoTask('日志要不要删', '旧日志能不能删'));
  finish(work, { status: 'needs_decision', text: '要删 3GB 旧日志吗？', options: ['删', '不删'] });
  await sleep(1000);
  check(taskBacks(q).length === 0 && !sessionNow(q)?.quick?.taskResult, '要你拍板的不走回传');

  // ---------- 6. Awen 还在消化“转成事项”那条时事项就做完了：那一轮不算回过事项结论，下一轮接着交 ----------
  {
    const [q6] = await ask('缓存为什么不生效', ['缓存为什么不生效']);
    ev(q6, { kind: 'status', state: 'running' });
    ev(q6, { kind: 'text', text: '【需要开事项】要改配置才能查清。\n已查到：TTL 是 0。\n【事项标题】缓存 TTL 修复' });
    ev(q6, { kind: 'status', state: 'idle' });
    const w6 = (await waitFor(runOf, '自动转成事项的执行会话')).sessionId;
    const T6 = await until(() => lastTasks().find((t) => t.sessionIds?.includes(w6)));
    check(T6?.title === '缓存 TTL 修复', '转成的事项用查询 AI 起的精炼标题', T6?.title);
    const r6 = await waitFor(secUser, '转了事项叫醒 Awen');
    finish(w6, { status: 'done', text: 'TTL 配成 0 了，CACHE-ROUND-END', goalDone: false });
    await sleep(500);
    await call(r6.roundId, 'post_message', { title: '开了事项接着查缓存' });
    done(r6.roundId);
    const r7 = await waitFor(secUser, '下一轮接着交事项结论', 40000);
    check(r7.prompt.includes('CACHE-ROUND-END') && r7.prompt.includes(`查询 ${q6}`), '下一轮带上了事项结论（没被上一轮误记成回过）', r7.prompt.slice(-500));
    await call(r7.roundId, 'post_message', { title: '缓存 TTL 配成 0 了' });
    done(r7.roundId);
    await sleep(300);
    check(!!sessionNow(q6)?.quick?.back?.told && quickSays(q6).length === 0, '回过了，没有兜底模板');
  }

  // ---------- 7. 说了整件事做完、Awen 那一轮出错：再交一轮；还出错照模板发“做完了”，全程不另发系统结果 ----------
  {
    for (const m of msgs.filter(secUser)) done(m.roundId);
    msgs.splice(0, msgs.length);
    ({ q, work, T } = await autoTask('报表为什么是空的', '报表为什么是空的'));
    finish(work, { status: 'done', text: '报表 SQL 少了日期条件，ERR-ROUND-END', goalDone: true });
    const e1 = await waitFor(secUser, '叫醒 Awen（第一次出错）');
    check(e1.prompt.includes('ERR-ROUND-END'), '第一次叫醒带着结论');
    done(e1.roundId, false, 'boom');
    const e2 = await waitFor(secUser, '出错后再交一轮', 40000);
    check(e2.prompt.includes('ERR-ROUND-END') && e2.prompt.includes(`查询 ${q}`), '再交的一轮还带着完整结论', e2.prompt.slice(-500));
    done(e2.roundId, false, 'boom');
    await sleep(800);
    const fb3 = quickSays(q).filter((e) => (e.taskCards ?? []).includes(T.id));
    check(fb3.length === 1 && /做完了/.test(fb3[0].title ?? '') && /日期条件/.test(fb3[0].detail ?? ''), '两次出错后照模板发一条“做完了”', JSON.stringify(quickSays(q)));
    check(resultMsgs(T.id).length === 0 && taskBacks(q).length === 1, '没另发系统结果、quick_back 只记一次');
  }
} catch (err) {
  bad++;
  console.log('✘ 异常', err.message);
} finally {
  relay.kill();
  ws.close();
  client.close();
  fs.rmSync(data, { recursive: true, force: true });
  console.log(`\n${ok} 通过，${bad} 失败`);
  process.exit(bad ? 1 : 0);
}
