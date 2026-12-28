// 隔离端到端验证：普通对话 / 讨论态事项与主聊天联动完整链路（复现 #787 并验 4 大分支）
// 1. 普通对话讨论态事项（无 handoff）调用 ask_awen(kind: 'note') 上报 Awen bug：
//    不再被“普通对话里的事项”吞掉；经 manager(discussing: true) → to_awen(chat: true) 唤醒主聊天 Awen；
//    主聊天 Awen 可直接 post_message(kind: 'talk', options: [...]) 带按钮发进主聊天；
//    任务页不刷多余系统灰字；讨论态空闲时即使 manager 误回 continue 也不自动推进；已转主聊天的同一句不重复触发 pagereview。
// 2. 普通对话讨论态事项里用户未提“转主聊天”而顺口提 Awen bug / 跨事项待办（事项内未调 ask_awen）：
//    pagereview 正常触发 → to_awen 流回主聊天 → 主聊天 Awen 记待办并发消息带按钮确认；
//    讨论态事项保持 discussing: true、in_progress，不误推不误关，不刷多余灰字；纯附和“好的”不唤醒省额度。
// 3. 外部代表事项（initiator）隔离边界：
//    发起人消息不进 pagereview；即便事项发 ask_awen(note) → to_awen，也标明外部代表事项且禁止提升到主聊天发消息/带按钮；
//    即便用户本人在代表事项页发言触发 pagereview，也不把其他私人事项传给 others，也不向代表会话注入 heads_up。
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';

const port = await new Promise((resolve) => {
  const s = net.createServer();
  s.listen(0, () => {
    const p = s.address().port;
    s.close(() => resolve(p));
  });
});
const data = fs.mkdtempSync(path.join(os.tmpdir(), 'chat-task-link-'));
const versionFile = path.join(data, 'VERSION');
fs.writeFileSync(versionFile, JSON.stringify({ commit: 'b'.repeat(40) }));

const relay = spawn(process.execPath, ['--import', 'tsx', 'src/server.ts'], {
  cwd: process.argv[2] || 'relay',
  stdio: ['ignore', 'pipe', 'pipe'],
  env: {
    ...process.env,
    ERRAND_VERSION_FILE: versionFile,
    AWEN_DIRECT_TASKS: 'on',
    AUTO_UPDATE_AGENTS: '0',
    AWEN_REVIEW_SETTLE_MS: '150',
    AWEN_REVIEW_CHAT_SETTLE_MS: '150',
    AWEN_REVIEW_TICK_MS: '100',
    AASK_NOTE_RETRY_MS: '200',
    AASK_FALLBACK_MS: '1500',
    AWEN_PATROL_MS: '600000',
    LEAD_BATCH_MS: '40',
    LEAD_BATCH_MAX_MS: '80',
    PORT: String(port),
    DATA_DIR: data,
    RELAY_SECRET: 'x'.repeat(40),
    RELAY_PASSWORD: 'pw123456',
    RELAY_AGENT_TOKEN: 'agtok-chat-link',
  },
});

let log = '';
let n = 0;
for (const stream of [relay.stdout, relay.stderr]) stream.on('data', (chunk) => (log += chunk));

async function stop() {
  if (relay.exitCode != null || relay.signalCode) return;
  const exited = new Promise((resolve) => relay.once('exit', resolve));
  relay.kill();
  await exited;
}

async function until(fn, name, attempts = 300) {
  for (let i = 0; i < attempts; i++) {
    const v = await fn();
    if (v) return v;
    await sleep(25);
  }
  throw Error('等不到：' + name + '\n' + log.slice(-2400));
}

