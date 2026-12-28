// 端到端：堵住后台静默巡检/查询（含超时/需要开事项自动转成的临时事项）误插主聊天的 bug。
// 覆盖 3 大核心分支 + 边界：
// 1. 后台定时唤醒 quick_query（含超时自动转事项）查完无事跳过或静默关项 → 主聊天零插播；
// 2. 后台查询转事项发现问题，relay_to_task 转给已有事项并 close_task 关掉临时查询事项（及多轮后 goalDone:true） → 主聊天零插播；
// 3. 混合轮（用户聊天 + 后台巡检同轮到达）不把后台巡检事项硬挂到无关回复上；
// 4. 用户主动交代的查询/事项，以及后台查询真正连续出错时的兜底 → 照常送达不丢消息。
// 真 relay + 假电脑端 / 假网页，独立随机端口与临时 DATA_DIR，严格隔离真机。
// 用法（在仓库根目录）：node relay/test/e2e-bg-silent-back.mjs relay
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';

const RELAY = process.argv[2] ?? 'relay';
const port = await new Promise((r) => { const s = net.createServer(); s.listen(0, () => { const p = s.address().port; s.close(() => r(p)); }); });
const data = fs.mkdtempSync(path.join(os.tmpdir(), 'e2e-bg-silent-'));

const env = {
  ...process.env,
  PORT: String(port),
  DATA_DIR: data,
  RELAY_SECRET: 'x'.repeat(40),
  RELAY_PASSWORD: 'pw123456',
  RELAY_AGENT_TOKEN: 'agtok-bg-silent',
  AUTO_UPDATE_AGENTS: '0',
  SECRETARY_RELAY_DELAY_MS: '100',
  LEAD_BATCH_MS: '50',
  LEAD_BATCH_MAX_MS: '100',
  QUICK_TIMEOUT_MS: '2500',
  QUICK_BACK_STALE_MS: '30000',
  TODO_TICK_MS: '200',
  TODO_ADD_DELAY_MS: '100',
};

const relay = spawn(process.execPath, ['--import', 'tsx', 'src/server.ts'], { cwd: RELAY, env, stdio: ['ignore', 'pipe', 'pipe'] });
let log = '';
relay.stdout.on('data', (d) => (log += d));
relay.stderr.on('data', (d) => (log += d));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let ok = 0, bad = 0;
const check = (cond, name, extra) => { if (cond) { ok++; console.log('✔', name); } else { bad++; console.log('✘', name, extra ?? ''); } };
for (let i = 0; i < 100; i++) { try { await fetch(`http://127.0.0.1:${port}/api/version`); break; } catch { await sleep(150); } }

// 在任何连接触碰 todoWakes 缓存前写入 1 条真实定时唤醒（走真正的 todoWakes.tick → timer wake 后台轮）
const accId = JSON.parse(fs.readFileSync(path.join(data, 'accounts.json'), 'utf8')).accounts[0].id;
fs.mkdirSync(path.join(data, 'todowakes'), { recursive: true });
fs.writeFileSync(path.join(data, 'todowakes', `${accId}.json`), JSON.stringify({
  wakes: [{ id: 'wk1', kind: 'other', at: Date.now() + 1200, note: '每小时例行巡检平台状态，正常不打扰', createdAt: Date.now() - 1000 }],
  due: [], changes: [], events: { day: '', n: 0 }, seq: 1,
}));

