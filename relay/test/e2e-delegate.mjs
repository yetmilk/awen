// node relay/test/e2e-delegate.mjs relay — 我的代表（relay/src/delegates.ts）走真 relay + 飞书官方 SDK：别人在飞书找它 → 用户同意 → 开事项 → 来回聊 → 交付。
// relay 是真进程、临时数据目录；飞书是本地的假服务端（fake-feishu.mjs，协议按官方 SDK）；电脑、网页和模型的回答由测试发。
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { fakeFeishu } from './fake-feishu.mjs';

const feishu = await fakeFeishu({ names: { ou_lin: '小林', ou_zhou: '小周', ou_wu: '小吴' } });

const port = await new Promise(resolve => {
  const s = net.createServer();
  s.listen(0, () => { const p = s.address().port; s.close(() => resolve(p)); });
});
const data = fs.mkdtempSync(path.join(os.tmpdir(), 'awen-delegate-'));
const versionFile = path.join(data, 'VERSION');
fs.writeFileSync(versionFile, JSON.stringify({ commit: 'b'.repeat(40) }));
const start = () => spawn(process.execPath, ['--import', 'tsx', 'src/server.ts'], {
  cwd: process.argv[2] || 'relay', stdio: ['ignore', 'pipe', 'pipe'],
  env: { ...process.env, ERRAND_VERSION_FILE: versionFile, AWEN_DIRECT_TASKS: 'on', AUTO_UPDATE_AGENTS: '0', WAIT_WAKE_TICK_MS: '100', DELEGATE_TICK_MS: '300', WAIT_WAKE_MS: '400', AWEN_PATROL_STOPPED_MS: '300', AWEN_MINUTE_MS: '60', AWEN_PATROL_FRESH_MS: '300', AWEN_RETRY_MS: '100', AWEN_REWAKE_MS: '1200', AWEN_FALLBACK_MS: '3500', AWEN_FOLLOW_TICK_MS: '200', UASK_TICK_MS: '200', AWEN_HABITS_MS: '0', AWEN_HABITS_CHECK_MS: '300', AWEN_HABITS_MIN: '2', AWEN_HABITS_RETRY_MS: '0', AASK_FALLBACK_MS: '4000', AASK_FALLBACK_MIN_MS: '500', AWEN_PATROL_MS: '400',
    FEISHU_DOMAIN: feishu.url, PORT: String(port), DATA_DIR: data, RELAY_SECRET: 'x'.repeat(40), RELAY_PASSWORD: 'pw123456', RELAY_AGENT_TOKEN: 'agtok-123456' },
});
let log = '', n = 0;
let relay;
const boot = () => { relay = start(); for (const stream of [relay.stdout, relay.stderr]) stream.on('data', chunk => log += chunk); };
boot();
// 模拟电脑上的 git：shipBlocked 有值时 info 报主目录用不了（旧版电脑端）
let shipped = false, live = false, ships = 0, shipBlocked = '', agentChanged = true;
const commit = 'a'.repeat(40);
async function until(fn, name, attempts = 300) {
  for (let i = 0; i < attempts; i++) {
    const v = await fn();
    if (v) return v;
    await sleep(20);
  }
  throw Error('等不到' + name + '\n' + log.slice(-2000));
}
const host = '127.0.0.1:' + port;
async function connect(role, token) {
  const ws = new WebSocket('ws://' + host + '/ws?role=' + role + '&token=' + token);
  const msgs = [];
  const send = msg => ws.send(JSON.stringify(msg));
  ws.onmessage = e => {
    const m = JSON.parse(e.data);
    msgs.push(m);
    if (role !== 'agent' || !m.reqId || m.t === 'sup_reply') return;
    if (m.t === 'git') {
      if (m.op === 'ship') { shipped = true; ships++; }
      send({ t: 'reply', reqId: m.reqId, ok: true, data: m.op === 'info'
        ? { dirty: shipped ? 0 : 1, ahead: 0, remote: 'origin', ...(shipBlocked ? { shipBlocked } : {}) } : { commit } });
    } else if (m.t === 'verify_commit') {
      send({ t: 'reply', reqId: m.reqId, ok: true, data: { commit, exists: true, onMain: shipped, upstream: 'origin/main', deployed: live,
        ...(m.running ? { agentChanged } : {}) } });
    } else send({ t: 'reply', reqId: m.reqId, ok: true, data: {} });
  };
  await new Promise(resolve => ws.onopen = resolve);
  const take = (t, match = () => true) => until(() => {
    const i = msgs.findIndex(m => m.t === t && match(m));
    return i >= 0 && msgs.splice(i, 1)[0];
  }, t);
  return { ws, msgs, send, take, async request(msg) {
    const reqId = 'r' + ++n;
    send({ ...msg, reqId });
    const r = await take(role === 'agent' ? 'sup_reply' : 'reply', m => m.reqId === reqId);
    assert.ok(r.ok, JSON.stringify(r));
    return r.data;
  } };
}