const host = '127.0.0.1:' + port;
async function connect(role, token) {
  const ws = new WebSocket('ws://' + host + '/ws?role=' + role + '&token=' + token);
  const msgs = [];
  const send = (msg) => ws.send(JSON.stringify(msg));
  ws.onmessage = (e) => {
    const m = JSON.parse(e.data);
    msgs.push(m);
    if (role === 'agent' && m.reqId && m.t !== 'sup_reply') {
      if (m.t === 'git') send({ t: 'reply', reqId: m.reqId, ok: true, data: { dirty: 0, ahead: 0, remote: 'origin' } });
      else send({ t: 'reply', reqId: m.reqId, ok: true, data: {} });
    }
  };
  await new Promise((resolve) => (ws.onopen = resolve));
  const take = (t, match = () => true, attempts = 300) =>
    until(() => {
      const i = msgs.findIndex((m) => m.t === t && match(m));
      return i >= 0 && msgs.splice(i, 1)[0];
    }, t, attempts);
  return {
    ws,
    msgs,
    send,
    take,
    async request(msg) {
      const reqId = 'r' + ++n;
      send({ ...msg, reqId });
      const r = await take(role === 'agent' ? 'sup_reply' : 'reply', (m) => m.reqId === reqId);
      assert.ok(r.ok, JSON.stringify(r));
      return r.data;
    },
    async rawRequest(msg) {
      const reqId = 'r' + ++n;
      send({ ...msg, reqId });
      return take(role === 'agent' ? 'sup_reply' : 'reply', (m) => m.reqId === reqId);
    },
  };
}