const FEATURES = ['projects', 'report_status', 'worktree', 'files', 'supervisor', 'sup_memory', 'orchestration', 'sup_chat', 'lead', 'secretary', 'help', 'ship', 'mem', 'sec_handled', 'readonly_query', 'manager', 'quick_back', 'sec_results'];
const msgs = [];
const replies = new Map();
const ws = new WebSocket(`ws://127.0.0.1:${port}/ws?role=agent&token=agtok-bg-silent`);
ws.onmessage = (e) => {
  const m = JSON.parse(e.data);
  if (m.t === 'sup_reply') return replies.get(m.reqId)?.(m);
  if (m.t === 'sup_run' && m.trigger === 'manager') {
    return ws.send(JSON.stringify({ t: 'sup_done', roundId: m.roundId, ok: true, text: JSON.stringify(/整件事做完/.test(JSON.parse(m.prompt).why ?? '') ? { action: 'done', reason: '核对过' } : { action: 'none' }) }));
  }
  msgs.push(m);
  if (m.reqId && m.t !== 'sup_run') ws.send(JSON.stringify({ t: 'reply', reqId: m.reqId, ok: true, data: {} }));
};
await new Promise((r) => (ws.onopen = r));
ws.send(JSON.stringify({
  t: 'hello',
  machine: { id: 'mac', name: '测试Mac' },
  projects: [{ id: 'p1', name: 'proj', path: '/tmp/proj', isGit: true }, { id: 'chat', name: '普通对话', path: '/tmp/chat', chat: true }],
  running: [],
  features: FEATURES,
}));

let rq = 0;
const call = (roundId, tool, args) => new Promise((r) => { const reqId = `c${++rq}`; replies.set(reqId, r); ws.send(JSON.stringify({ t: 'sup_call', reqId, roundId, tool, args })); });
const done = (roundId, okk = true, text = '', error) => ws.send(JSON.stringify({ t: 'sup_done', roundId, ok: okk, text, ...(error ? { error } : {}) }));
const ev = (sid, event) => ws.send(JSON.stringify({ t: 'event', sessionId: sid, event }));
const waitFor = async (pred, what, ms = 10000) => {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) {
    const m = msgs.find(pred);
    if (m) { msgs.splice(msgs.indexOf(m), 1); return m; }
    await sleep(30);
  }
  throw new Error(`等不到 ${what}\n${log.slice(-2000)}`);
};
const until = async (f, ms = 4000) => { const t0 = Date.now(); for (;;) { const v = f(); if (v || Date.now() - t0 > ms) return v; await sleep(30); } };