try {
  await until(() => fetch('http://' + host + '/api/version').catch(() => false), '启动', 1500);
  const features = ['providers', 'codex_worker', 'claim', 'ship', 'lead', 'secretary', 'supervisor', 'files', 'report_status', 'worktree', 'help',
    'work_progress', 'manager', 'ruledoc', 'awen_habits', 'awen_delegate', 'readonly_query', 'quick_back', 'inbox', 'manager_claim', 'ship_direct', 'self_update', 'restart', 'restart_now', 'update_restart', 'inject_now'];
  let agent = await connect('agent', 'agtok-123456');
  const hello = () => agent.send({ t: 'hello', machine: { id: 'mac', name: 'Mac' }, running: [], bootAt: 1000,
    projects: [{ id: 'p', name: 'proj', path: data, isGit: true }, { id: 'q', name: 'other', path: data, isGit: true }], features,
    version: { commit: 'd'.repeat(40), originMain: 'd'.repeat(40), fetchedAt: Date.now(), behind: 0, ahead: 0 } });
  const models = () => agent.send({ t: 'providers', providers: [
    { id: 'claude', label: 'Claude', ready: true, auth: 'subscription', models: [{ provider: 'claude', source: 'anthropic_oauth', at: Date.now(), models: [{ id: 'claude-opus-5-5', kind: 'text' }] }] },
    { id: 'google', label: 'Gemini', ready: true, auth: 'subscription', models: [{ provider: 'google', source: 'gemini_cli', at: Date.now(), models: [{ id: 'gemini-4-carbon-low', kind: 'text' }] }] }] });
  hello(); models();
  const login = await (await fetch('http://' + host + '/api/login', { method: 'POST',
    headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: 'admin', password: 'pw123456' }) })).json();
  let web = await connect('client', login.token);
  await web.take('state');
  const ev = (sessionId, event) => agent.send({ t: 'event', sessionId, event });
  const answer = (r, obj) => agent.send({ t: 'sup_done', roundId: r.roundId, ok: true, text: JSON.stringify(obj) });
  const call = (r, tool, args) => agent.request({ t: 'sup_call', roundId: r.roundId, tool, args });
  const manager = () => agent.take('sup_run', m => m.trigger === 'manager');
  const askRun = () => agent.take('sup_run', m => m.trigger === 'manager' && /跑到一半/.test(JSON.parse(m.prompt).why ?? ''));
  const uasks = () => web.msgs.findLast(m => m.t === 'uasks')?.asks ?? [];
  const toWorker = (sid, re) => agent.msgs.find(m => (m.t === 'run' || m.t === 'inject') && m.sessionId === sid && re.test(JSON.stringify(m)));
  const timeline = sid => web.msgs.filter(m => m.t === 'events').flatMap(m => m.events).filter(e => e.sessionId === sid || true);
  await web.request({ t: 'mem_set', text: '# 通用\n- 先说结论\n\n# 项目：proj\n- 默认终点：上线\n' });


  const reps = () => web.request({ t: 'delegate', op: 'list' });
  const judge = () => agent.take('sup_run', m => m.trigger === 'delegate');
  const said = (root, re) => until(() => feishu.sent.find(m => m.to === root && re.test(m.text ?? '')), `飞书话题 ${root} 里回 ${re}`).catch(e => { console.error(feishu.sent.slice(-5)); throw e; });
  const state = id => web.msgs.findLast(m => m.t === 'tasks')?.tasks.find(t => t.id === id);
  const session = sid => web.msgs.findLast(m => m.t === 'session' && m.session?.id === sid)?.session;
  const running = sid => ev(sid, { kind: 'status', state: 'running' });
  const finish = (sid, text, goalDone = true) => { ev(sid, { kind: 'text', text }); ev(sid, { kind: 'report', status: 'done', text, goalDone, tests: '单元测试 3 通过' }); ev(sid, { kind: 'status', state: 'idle' }); };
  const ask = (sid, text, options, recommend) => {
    ev(sid, { kind: 'report', status: 'needs_decision', text, options, brief: { context: '背景', why: '更稳', recommend, tradeoffs: options.map(() => '代价') } });
    ev(sid, { kind: 'status', state: 'idle' });
  };
  const decisionsFile = () => { const d = path.join(data, 'decisions'); return fs.existsSync(d) ? fs.readdirSync(d).map(f => fs.readFileSync(path.join(d, f), 'utf8')).join('') : ''; };

  // 1) 建代表：App Secret 不对报出来；只放开一个项目
  let r = await web.request({ t: 'delegate', op: 'create', patch: { appId: 'cli_0123456789abcdef', appSecret: 'wrong', projects: ['proj'], name: '飞书代表' } });
  const rep = r.id;
  await until(async () => (await reps()).reps[0].link.state === 'error', '密钥不对要报错');
  assert.match((await reps()).reps[0].link.error, /App ID 或 App Secret 不对/);
  assert.doesNotMatch(JSON.stringify(await reps()), /wrong/, '不把密钥发回网页');
  await web.request({ t: 'delegate', op: 'set', id: rep, patch: { appSecret: 'sec-test-1' } });
  await until(async () => (await reps()).reps[0].link.state === 'on', '连上飞书', 500);
  assert.equal(feishu.socks.size, 1);
  assert.equal(fs.statSync(path.join(data, 'delegates', fs.readdirSync(path.join(data, 'delegates'))[0])).mode & 0o777, 0o600);
  console.log('✔ 建代表：密钥不对说清楚，对了就用官方 SDK 连上；密钥不回传网页、文件只有自己能读');

  // 2) 第一次来的人：先问用户，不叫模型；点同意接着办他那句
  const m1 = feishu.say('ou_lin', '帮我给订单列表加个导出');
  await said(m1, /先去问一下本人/);
  assert.ok(!agent.msgs.some(m => m.t === 'sup_run' && m.trigger === 'delegate'), '没同意前不花额度');
  const card = await until(() => uasks().find(a => /小林想用你的/.test(a.title)), '待你处理');
  assert.deepEqual(card.options, ['同意', '不用']);
  await web.request({ t: 'uask', id: card.id, act: 'choice', choice: '同意' });
  const j1 = await judge();
  const in1 = JSON.parse(j1.prompt);
  assert.deepEqual([in1.from, in1.said, in1.projects, in1.canWork], ['小林', '帮我给订单列表加个导出', ['proj'], true]);
  assert.doesNotMatch(j1.prompt, /先说结论/, '用户的规矩不给这一轮');
  // 模型乱选没放开的项目：代码拦住
  answer(j1, { action: 'open', project: 'other', title: '订单导出', reply: '好的' });
  await said(m1, /这个项目我这边接不了/);
  assert.ok(!agent.msgs.some(m => m.t === 'run'), '没开事项');
  console.log('✔ 第一次来先问用户；没放开的项目，模型说开也开不了');

  // 3) 开事项（单聊里没点进话题，接着说也算同一个话题）
  feishu.say('ou_lin', '就在 proj 里做');
  const j2 = await judge();
  assert.equal(JSON.parse(j2.prompt).history.length > 0, true);
  answer(j2, { action: 'open', project: 'proj', title: '订单导出', goal: '订单列表能导出', reply: '收到，我来做。' });
  const run1 = await agent.take('run');
  const sid = run1.sessionId;
  assert.equal(run1.source, 'delegate');
  assert.match(run1.text, /就在 proj 里做[\s\S]*小林 通过用户的代表/);
  await said(m1, /收到，我来做/);
  const task = await until(() => web.msgs.findLast(m => m.t === 'tasks')?.tasks.find(t => t.title === '订单导出' && t.handoff), '事项');
  assert.equal(task.initiator.name, '小林');
  assert.equal(task.handoff.endpoint, 'local', '终点按代表的权限，不是项目默认的上线');
  running(sid);
  console.log('✔ 开了事项：标着谁发起的，终点按代表的权限');

  // 4) 执行 AI 问格式：Awen 判断归发起人答，发回飞书；用户那边不挂待处理；不会被自动叫醒
  ask(sid, '导出用 CSV 还是 Excel', ['CSV', 'Excel'], 'CSV');
  const g1 = await manager();
  assert.equal(JSON.parse(g1.prompt).initiator, '小林');
  assert.ok(JSON.parse(g1.prompt).history.some(l => l.who === '发起人'));
  answer(g1, { action: 'ask', to: 'initiator', question: '导出要 CSV 还是 Excel？', options: ['CSV', 'Excel'], recommended: 0 });
  await said(m1, /导出要 CSV 还是 Excel？\n1\. CSV\n2\. Excel/);
  await until(() => /等小林回答/.test(session(sid)?.waiting?.reason ?? ''), '状态写着在等谁');
  assert.ok(!session(sid).pending);
  await sleep(1300);
  assert.ok(!agent.msgs.some(m => (m.t === 'run' && m.sessionId === sid) || (m.t === 'sup_run' && m.trigger === 'manager')), '等发起人时不叫醒执行 AI、不巡查');
  assert.doesNotMatch(decisionsFile(), /CSV/, '问发起人的不算要用户决策');
  feishu.say('ou_lin', 'Excel，以后都默认导出 Excel，记住', { root: m1 });
  answer(await judge(), { action: 'tell', reply: '好，用 Excel。' });
  const run2 = await agent.take('run', m => m.sessionId === sid);
  assert.equal(run2.source, 'delegate');
  assert.match(run2.text, /（小林）Excel/);
  running(sid);
  // 执行 AI 真去调 remember_rule：记不进用户的规矩
  ev(sid, { kind: 'remember', text: '以后都默认导出 Excel', scope: 'project' });
  await sleep(200);
  assert.doesNotMatch(fs.readdirSync(data, { recursive: true }).filter(f => /memor|rule/i.test(f) && fs.statSync(path.join(data, f)).isFile()).map(f => fs.readFileSync(path.join(data, f), 'utf8')).join(''), /默认导出 Excel/);
  console.log('✔ 该发起人答的问发起人，他的回答直接进事项；他说“记住”进不了用户的规矩');

  // 5) 要用户定的（上线）：发起人说可以没用，先排着；用户定了再一起送
  ask(sid, '要部署上线吗', ['上线', '先不上'], '先不上');
  answer(await manager(), { action: 'ask', question: '要部署上线吗', options: ['上线', '先不上'], recommended: 1, reason: '上线要你定' });
  await until(() => session(sid)?.pending?.options?.includes('上线'), '等用户拍板');
  await said(m1, /有一步要本人定/);
  feishu.say('ou_lin', '可以，上线吧', { root: m1 });
  answer(await judge(), { action: 'tell', reply: '好的' });
  await said(m1, /有一步在等本人定/);
  await sleep(300);
  assert.ok(session(sid).pending, '卡片还在，等用户');
  assert.ok(!agent.msgs.some(m => (m.t === 'run' || m.t === 'inject') && m.sessionId === sid), '发起人的“上线吧”没送进去');
  web.send({ t: 'send', sessionId: sid, text: '先不上' });
  const run3 = await agent.take('run', m => m.sessionId === sid);
  assert.match(run3.text, /先不上/); assert.doesNotMatch(run3.text, /上线吧/);
  assert.ok(!run3.source || run3.source === 'user');
  running(sid);
  ev(sid, { kind: 'text', text: '好' }); ev(sid, { kind: 'status', state: 'idle' });
  const run4 = await agent.take('run', m => m.sessionId === sid);
  assert.equal(run4.source, 'delegate'); assert.match(run4.text, /上线吧/);
  running(sid);
  // 用户点“不用管了”：没人接着发也不能卡住，发起人排着的话自己送进去
  ask(sid, '要不要买正式证书', ['买', '不买'], '不买');
  answer(await manager(), { action: 'ask', question: '要不要买正式证书', options: ['买', '不买'], recommended: 1, reason: '花钱要你定' });
  await until(() => session(sid)?.pending?.options?.includes('买'), '等用户定花钱');
  feishu.say('ou_lin', '表头也加上', { root: m1 });
  answer(await judge(), { action: 'tell', reply: '好的' });
  await sleep(300);
  web.send({ t: 'dismiss_pending', sessionId: sid });
  const run5 = await agent.take('run', m => m.sessionId === sid);
  assert.equal(run5.source, 'delegate'); assert.match(run5.text, /表头也加上/);
  running(sid);
  console.log('✔ 要用户定的，发起人说“可以”替不了；用户定完他的话再送进去，单独标着是他说的');

  // 6) 做完：先给发起人看；他要改 → 接着改；他说可以 → 用户看一眼 → 关
  finish(sid, '导出做好了，按 Excel');
  answer(await manager(), { action: 'done', reason: '有测试结果' });
  await said(m1, /做好了：导出做好了，按 Excel[\s\S]*可以/);
  await until(() => /等小林看结果/.test(session(sid)?.waiting?.reason ?? ''), '在等他看');
  assert.ok(!session(sid).pending && state(task.id).status !== 'closed');
  feishu.say('ou_lin', '表头要中文', { root: m1 });
  const j6 = JSON.parse((await agent.take('sup_run', m => m.trigger === 'delegate' && (answer(m, { action: 'tell', reply: '好，改表头。' }), true))).prompt);
  assert.equal(j6.waitingForAccept, true);
  await agent.take('run', m => m.sessionId === sid && /表头要中文/.test(m.text));
  running(sid);
  finish(sid, '表头换成中文了');
  answer(await manager(), { action: 'done', reason: '有测试结果' });
  await said(m1, /做好了：表头换成中文了/);
  feishu.say('ou_lin', '可以了', { root: m1 });
  answer(await judge(), { action: 'accept', reply: '好' });
  await said(m1, /请本人也看一眼/);
  await until(() => /小林说可以了/.test(session(sid)?.pending?.text ?? ''), '用户看一眼');
  web.send({ t: 'send', sessionId: sid, text: '验收通过' });
  await until(() => state(task.id)?.status === 'closed', '关了');
  await said(m1, /交付完成/);
  console.log('✔ 做完先给发起人看，能来回改；他说可以、用户看过才关，飞书里告诉他交付完成');

  // 7) 事项结束后问一句：只读查，答案回到话题，不进用户聊天
  const m7 = feishu.say('ou_lin', '@ 导出限制多少行？', { group: true, at: true });
  answer(await judge(), { action: 'lookup', project: 'proj', text: '导出限制多少行', reply: '我查一下' });
  const q = await agent.take('run', m => m.readOnly);
  ev(q.sessionId, { kind: 'status', state: 'running' });
  ev(q.sessionId, { kind: 'text', text: '上限是 5000 行。' });
  ev(q.sessionId, { kind: 'report', status: 'done', text: '上限 5000' });
  ev(q.sessionId, { kind: 'status', state: 'idle' });
  await said(m7, /5000 行/);
  assert.ok(!agent.msgs.some(m => m.t === 'sup_run' && m.trigger === 'user'), '没拿它去叫聊天里的 Awen');
  // 群里没 @ 的、机器人不认识的不理
  const before = feishu.sent.length;
  feishu.say('ou_wu', '大家中午吃啥', { group: true });
  await sleep(300);
  assert.equal(feishu.sent.length, before);
  console.log('✔ 只读查询的答案回到话题；群里没 @ 它的不理');

  // 8) 点“不用”的不再打扰用户；改成所有人都能用，新来的直接接待；移出后事项停下
  const m8 = feishu.say('ou_wu', '帮我查账号');
  const c8 = await until(() => uasks().find(a => /小吴/.test(a.title)), '小吴的卡');
  await web.request({ t: 'uask', id: c8.id, act: 'choice', choice: '不用' });
  await said(m8, /没有开放给你用/);
  feishu.say('ou_wu', '在吗'); await sleep(300);
  assert.ok(!uasks().some(a => /小吴/.test(a.title)));
  await web.request({ t: 'delegate', op: 'set', id: rep, patch: { who: 'all' } });
  const m9 = feishu.say('ou_zhou', '给报表加筛选');
  answer(await judge(), { action: 'open', project: 'proj', title: '报表筛选', reply: '收到' });
  const run9 = await agent.take('run', m => /报表加筛选/.test(m.text));
  running(run9.sessionId);
  await said(m9, /收到/);
  assert.ok(!uasks().some(a => /小周/.test(a.title)), '所有人都能用：不再问');
  // 单聊里另提一件：另起一个话题、另开一个事项
  const m10 = feishu.say('ou_zhou', '另外再做个首页改版');
  answer(await judge(), { action: 'open', project: 'proj', title: '首页改版', reply: '收到，另开一件' });
  const run10 = await agent.take('run', m => /首页改版/.test(m.text));
  await said(m10, /另开一件/);
  assert.notEqual(run10.sessionId, run9.sessionId);
  await web.request({ t: 'delegate', op: 'person', id: rep, uid: 'ou_zhou', act: 'drop' });
  await until(() => web.msgs.findLast(m => m.t === 'tasks')?.tasks.find(t => t.title === '报表筛选')?.pauseState, '他发起的事项停下');
  feishu.say('ou_zhou', '进度呢', { root: m9 });
  await said(m9, /没有开放给你用/);
  console.log('✔ 不用 / 所有人都能用 / 另提一件另开 / 移出后事项停下');

  // 9) 只回答不干活：模型说开也开不了
  await web.request({ t: 'delegate', op: 'set', id: rep, patch: { mode: 'answer' } });
  const m11 = feishu.say('ou_lin', '帮我改个标题', { group: true, at: true });
  answer(await judge(), { action: 'open', project: 'proj', title: '改标题', reply: '好' });
  await said(m11, /只能回答问题/);
  // 10) 重启后还连得上、话题还在；停用就断开
  await sleep(700);
  relay.kill(); await new Promise(r => relay.once('exit', r));
  boot();
  await until(() => fetch('http://' + host + '/api/version').catch(() => false), '重启', 1500);
  web = await connect('client', login.token); await web.take('state');
  await until(async () => (await reps()).reps[0].link.state === 'on', '重启后自己连上', 500);
  assert.equal((await reps()).reps[0].recent.some(x => x.text === '订单导出'), true);
  await web.request({ t: 'delegate', op: 'set', id: rep, patch: { on: false } });
  await until(() => feishu.socks.size === 0, '停用就断开');
  console.log('✔ 只回答不干活、重启后接着用、停用就断开');

  assert.doesNotMatch(decisionsFile(), /表头要中文|可以了"|以后都默认/, '发起人的话不进决策日志');
  assert.doesNotMatch(log, /sec-test-1/);
} catch (err) {
  console.error(err); console.error(log.slice(-1500));
  process.exitCode = 1;
} finally {
  relay.kill(); feishu.close();
  if (relay.exitCode == null && relay.signalCode == null) await new Promise(r => relay.once('exit', r));
  fs.rmSync(data, { recursive: true, force: true });
}
process.exit();