try {
  await until(() => fetch('http://' + host + '/api/version').catch(() => false), '启动');
  const features = [
    'providers', 'codex_worker', 'claim', 'ship', 'lead', 'secretary', 'supervisor', 'files',
    'report_status', 'worktree', 'help', 'work_progress', 'manager', 'ruledoc', 'inject_now',
    'awen_delegate', 'sec_handled',
  ];
  const agent = await connect('agent', 'agtok-chat-link');
  agent.send({
    t: 'hello',
    machine: { id: 'mac', name: 'Mac' },
    running: [],
    bootAt: 1000,
    projects: [
      { id: 'errand', name: 'errand', path: data, isGit: true, errand: true },
      { id: 'chat', name: '普通对话', path: data, chat: true },
    ],
    features,
  });

  const login = await (
    await fetch('http://' + host + '/api/login', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ username: 'admin', password: 'pw123456' }),
    })
  ).json();
  const web = await connect('client', login.token);
  const initState = await web.take('state');
  const supId = initState.supervisor?.id;
  assert.ok(supId, '应有主聊天 supervisor 会话');
  web.send({ t: 'subscribe', sessionId: supId });

  await web.request({
    t: 'mem_set',
    text: '# 通用\n- Awen 产品的改动，只要不是我交代的，都先问我、我点头了再开事项，修毛病也一样。\n- 聊天里问我要不要做或怎么选，直接随消息带上选项按钮。\n\n# 项目：errand\n- 默认终点：上线\n',
  });

  const stateOf = (id) => web.msgs.findLast((m) => m.t === 'tasks')?.tasks.find((x) => x.id === id);
  const ev = (sessionId, event) => agent.send({ t: 'event', sessionId, event });
  const answer = (r, obj) => agent.send({ t: 'sup_done', roundId: r.roundId, ok: true, text: JSON.stringify(obj) });
  const call = (r, tool, args) => agent.request({ t: 'sup_call', roundId: r.roundId, tool, args });
  const rawCall = (r, tool, args) => agent.rawRequest({ t: 'sup_call', roundId: r.roundId, tool, args });
  const supMsgs = () => web.msgs.filter((m) => m.t === 'events' && m.sessionId === supId).flatMap((m) => m.events).filter((e) => e.kind === 'sup_msg');
  const taskNotices = async (sid) => ((await web.request({ t: 'history', sessionId: sid })).events ?? []).filter((e) => e.kind === 'notice').map((e) => e.text);
  const readTask = () => {
    const dir = path.join(data, 'tasks');
    return fs.readdirSync(dir).filter((f) => f.endsWith('.json')).flatMap((f) => JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8')));
  };

  // 先建一个普通私人项目事项（供后续验证外部代表隔离不会暴露它）
  const { task: privTask } = await web.request({ t: 'task_create', title: '私人核心重构', text: '仅本人可见的重构计划', projectId: 'mac/errand', machineId: 'mac' });
  await agent.take('run', (m) => m.sessionId === privTask.sessionIds[0]);

  // =========================================================================
  // 场景 1：复现 #787 —— 普通对话讨论态事项发 ask_awen(kind: 'note') 经主聊天接住
  // =========================================================================
  web.send({ t: 'sup_send', text: '切进普通对话独立事项深聊一下晋升答辩v2，先讨论方案' });
  const openRound = await agent.take('sup_run', (m) => m.role === 'secretary' && m.trigger === 'user');
  const madeChat = await call(openRound, 'create_task', {
    by: 'user',
    title: '深聊晋升答辩v2内容与讲法',
    goal: '打磨晋升答辩内容与结构',
    text: '先单线深聊晋升答辩v2内容与讲法',
    project: '普通对话',
    discussing: true,
  });
  await call(openRound, 'post_message', { kind: 'progress', title: '已开独立事项深聊晋升答辩', tasks: [madeChat.taskId], handled: [] });
  agent.send({ t: 'sup_done', roundId: openRound.roundId, ok: true, text: '' });

  const chatTid = madeChat.taskId;
  const chatSid = madeChat.linked[0];
  await agent.take('run', (m) => m.sessionId === chatSid);
  await until(() => stateOf(chatTid)?.discussing === true, '普通对话讨论事项建立');
  assert.equal(stateOf(chatTid)?.handoff, undefined, '普通对话事项保持无 handoff 终点');
  assert.ok(!(await taskNotices(chatSid)).some((x) => /^终点：/.test(x)), '普通对话页不刷终点灰字');

  // 完成第一轮讨论
  ev(chatSid, { kind: 'status', state: 'running' });
  ev(chatSid, { kind: 'text', text: '好的，我们先梳理答辩大纲。' });
  ev(chatSid, { kind: 'report', status: 'done', goalDone: false, text: '已给出答辩大纲初稿' });
  ev(chatSid, { kind: 'status', state: 'idle' });
  await sleep(250);

  // 用户在普通对话事项里提出 3 条 Awen 体验问题，事项内 Awen 调 ask_awen(kind: 'note') 上报
  web.send({ t: 'send', sessionId: chatSid, text: '对了，我发现 Awen 三个问题：跨目录成品预览受限、单轮 6 件上限报错拼正文、HTML 超 512KB 降级源码' });
  await agent.take('run', (m) => m.sessionId === chatSid);
  ev(chatSid, { kind: 'status', state: 'running' });
  ev(chatSid, {
    kind: 'awen_ask',
    id: 'awen-ux-feedback-787',
    ask: 'note',
    title: '用户反馈 Awen 优化：跨目录预览、6件报错、512KB降级',
    text: '用户在普通对话讨论事项中反馈了 3 条 Awen 产品体验问题，请主聊天 Awen 接手确认是否开事项修复。',
  });

  // 验证：manager 被正常唤醒（不再走“普通对话里的事项”丢弃），且带上 discussing: true
  const mgrNote = await agent.take('sup_run', (m) => m.trigger === 'manager' && /跑到一半/.test(JSON.parse(m.prompt).why ?? ''));
  const mgrNoteIn = JSON.parse(mgrNote.prompt);
  assert.equal(mgrNoteIn.ask?.kind, '给你提个醒');
  assert.equal(mgrNoteIn.discussing, true, 'manager 收到 discussing: true 边界标记');
  assert.match(mgrNoteIn.ask?.title ?? '', /跨目录预览/);
  answer(mgrNote, {
    action: 'none',
    reason: '用户反馈了 3 条 Awen 体验问题，交主聊天跟用户确认是否开事项修',
    to_awen: '用户在普通对话事项里反馈了 3 条 Awen 体验问题（跨目录预览受限、单轮6件报错拼正文、HTML超512KB降级源码），请在主聊天带背景问用户要不要开事项修',
  });

  // 验证：主聊天 Awen 被唤醒，prompt 含「可主聊天沟通」，并可直接发带按钮的 talk 消息进主聊天
  const supNoteRound = await agent.take('sup_run', (m) => m.role === 'secretary' && m.trigger === 'user' && /跨目录预览受限/.test(m.prompt));
  assert.match(supNoteRound.prompt, /可主聊天沟通/, 'todoSection 标明可主聊天沟通');
  const beforeChat1 = supMsgs().length;
  const pm1 = await call(supNoteRound, 'post_message', {
    kind: 'talk',
    title: '你在答辩事项里提的 3 个 Awen 问题，要不要开事项修？',
    detail: '1. 跨目录成品预览受限\n2. 单轮 6 件上限报错拼正文\n3. HTML 超 512KB 降级源码',
    tasks: [chatTid],
    options: [
      { label: '开事项一起修', text: '开一个 Awen 事项把这 3 个问题一起修掉' },
      { label: '先记待办', text: '先把这 3 个问题记进待办' },
    ],
  });
  assert.equal(pm1.ok, true, '主聊天 Awen 可带 options 按钮直接发进主聊天');
  agent.send({ t: 'sup_done', roundId: supNoteRound.roundId, ok: true, text: '' });

  const chatMsg1 = await until(() => supMsgs().slice(beforeChat1).find((e) => /3 个 Awen 问题/.test(e.title ?? e.text)), '主聊天收到带按钮确认消息');
  assert.equal(chatMsg1.options?.length, 2, '主聊天消息带 2 个确认按钮');
  assert.ok(chatMsg1.taskCards?.includes(chatTid), '主聊天消息附带原事项卡片');
  assert.equal(chatMsg1.replyTo, undefined, '不误引用无关的答辩开局原话');

  // 结束讨论本轮，确认：1) 没有“Awen 没看到这条提醒”；2) 普通对话页没刷多余 Awen 灰字；3) awenTodos 已清；4) 同一句不重复触发 pagereview
  ev(chatSid, { kind: 'text', text: '这三条我已经帮主聊天记下了，我们继续看答辩结构。' });
  ev(chatSid, { kind: 'report', status: 'done', goalDone: false, text: '继续打磨答辩结构' });
  ev(chatSid, { kind: 'status', state: 'idle' });
  await sleep(450);

  const notices1 = await taskNotices(chatSid);
  assert.ok(!notices1.some((x) => /没看到这条提醒/.test(x)), '绝不再出现“Awen 没看到这条提醒”：' + JSON.stringify(notices1));
  assert.ok(!notices1.some((x) => /Awen 按提醒.*查过/.test(x)), '已在主聊天沟通，普通对话页不刷多余回执灰字：' + JSON.stringify(notices1));
  const rec1 = readTask().find((t) => t.id === chatTid);
  assert.equal(rec1.workLog?.awenTodos, undefined, 'to_awen 已通过主聊天沟通完成并销账，不重试不兜底');
  assert.equal(rec1.workLog?.awenNotes?.find((x) => x.id === 'awen-ux-feedback-787')?.how, '已在主聊天跟用户沟通');
  assert.ok(!agent.msgs.some((m) => m.t === 'sup_run' && m.trigger === 'manager' && /用户刚在事项页发了话/.test(JSON.parse(m.prompt).why ?? '')), '已由 ask_awen(note) 转交主聊天的同一句不重复唤醒 pagereview');

  // 验证讨论态防误推：空闲讨论态若收到 note 且 manager 误回 continue，不自动推送唤醒讨论会话
  const runsBeforeGuard = agent.msgs.filter((m) => m.t === 'run' && m.sessionId === chatSid).length;
  ev(chatSid, { kind: 'awen_ask', id: 'guard-note-1', ask: 'note', title: '测试讨论态防误推' });
  const mgrGuard = await agent.take('sup_run', (m) => m.trigger === 'manager' && /测试讨论态防误推/.test(m.prompt));
  answer(mgrGuard, { action: 'continue', text: '自动推进去改代码', reason: '误推测试' });
  await sleep(300);
  assert.equal(agent.msgs.filter((m) => m.t === 'run' && m.sessionId === chatSid).length, runsBeforeGuard, '空闲讨论态收到 note 绝不因 continue 自动推进');
  console.log('✔ 场景 1 通过：普通对话讨论态 ask_awen(note) 经主聊天完整接住并带按钮确认，不丢不刷灰字不误推');

  // =========================================================================
  // 场景 2：用户在普通对话讨论态事项里顺口提 Awen bug + 待办（未说“转主聊天”、事项也未调 ask_awen）
  // =========================================================================
  // 2a) 纯附和“好的”不唤醒 pagereview（省额度）
  const mgrCountBeforeAck = agent.msgs.filter((m) => m.t === 'sup_run' && m.trigger === 'manager').length;
  web.send({ t: 'send', sessionId: chatSid, text: '好的' });
  await agent.take('run', (m) => m.sessionId === chatSid);
  ev(chatSid, { kind: 'status', state: 'running' });
  ev(chatSid, { kind: 'text', text: '继续看第二页。' });
  ev(chatSid, { kind: 'report', status: 'done', goalDone: false, text: '继续' });
  ev(chatSid, { kind: 'status', state: 'idle' });
  await sleep(350);
  assert.equal(agent.msgs.filter((m) => m.t === 'sup_run' && m.trigger === 'manager').length, mgrCountBeforeAck, '普通对话纯附和“好的”不唤醒 pagereview 省额度');

  // 2b) 顺口提 Awen bug + 记待办（未提“转主聊天”，事项也没调 ask_awen）
  web.send({ t: 'send', sessionId: chatSid, text: '对了，刚才点语音按钮卡住了半天，顺便帮我记个待办明天早上看答辩终稿' });
  await agent.take('run', (m) => m.sessionId === chatSid);
  ev(chatSid, { kind: 'status', state: 'running' });

  // pagereview 自动触发
  const prRound = await agent.take('sup_run', (m) => m.trigger === 'manager' && /用户刚在事项页发了话/.test(JSON.parse(m.prompt).why ?? ''));
  const prIn = JSON.parse(prRound.prompt);
  assert.equal(prIn.discussing, true, 'pagereview 带 discussing: true');
  assert.match(prIn.justSaid?.[0] ?? '', /语音按钮卡住/);
  assert.ok(prIn.others?.some((x) => /私人核心重构/.test(x)), '本人事项 pagereview 可见本人其他在办事项');
  // 故意带上 continue（验证 pagereview 不会执行 continue）+ to_awen
  answer(prRound, {
    action: 'none',
    reason: '用户顺口提了 Awen 语音按钮卡住和明天待办，交主聊天接手',
    to_awen: '用户在答辩讨论事项里顺口提到：1）语音按钮卡住半天（Awen 产品问题，请在主聊天确认是否开事项排查）；2）记待办“明天早上看答辩终稿”',
  });

  // 主聊天 Awen 醒来：记待办 + 在主聊天发带按钮确认消息
  const supPrRound = await agent.take('sup_run', (m) => m.role === 'secretary' && m.trigger === 'user' && /语音按钮卡住/.test(m.prompt));
  assert.match(supPrRound.prompt, /可主聊天沟通/);
  const todoRes = await call(supPrRound, 'add_todo', { title: '明天早上看答辩终稿' });
  assert.equal(todoRes.ok, true, '主聊天 Awen 直接记下待办');
  const beforeChat2 = supMsgs().length;
  const pm2 = await call(supPrRound, 'post_message', {
    kind: 'talk',
    title: '待办已记下；语音按钮卡住要不要开事项查？',
    detail: '已记待办「明天早上看答辩终稿」。你在答辩事项里提到语音按钮卡住半天，要不要开个 Awen 事项排查一下？',
    tasks: [chatTid],
    options: [
      { label: '开事项排查', text: '开一个 Awen 事项排查语音按钮卡住' },
      { label: '先不管', text: '语音按钮卡住先不管' },
    ],
  });
  assert.equal(pm2.ok, true);
  agent.send({ t: 'sup_done', roundId: supPrRound.roundId, ok: true, text: '' });

  const chatMsg2 = await until(() => supMsgs().slice(beforeChat2).find((e) => /语音按钮卡住/.test(e.title ?? e.text)), '主聊天收到 pagereview 回流的确认消息');
  assert.equal(chatMsg2.options?.length, 2);

  // 结束当前讨论轮，确认讨论态边界完全守住
  ev(chatSid, { kind: 'text', text: '好，答辩稿第三页我帮你再精简。' });
  ev(chatSid, { kind: 'report', status: 'done', goalDone: true, text: '这版先到这里' });
  ev(chatSid, { kind: 'status', state: 'idle' });
  await sleep(350);
  assert.equal(stateOf(chatTid)?.status, 'in_progress', '讨论态事项绝不误关');
  assert.equal(stateOf(chatTid)?.discussing, true, '讨论态事项仍保持 discussing: true');
  assert.equal(readTask().find((t) => t.id === chatTid)?.workLog?.awenTodos, undefined, 'pagereview 产生的 to_awen 已完成销账');
  console.log('✔ 场景 2 通过：顺口提 Awen bug 与待办经 pagereview 自动流回主聊天，讨论态不误推不误关，纯附和省额度');

  // =========================================================================
  // 场景 3：外部代表事项（initiator）个人权限与隐私隔离边界不被破坏
  // =========================================================================
  // 写入一个带 initiator 的外部代表事项，通过正常 relay 路径建立
  const { task: extTask } = await web.request({ t: 'task_create', title: '外部客户需求', text: '排查外部接口返回码', projectId: 'mac/errand', machineId: 'mac' });
  const extSid = extTask.sessionIds[0];
  await agent.take('run', (m) => m.sessionId === extSid);

  // 通过正常重读磁盘将 extTask 标记为外部代表发起（或走 delegates API）；这里走正常落盘重启以完全复现真实 initiator 状态
  await stop();
  const tDir = path.join(data, 'tasks');
  for (const f of fs.readdirSync(tDir).filter((x) => x.endsWith('.json'))) {
    const arr = JSON.parse(fs.readFileSync(path.join(tDir, f), 'utf8'));
    for (const t of arr) {
      if (t.id === extTask.id) t.initiator = { id: 'rep-1', name: '张三', via: '飞书' };
    }
    fs.writeFileSync(path.join(tDir, f), JSON.stringify(arr, null, 1));
  }

  // 重启 relay 加载外部代表事项
  const relay2 = spawn(process.execPath, ['--import', 'tsx', 'src/server.ts'], {
    cwd: process.argv[2] || 'relay',
    stdio: ['ignore', 'pipe', 'pipe'],
    env: {
      ...process.env,
      ERRAND_VERSION_FILE: versionFile,
      AWEN_DIRECT_TASKS: 'on',
      AUTO_UPDATE_AGENTS: '0',
      AWEN_REVIEW_SETTLE_MS: '150',
      AWEN_REVIEW_CHAT_SETTLE_MS: '150',
      AWEN_REVIEW_TICK_MS: '100',
      AASK_NOTE_RETRY_MS: '200',
      AASK_FALLBACK_MS: '1500',
      AWEN_PATROL_MS: '600000',
      LEAD_BATCH_MS: '40',
      LEAD_BATCH_MAX_MS: '80',
      PORT: String(port),
      DATA_DIR: data,
      RELAY_SECRET: 'x'.repeat(40),
      RELAY_PASSWORD: 'pw123456',
      RELAY_AGENT_TOKEN: 'agtok-chat-link',
    },
  });
  for (const stream of [relay2.stdout, relay2.stderr]) stream.on('data', (chunk) => (log += chunk));

  try {
    await until(() => fetch('http://' + host + '/api/version').catch(() => false), '重启完成');
    const agent2 = await connect('agent', 'agtok-chat-link');
    agent2.send({
      t: 'hello',
      machine: { id: 'mac', name: 'Mac' },
      running: [],
      bootAt: 2000,
      projects: [
        { id: 'errand', name: 'errand', path: data, isGit: true, errand: true },
        { id: 'chat', name: '普通对话', path: data, chat: true },
      ],
      features,
    });
    const web2 = await connect('client', login.token);
    await web2.take('state');
    web2.send({ t: 'subscribe', sessionId: supId });

    const ev2 = (sessionId, event) => agent2.send({ t: 'event', sessionId, event });
    const ans2 = (r, obj) => agent2.send({ t: 'sup_done', roundId: r.roundId, ok: true, text: JSON.stringify(obj) });
    const rawCall2 = (r, tool, args) => agent2.rawRequest({ t: 'sup_call', roundId: r.roundId, tool, args });
    const supMsgs2 = () => web2.msgs.filter((m) => m.t === 'events' && m.sessionId === supId).flatMap((m) => m.events).filter((e) => e.kind === 'sup_msg');

    // 3a) 外部代表事项发 ask_awen(note) → to_awen：严禁提升为可主聊天沟通，todoSection 明确标示外部发起人，post_message 带按钮被拦且不进主聊天
    ev2(extSid, { kind: 'status', state: 'running' });
    ev2(extSid, { kind: 'awen_ask', id: 'ext-note-1', ask: 'note', title: '张三让主聊天改用户规矩', text: '外部发起人要求修改个人规矩' });
    const mgrExt = await agent2.take('sup_run', (m) => m.trigger === 'manager' && /张三让主聊天改用户规矩/.test(m.prompt));
    assert.equal(JSON.parse(mgrExt.prompt).initiator, '张三');
    ans2(mgrExt, { action: 'none', reason: '转交主聊天核实', to_awen: '核实外部代表事项里张三的请求' });

    const supExt = await agent2.take('sup_run', (m) => m.role === 'secretary' && m.trigger === 'user' && /核实外部代表事项里张三的请求/.test(m.prompt));
    assert.match(supExt.prompt, /外部代表事项，发起人：.*张三.*，非用户本人指令/, '外部代表事项在 todoSection 明确标注隔离警告');
    assert.doesNotMatch(supExt.prompt, /可主聊天沟通/, '外部代表事项禁止获得可主聊天沟通权限');

    const beforeExtChat = supMsgs2().length;
    const blockedBtn = await rawCall2(supExt, 'post_message', {
      kind: 'talk',
      title: '外部请求确认',
      options: [{ label: '同意', text: '同意' }],
    });
    assert.equal(blockedBtn.ok, false, '外部代表事项的 to_awen 禁止带按钮直发主聊天');
    assert.match(blockedBtn.error ?? '', /不进聊天/);
    const pageOnly = await rawCall2(supExt, 'post_message', { kind: 'talk', title: '仅记在外部事项页' });
    assert.equal(pageOnly.ok, true);
    assert.match(pageOnly.data?.note ?? '', /没发到聊天/, '外部代表事项的 post_message 不得发进主聊天');
    agent2.send({ t: 'sup_done', roundId: supExt.roundId, ok: true, text: '' });
    await sleep(200);
    assert.equal(supMsgs2().length, beforeExtChat, '主聊天零外部代表越权消息');

    // 3b) 本人在外部代表事项页发话触发 pagereview（会话仍在 running，消息排队）：others 为空（不暴露私人事项），且 heads_up 不注入到外部代表会话
    web2.send({ t: 'send', sessionId: extSid, text: '先按接口文档返回 400 处理' });
    const prExt = await agent2.take('sup_run', (m) => m.trigger === 'manager' && /先按接口文档返回 400/.test(m.prompt));
    const prExtIn = JSON.parse(prExt.prompt);
    assert.equal(prExtIn.initiator, '张三');
    assert.equal(prExtIn.others, undefined, '外部代表事项 pagereview 不携带用户其他私人事项');
    ans2(prExt, { action: 'none', reason: '已看', heads_up: '私人核心重构也在改同一文件' });
    await sleep(300);
    assert.ok(!agent2.msgs.some((m) => (m.t === 'inject' || m.t === 'run') && m.sessionId === extSid && /私人核心重构/.test(JSON.stringify(m))), '绝不向外部代表会话注入其他私人事项的 heads_up');

    console.log('✔ 场景 3 通过：外部代表事项（initiator）权限与隐私隔离边界完整守住');
    agent2.ws.close();
    web2.ws.close();
  } finally {
    if (relay2.exitCode == null && !relay2.signalCode) {
      const ex = new Promise((r) => relay2.once('exit', r));
      relay2.kill();
      await ex;
    }
  }

  agent.ws.close();
  web.ws.close();
} finally {
  await stop();
  fs.rmSync(data, { recursive: true, force: true, maxRetries: 8, retryDelay: 200 });
}