const login = await (await fetch(`http://127.0.0.1:${port}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: 'admin', password: 'pw123456' }) })).json();
const client = new WebSocket(`ws://127.0.0.1:${port}/ws?role=client&token=${login.token}`);
const cmsgs = [];
client.onmessage = (e) => cmsgs.push(JSON.parse(e.data));
await new Promise((r) => (client.onopen = r));
const csend = (m) => client.send(JSON.stringify(m));
const allEvents = () => cmsgs.filter((m) => m.t === 'events').flatMap((m) => m.events);
const supMsgs = () => allEvents().filter((e) => e.kind === 'sup_msg');
const lastTasks = () => [...cmsgs].reverse().find((m) => m.t === 'tasks')?.tasks ?? [];
const taskNow = (id) => lastTasks().find((t) => t.id === id);
const sessionNow = (id) => [...cmsgs].reverse().find((m) => m.t === 'session' && m.session.id === id)?.session;
const secUser = (m) => m.t === 'sup_run' && m.role === 'secretary' && m.trigger === 'user';
const runOf = (m) => m.t === 'run';
const finishTask = (sid, report, text = '') => {
  ev(sid, { kind: 'status', state: 'running' });
  if (text) ev(sid, { kind: 'text', text });
  ev(sid, { kind: 'report', ...report });
  ev(sid, { kind: 'status', state: 'idle' });
};
/** 触发一次独立的后台待办变更唤醒（不依赖分钟边界，走真实的 todoWakes 链路） */
let todoSeq = 0;
async function triggerBgWake() {
  csend({ t: 'todo', op: 'add', item: { title: `内部巡检触发-${++todoSeq}` } });
  return await waitFor((m) => secUser(m) && m.background, `后台唤醒轮 #${todoSeq}`);
}

try {
  csend({ t: 'sup_presence', present: true });
  // 初始化 Awen 会话（确保 supervisor 会话存在）
  csend({ t: 'sup_send', text: '你好' });
  const initRound = await waitFor(secUser, '初始化对话轮');
  await call(initRound.roundId, 'post_message', { title: '在的', handled: [] });
  done(initRound.roundId, true, '');
  await sleep(150);

  // ============================================================================
  // 分支 ①-a：真实定时唤醒发起 quick_query → 查完正常 → Awen 空回静默消化 → 主聊天零插播
  // ============================================================================
  const w1 = await waitFor((m) => secUser(m) && m.background && m.prompt.includes('例行巡检平台状态'), '预置定时唤醒轮');
  const q1Call = await call(w1.roundId, 'quick_query', { question: '巡检平台健康状态', project: 'proj' });
  check(q1Call.ok, '①-a 定时唤醒轮发起 quick_query', q1Call.error);
  const q1Sid = (await waitFor(runOf, 'q1 只读查询')).sessionId;
  done(w1.roundId, true, '');
  await sleep(200);
  check(sessionNow(q1Sid)?.quick?.starter?.by === 'awen' && sessionNow(q1Sid)?.quick?.starter?.via === 'back',
    '①-a 定时唤醒发起的 quick_query 记为 starter={by:awen,via:back}', JSON.stringify(sessionNow(q1Sid)?.quick?.starter));

  const countBeforeQ1Done = supMsgs().length;
  ev(q1Sid, { kind: 'status', state: 'running' });
  ev(q1Sid, { kind: 'text', text: '巡检完成，平台正常无须介入。' });
  ev(q1Sid, { kind: 'status', state: 'idle' });
  const q1Back = await waitFor(secUser, 'q1 查完交回 Awen');
  check(q1Back.prompt.includes('后台 / 自主发起的只读查询') && q1Back.prompt.includes('不调用也不会往聊天发消息'), '①-a 输入准确标明静默核对规则');
  // Awen 决定不打扰，空回且不调写工具
  done(q1Back.roundId, true, '');
  await sleep(400);
  check(supMsgs().length === countBeforeQ1Done, '①-a 后台快查正常空回静默消化：主聊天零插播', JSON.stringify(supMsgs().slice(countBeforeQ1Done)));
  check(!!sessionNow(q1Sid)?.quick?.back?.told, '①-a 已标记 told，不重交');
  check(!msgs.some(secUser), '①-a 不再重复唤醒');

  // ============================================================================
  // 分支 ①-b：后台定时 quick_query 超时自动转事项 → 查完无新候选，Awen 静默跳过并关项 → 主聊天零插播
  // （复现 09:41/10:38/12:40 巡检正常 & 14:04 查单补位无新候选跳过）
  // ============================================================================
  const w2 = await triggerBgWake();
  const q2Call = await call(w2.roundId, 'quick_query', { question: '14:00 查单补位巡检', project: 'proj' });
  check(q2Call.ok, '①-b 后台轮发起 quick_query', q2Call.error);
  const q2Sid = (await waitFor(runOf, 'q2 只读查询')).sessionId;
  done(w2.roundId, true, '');
  ev(q2Sid, { kind: 'status', state: 'running' });
  ev(q2Sid, { kind: 'text', text: '正在拉取工单列表…' });
  await sleep(200);
  const countBeforeQ2Timeout = supMsgs().length;
  // 等 QUICK_TIMEOUT_MS=2500 超时 → 自动停掉并转成临时事项（半路不叫醒 Awen、不发聊天）
  await waitFor((m) => m.t === 'stop' && m.sessionId === q2Sid, 'q2 超时停止', 8000);
  const t1Run = await waitFor(runOf, 'q2 超时自动转成的临时事项');
  ev(q2Sid, { kind: 'status', state: 'stopped' });
  const T1 = await until(() => lastTasks().find((t) => t.sessionIds?.includes(t1Run.sessionId)));
  check(!!T1 && T1.starter?.by === 'awen' && T1.starter?.via === 'back' && T1.starter?.quick === true,
    '①-b 超时转成的临时事项继承 starter={by:awen,via:back,quick:true}', JSON.stringify(T1?.starter));

  // 临时事项 T1 完成（goalDone: true，directResult 自动关项并 taskBack 交回 Awen）
  finishTask(t1Run.sessionId, { status: 'done', text: '14:02 查单补位无新候选，本轮跳过', goalDone: true }, '全量排查完毕，无新增候选单。');
  const t1Back = await waitFor(secUser, 'T1 查完交回 Awen');
  check(taskNow(T1.id)?.fromQuick === q2Sid && t1Back.prompt.includes('14:02 查单补位无新候选') && t1Back.prompt.includes('不调用也不会往聊天发消息'), '①-b 临时事项结果交回 Awen');
  // 模拟 14:04 现场：Awen 调 close_task 并写“本轮跳过补位，不发聊天打扰”，不调 post_message
  const cl1 = await call(t1Back.roundId, 'close_task', { taskId: T1.id, reason: '无新候选，静默跳过' });
  check(cl1.ok, '①-b Awen 调用 close_task', cl1.error);
  done(t1Back.roundId, true, '本轮跳过补位，不发聊天打扰。');
  await sleep(500);
  check(supMsgs().length === countBeforeQ2Timeout, '①-b 超时转事项查完静默跳过并关项：主聊天零插播（无“系统发的事项结果”）', JSON.stringify(supMsgs().slice(countBeforeQ2Timeout)));
  check(!!taskNow(T1.id)?.resultBack?.told && !taskNow(T1.id)?.resultBack?.fellBack, '①-b 已标记 told 且未触发 fellBack', JSON.stringify(taskNow(T1.id)?.resultBack));

  // ============================================================================
  // 分支 ②：后台查询转事项发现卡点 → relay_to_task 转给已有事项并 close_task 关掉临时事项 → 主聊天零插播
  // （复现 14:12 1dbfa91d 发现卡点转 #566 并关项）
  // ============================================================================
  csend({ t: 'sup_send', text: '开个事项排查发版卡点' });
  const uOpen = await waitFor(secUser, '用户开已有排查事项');
  const exRes = await call(uOpen.roundId, 'create_task', { title: '排查发版卡点', project: 'proj', text: '跟进发版卡点' });
  const exRun = await waitFor(runOf, '已有排查事项启动');
  const T_EX = await until(() => taskNow(exRes.data?.taskId));
  await call(uOpen.roundId, 'post_message', { title: '已开事项排查发版卡点', tasks: [T_EX.id], handled: [] });
  done(uOpen.roundId, true, '');
  ev(exRun.sessionId, { kind: 'status', state: 'running' });
  ev(exRun.sessionId, { kind: 'status', state: 'idle' });
  await sleep(200);

  const w3 = await triggerBgWake();
  await call(w3.roundId, 'quick_query', { question: '14:00 发版巡检', project: 'proj', independent: true });
  const q3Sid = (await waitFor(runOf, 'q3 只读查询')).sessionId;
  done(w3.roundId, true, '');
  await sleep(150);
  const countBeforeQ3 = supMsgs().length;
  ev(q3Sid, { kind: 'status', state: 'running' });
  ev(q3Sid, { kind: 'text', text: '【需要开事项】需要深度排查发版流水线状态。\n已查到：构建队列停滞。' });
  ev(q3Sid, { kind: 'status', state: 'idle' });
  const t2Run = await waitFor(runOf, 'q3 自动转成的临时事项 T2');
  const T2 = await until(() => lastTasks().find((t) => t.sessionIds?.includes(t2Run.sessionId)));
  check(!!T2 && T2.starter?.by === 'awen' && T2.starter?.via === 'back', '② 临时巡检事项 T2 记为后台/自主起头');

  // T2 查完一轮（goalDone: false，事项还开着），Awen 转给 T_EX 并关闭 T2
  finishTask(t2Run.sessionId, { status: 'done', text: '14:10 巡检发现构建卡点', goalDone: false }, '构建队列卡在 step 3。');
  const t2Back = await waitFor(secUser, 'T2 查完交回 Awen');
  const rel = await call(t2Back.roundId, 'relay_to_task', { taskId: T_EX.id, text: '14:10 巡检发现构建队列卡在 step 3，请一并排查' });
  check(rel.ok && rel.data?.delivered === true, '② relay_to_task 成功转给已有事项', JSON.stringify(rel));
  const exRelayed = await waitFor((m) => runOf(m) && m.sessionId === exRun.sessionId, '已有事项收到转达消息');
  check(exRelayed.text.includes('step 3'), '② 已有事项真实收到巡检卡点内容');
  const cl2 = await call(t2Back.roundId, 'close_task', { taskId: T2.id, reason: '已转给已有排查事项，关闭临时巡检事项' });
  check(cl2.ok, '② close_task 关掉临时巡检事项 T2', cl2.error);
  done(t2Back.roundId, true, '14:10 巡检卡点已转给排查事项并关闭临时事项，不打扰用户。');
  await sleep(500);
  check(taskNow(T2.id)?.status === 'closed', '② 临时事项 T2 已关闭');
  check(supMsgs().length === countBeforeQ3, '② 转给已有事项并关掉临时巡检事项：主聊天零插播', JSON.stringify(supMsgs().slice(countBeforeQ3)));
  check(!!taskNow(T2.id)?.resultBack?.told && !taskNow(T2.id)?.resultBack?.fellBack, '② T2 标记 told 且未触发 fellBack');

  // ============================================================================
  // 分支 ②-b：后台巡检临时事项跑第 2 轮并 goalDone: true → 仍回 Awen、不直发 reportResult
  // ============================================================================
  const w4 = await triggerBgWake();
  await call(w4.roundId, 'quick_query', { question: '两轮巡检测试', project: 'proj', independent: true });
  const q4Sid = (await waitFor(runOf, 'q4 只读查询')).sessionId;
  done(w4.roundId, true, '');
  await sleep(150);
  const countBeforeQ4 = supMsgs().length;
  ev(q4Sid, { kind: 'status', state: 'running' });
  ev(q4Sid, { kind: 'text', text: '【需要开事项】需要继续查。' });
  ev(q4Sid, { kind: 'status', state: 'idle' });
  const t3Run = await waitFor(runOf, 'T3 执行会话');
  const T3 = await until(() => lastTasks().find((t) => t.sessionIds?.includes(t3Run.sessionId)));
  // Round 1 (goalDone: false)
  finishTask(t3Run.sessionId, { status: 'done', text: '第一轮查完，再确认一下日志', goalDone: false });
  const t3r1 = await waitFor(secUser, 'T3 第一轮交回');
  await call(t3r1.roundId, 'relay_to_task', { taskId: T3.id, text: '继续查完日志确认' });
  await waitFor((m) => runOf(m) && m.sessionId === t3Run.sessionId, 'T3 第二轮开跑');
  done(t3r1.roundId, true, '');
  // Round 2 (goalDone: true) → 即使 quick.taskResult 已在第 1 轮记过，仍路由到 taskBack 而非 reportResult
  finishTask(t3Run.sessionId, { status: 'done', text: '第二轮查完，全部正常', goalDone: true });
  const t3r2 = await waitFor(secUser, 'T3 第二轮交回 Awen（不走 reportResult）');
  check(t3r2.prompt.includes('第二轮查完，全部正常'), '②-b 多轮后台巡检第 2 轮仍交回 Awen');
  done(t3r2.roundId, true, '全部正常，不打扰。');
  await sleep(500);
  check(supMsgs().length === countBeforeQ4, '②-b 多轮后台巡检终态静默消化：主聊天零插播', JSON.stringify(supMsgs().slice(countBeforeQ4)));

  // ============================================================================
  // 分支 ②-c：混合轮（用户发消息 + 后台巡检终态同轮到达）→ 不把巡检事项硬挂到无关回复，也不报错要求填 results
  // ============================================================================
  const w5 = await triggerBgWake();
  await call(w5.roundId, 'quick_query', { question: '混合轮巡检', project: 'proj', independent: true });
  const q5Sid = (await waitFor(runOf, 'q5 只读查询')).sessionId;
  done(w5.roundId, true, '');
  await sleep(150);
  ev(q5Sid, { kind: 'status', state: 'running' });
  ev(q5Sid, { kind: 'text', text: '【需要开事项】深查混合轮巡检。' });
  ev(q5Sid, { kind: 'status', state: 'idle' });
  const t4Run = await waitFor(runOf, 'T4 执行会话');
  const T4 = await until(() => lastTasks().find((t) => t.sessionIds?.includes(t4Run.sessionId)));
  // 开一个占位轮，期间 T4 完成并且用户发一条无关消息，让两者同轮到达
  csend({ t: 'sup_send', text: '先说一句' });
  const hold = await waitFor(secUser, '占位轮');
  finishTask(t4Run.sessionId, { status: 'done', text: '混合轮巡检正常', goalDone: true });
  await sleep(300);
  csend({ t: 'sup_send', text: '明天几点开会？' });
  await sleep(200);
  await call(hold.roundId, 'post_message', { title: '收到', handled: [] });
  done(hold.roundId, true, '');
  const mixed = await waitFor(secUser, '混合轮（用户消息 + T4 回传）');
  check(mixed.prompt.includes('明天几点开会') && mixed.prompt.includes('混合轮巡检正常'), '②-c 混合轮同时带了用户消息与后台巡检回传');
  const countBeforeMix = supMsgs().length;
  const pmMix = await call(mixed.roundId, 'post_message', { title: '明天上午 10 点开会', handled: [] });
  check(pmMix.ok, '②-c 混合轮回复无关问题不被 results 拦住', pmMix.error);
  done(mixed.roundId, true, '');
  await sleep(400);
  const mixMsgs = supMsgs().slice(countBeforeMix);
  check(mixMsgs.length === 1 && mixMsgs[0].title === '明天上午 10 点开会' && !(mixMsgs[0].taskCards ?? []).includes(T4.id) && mixMsgs[0].result !== T4.id,
    '②-c 混合轮回复不被硬挂无关后台巡检卡片，也无兜底卡片', JSON.stringify(mixMsgs));
  check(!!taskNow(T4.id)?.resultBack?.told && !taskNow(T4.id)?.resultBack?.fellBack, '②-c T4 已静默标 told');

  // ============================================================================
  // 分支 ③-a：用户主动交代的 quick_query → Awen 空回不动手 → 照常兜底送达
  // ============================================================================
  csend({ t: 'sup_send', text: '帮我查下线上版本号' });
  const uqRound = await waitFor(secUser, '用户主动查版本号');
  await call(uqRound.roundId, 'quick_query', { question: '线上当前版本号是多少', project: 'proj', independent: true });
  const uqSid = (await waitFor(runOf, '用户主动 quick_query')).sessionId;
  await call(uqRound.roundId, 'post_message', { title: '我查一下版本号', handled: [] });
  done(uqRound.roundId, true, '');
  await sleep(150);
  check(sessionNow(uqSid)?.quick?.starter?.by === 'user' && sessionNow(uqSid)?.quick?.starter?.via === 'chat',
    '③-a 用户主动 quick_query 记为 {by:user,via:chat}', JSON.stringify(sessionNow(uqSid)?.quick?.starter));
  ev(uqSid, { kind: 'status', state: 'running' });
  ev(uqSid, { kind: 'text', text: '线上当前版本是 v2.3.4。' });
  ev(uqSid, { kind: 'status', state: 'idle' });
  const uqBack = await waitFor(secUser, '用户 quick_query 查完交回');
  done(uqBack.roundId, true, ''); // Awen 空回且无动作
  await sleep(400);
  check(supMsgs().some((e) => e.quick?.id === uqSid && e.quick.state === 'done' && /v2\.3\.4/.test(e.detail ?? '')),
    '③-a 用户主动查询没接上：照常兜底发给用户');

  // ============================================================================
  // 分支 ③-b：用户主动交代的 back_to_awen 事项收尾关闭 → Awen 漏发消息 → 照常兜底送达
  // ============================================================================
  csend({ t: 'sup_send', text: '帮我核对配置并告诉我结果' });
  const utRound = await waitFor(secUser, '用户开 back_to_awen 事项');
  const utRes = await call(utRound.roundId, 'create_task', { title: '核对配置', project: 'proj', text: '核对配置项', back_to_awen: true, independent: true });
  const utRun = await waitFor(runOf, '用户事项执行');
  const UT = await until(() => taskNow(utRes.data?.taskId));
  await call(utRound.roundId, 'post_message', { title: '已开事项核对配置', tasks: [UT.id], handled: [] });
  done(utRound.roundId, true, '');
  check(UT?.starter?.by === 'user' && UT?.starter?.via === 'chat', '③-b 用户主动 back_to_awen 事项记为 {by:user,via:chat}');
  finishTask(utRun.sessionId, { status: 'done', text: '配置核对完成 CFG-OK-99', goalDone: true });
  const utBack = await waitFor(secUser, '用户事项收尾交回 Awen');
  // 模拟 Awen 做了个无关动作但忘了 post_message → 必须仍兜底交差
  await call(utBack.roundId, 'set_wake', { daily: '09:00', note: '无关动作' });
  done(utBack.roundId, true, '');
  await sleep(500);
  check(supMsgs().some((e) => e.result === UT.id && /CFG-OK-99/.test((e.detail ?? '') + (e.text ?? ''))),
    '③-b 用户主动事项终态漏发：照常兜底交差不丢消息');

  // ============================================================================
  // 分支 ③-c：后台静默查询真正连续出错（r.ok=false × 2）→ 照常兜底送达，不悄悄吞错
  // ============================================================================
  const w6 = await triggerBgWake();
  await call(w6.roundId, 'quick_query', { question: '后台异常巡检', project: 'proj', independent: true });
  const qErrSid = (await waitFor(runOf, '后台异常查询')).sessionId;
  done(w6.roundId, true, '');
  await sleep(150);
  check(sessionNow(qErrSid)?.quick?.starter?.by === 'awen' && sessionNow(qErrSid)?.quick?.starter?.via === 'back', '③-c 后台查询带后台 starter');
  ev(qErrSid, { kind: 'status', state: 'running' });
  ev(qErrSid, { kind: 'text', text: '检测到告警：ERR-500-SPIKE。' });
  ev(qErrSid, { kind: 'status', state: 'idle' });
  const er1 = await waitFor(secUser, '后台查询第一次出错');
  done(er1.roundId, false, '', 'model timeout 1');
  const er2 = await waitFor(secUser, '后台查询重试第二次仍出错');
  done(er2.roundId, false, '', 'model timeout 2');
  await sleep(400);
  check(supMsgs().some((e) => e.quick?.id === qErrSid && e.quick.state === 'done' && /ERR-500-SPIKE/.test(e.detail ?? '')),
    '③-c 后台查询连续出错：照常兜底送达不丢消息');
} catch (err) {
  bad++;
  console.log('✘ 异常', err.message);
} finally {
  ws.close();
  client.close();
  await new Promise((resolve) => {
    relay.once('exit', resolve);
    relay.kill();
    setTimeout(resolve, 1500);
  });
  fs.rmSync(data, { recursive: true, force: true, maxRetries: 8, retryDelay: 200 });
  console.log(`\n${ok} 通过，${bad} 失败`);
  process.exit(bad ? 1 : 0);
}
