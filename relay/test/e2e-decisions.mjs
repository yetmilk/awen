// node relay/test/e2e-decisions.mjs relay — 决策日志（relay/src/decisions.ts）走真 relay：用户选推荐 / 选别的 / 不用了 / 过期 / 被撤掉、
// Awen 替他定、之后被推翻、后台改设置又被改回去；重启后还在；敏感内容不落盘；Awen 用 read_decisions 查得到两个数；回看规矩时带上。
// relay 是真进程、临时数据目录、随机端口；电脑、网页和模型的回答由测试发。真模型的见 e2e-decisions-real.mjs。
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';

const port = await new Promise(resolve => {
  const s = net.createServer();
  s.listen(0, () => { const p = s.address().port; s.close(() => resolve(p)); });
});
const data = fs.mkdtempSync(path.join(os.tmpdir(), 'awen-decisions-'));
const versionFile = path.join(data, 'VERSION');
fs.writeFileSync(versionFile, JSON.stringify({ commit: 'b'.repeat(40) }));
const start = () => spawn(process.execPath, ['--import', 'tsx', 'src/server.ts'], {
  cwd: process.argv[2] || 'relay', stdio: ['ignore', 'pipe', 'pipe'],
  env: { ...process.env, ERRAND_VERSION_FILE: versionFile, AWEN_DIRECT_TASKS: 'on', AUTO_UPDATE_AGENTS: '0', WAIT_WAKE_TICK_MS: '100', WAIT_WAKE_MS: '600000', AWEN_PATROL_STOPPED_MS: '300', AWEN_MINUTE_MS: '60', AWEN_PATROL_FRESH_MS: '300', AWEN_RETRY_MS: '100', AWEN_REWAKE_MS: '1200', AWEN_FALLBACK_MS: '3500', AWEN_FOLLOW_TICK_MS: '200', UASK_TICK_MS: '200', AWEN_HABITS_MS: '0', AWEN_HABITS_CHECK_MS: '300', AWEN_HABITS_MIN: '2', AWEN_HABITS_RETRY_MS: '0', AASK_FALLBACK_MS: '4000', AASK_FALLBACK_MIN_MS: '500', AWEN_PATROL_MS: '600000',
    PORT: String(port), DATA_DIR: data, RELAY_SECRET: 'x'.repeat(40), RELAY_PASSWORD: 'pw123456', RELAY_AGENT_TOKEN: 'agtok-123456' },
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
    'work_progress', 'manager', 'ruledoc', 'awen_habits', 'inbox', 'manager_claim', 'ship_direct', 'self_update', 'restart', 'restart_now', 'update_restart', 'inject_now'];
  let agent = await connect('agent', 'agtok-123456');
  const hello = () => agent.send({ t: 'hello', machine: { id: 'mac', name: 'Mac' }, running: [], bootAt: 1000,
    projects: [{ id: 'p', name: 'proj', path: data, isGit: true, errand: true }], features,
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

  const file = () => { const d = path.join(data, 'decisions'); return fs.existsSync(d) ? fs.readdirSync(d).map(f => fs.readFileSync(path.join(d, f), 'utf8')).join('') : ''; };
  const rows = () => { const m = new Map(); for (const l of file().split('\n')) if (l) { const r = JSON.parse(l); m.set(r.id, r); } return [...m.values()]; };
  const row = (re, who = 'user') => rows().findLast(r => r.who === who && re.test(r.question));
  const got = (re, result) => until(() => { const r = row(re); return r?.result === result && r; }, `「${re}」记成 ${result}：` + JSON.stringify(row(re)));
  const open = async (title, text) => {
    const { task } = await web.request({ t: 'task_create', title, text, projectId: 'mac/p', machineId: 'mac' });
    await agent.take('run', m => m.sessionId === task.sessionIds[0]);
    ev(task.sessionIds[0], { kind: 'status', state: 'running' });
    return { id: task.id, sid: task.sessionIds[0] };
  };
  const ask = (sid, text, options, recommend) => {
    ev(sid, { kind: 'report', status: 'needs_decision', text, options, brief: { context: '背景', why: '更稳', recommend, tradeoffs: options.map(() => '代价') } });
    ev(sid, { kind: 'status', state: 'idle' });
  };
  const waiting = sid => until(() => web.msgs.findLast(m => m.t === 'session' && m.session?.id === sid)?.session.pending?.options, '等你拍板');
  const rerun = async sid => { await agent.take('run', m => m.sessionId === sid); ev(sid, { kind: 'status', state: 'running' }); };

  // 1) 执行 AI 问、Awen 说要用户定 → 用户选了推荐的
  const a = await open('订单导出', '做订单导出');
  ask(a.sid, '导出用哪种格式', ['CSV', 'Excel'], 'CSV');
  answer(await manager(), { action: 'ask', question: '导出用哪种格式', options: ['CSV', 'Excel'], recommended: 0, reason: '规矩里没写' });
  await until(() => row(/导出用哪种格式/), '挂到用户面前就记');
  web.send({ t: 'send', sessionId: a.sid, text: 'CSV' });
  const r1 = await got(/导出用哪种格式/, 'picked');
  assert.deepEqual([r1.choice, r1.recommend, r1.kind, r1.project, r1.options.length], ['CSV', 'CSV', 'decision', 'proj', 2]);
  await rerun(a.sid);
  console.log('✔ 用户选了推荐项：问题、选项、推荐、选择、项目都记下');

  // 2) Awen 挂的卡片 → 用户选了别的；另一张说不用了；一张过期；一张被执行 AI 撤回
  const sendAsk = (id, o) => ev(a.sid, { kind: 'awen_ask', id, ask: 'decision', title: '拍板 ' + id, options: ['行', '不行'], recommend: '行', ...o });
  const post = async (id, o) => { sendAsk(id, o); answer(await askRun(), { action: 'none', user_ask: { from: id, kind: 'decision', title: '拍板 ' + id } }); return until(() => uasks().find(x => x.id === id), '挂上 ' + id); };
  await post('other');
  await web.request({ t: 'uask', id: 'other', act: 'choice', choice: '不行' });
  assert.equal((await got(/拍板 other/, 'picked')).choice, '不行');
  await post('nope');
  await web.request({ t: 'uask', id: 'nope', act: 'dismiss' });
  await got(/拍板 nope/, 'dismissed');
  ev(a.sid, { kind: 'awen_ask', id: 'code', ask: 'auth', title: '授权测试平台', url: 'https://secret-auth.example/x?token=tk_998877', code: 'QX7731', expiresInSec: 2, options: ['我已授权'] });
  await until(() => row(/授权测试平台/), '授权卡片挂上');
  await got(/授权测试平台/, 'expired');
  await post('gone');
  ev(a.sid, { kind: 'awen_ask_done', id: 'gone', reason: '不用了' });
  await got(/拍板 gone/, 'withdrawn');
  console.log('✔ 选了别的 / 不用了 / 过期 / 被撤掉：各记各的结果');

  // 3) 执行 AI 问、Awen 照规矩直接定 → 用户后来改选另一个：推翻
  const b = await open('报表', '做报表');
  ask(b.sid, '图表用哪个库', ['ECharts', 'Chart.js'], 'ECharts');
  answer(await manager(), { action: 'continue', text: '用 ECharts，别的项目都用它', reason: '规矩里写了统一用 ECharts' });
  const d1 = await until(() => row(/图表用哪个库/, 'awen'), 'Awen 定的记下');
  assert.deepEqual([d1.pick, d1.basis, d1.outcome], ['ECharts', '规矩里写了统一用 ECharts', undefined]);
  assert.ok(!row(/图表用哪个库/), '没找用户的不算要用户决策');
  await rerun(b.sid);
  ev(b.sid, { kind: 'status', state: 'idle' });
  answer(await manager(), { action: 'none', reason: '等' });
  await sleep(200);
  web.send({ t: 'send', sessionId: b.sid, text: '改成 Chart.js' });
  const d2 = await until(() => { const r = row(/图表用哪个库/, 'awen'); return r.outcome && r; }, '推翻');
  assert.equal(d2.outcome, 'overturned');
  assert.match(d2.outcomeWhy, /改成 Chart\.js/);
  await rerun(b.sid);
  console.log('✔ Awen 替他定、用户后来明确改选：标成被推翻，带原话');

  // 4) 中途交来的她答了 → 用户说了句看不出是不是推翻的：不确定
  ev(b.sid, { kind: 'awen_ask', id: 'acct', ask: 'stuck', title: '用哪个测试账号', text: '有 A、B' });
  answer(await askRun(), { action: 'continue', text: '用账号 A', reason: '规矩里有' });
  await until(() => row(/用哪个测试账号/, 'awen'), '中途答的记下');
  ev(b.sid, { kind: 'status', state: 'idle' });
  answer(await manager(), { action: 'none', reason: '等' });
  await sleep(200);
  web.send({ t: 'send', sessionId: b.sid, text: '颜色再淡一点' });
  await until(() => row(/用哪个测试账号/, 'awen').outcome === 'uncertain', '说不准');
  assert.equal(row(/图表用哪个库/, 'awen').outcome, 'overturned', '已经定论的不改');
  await rerun(b.sid);
  console.log('✔ 看不出是不是推翻的标成不确定，不硬算');

  // 5) 后台改设置（平衡档直接改）→ 用户在设置里改回去：推翻
  ev(b.sid, { kind: 'status', state: 'idle' });
  answer(await manager(), { action: 'none', to_awen: '把 background 切到 gemini-4-carbon-low' });
  const bg = await agent.take('sup_run', m => m.role === 'secretary' && m.trigger === 'user');
  await call(bg, 'set_my_model', { job: 'background', model: 'gemini-4-carbon-low', reason: '省额度' });
  // 同一轮：系统确认卡（切电脑要确认）
  const conf = await call(bg, 'switch_machine', { machine: 'Mac', reason: '测试' });
  assert.equal(conf.pendingConfirm, true);
  await web.request({ t: 'sup_confirm', id: conf.confirmId, act: 'reject' });
  assert.equal((await got(/当前默认电脑切换到/, 'picked')).choice, '不用了');
  agent.send({ t: 'sup_done', roundId: bg.roundId, ok: true, text: '' });
  const c1 = await until(() => row(/后台回传/, 'awen'), '后台改设置记下');
  assert.deepEqual([c1.kind, c1.chosen, c1.basis], ['config', 'gemini-4-carbon-low', '省额度']);
  await web.request({ t: 'set_awen_models', models: { background: '' } });
  await until(() => row(/后台回传/, 'awen').outcome === 'overturned', '改回去算推翻：' + JSON.stringify(row(/后台回传/, 'awen')));
  console.log('✔ 后台改的设置被用户改回原样：算推翻；系统确认卡点“不用了”也记下');

  // 5b) 事项自己在等你、同时挂着另一张卡：点那张卡不算回答了事项的问题
  ev(a.sid, { kind: 'status', state: 'idle' }); await rerun(a.sid); // 前面几张卡的回答还在排队：先发完
  await post('side');
  ask(a.sid, '列名用中文还是英文', ['中文', '英文'], '中文');
  answer(await manager(), { action: 'ask', question: '列名用中文还是英文', options: ['中文', '英文'], recommended: 0, reason: '没写' });
  await until(() => row(/列名用中文/), '事项在等');
  await web.request({ t: 'uask', id: 'side', act: 'choice', choice: '行' });
  await got(/拍板 side/, 'picked');
  await got(/列名用中文/, 'withdrawn');
  await rerun(a.sid);
  console.log('✔ 点了旁边那张卡：事项自己的问题不记成“用户回了”');

  // 6) 重启 relay：还在；挂着的那件重启后回答也对得上
  await post('keep');
  await sleep(700); // 会话的延迟存盘
  relay.kill(); await new Promise(r => relay.once('exit', r));
  const before = rows().length;
  boot();
  await until(() => fetch('http://' + host + '/api/version').catch(() => false), '重启', 1500);
  agent = await connect('agent', 'agtok-123456'); hello(); models();
  web = await connect('client', login.token);
  await web.take('state');
  await sleep(1500);
  assert.equal(rows().length, before, '重启不多记');
  await web.request({ t: 'uask', id: 'keep', act: 'choice', choice: '行' });
  await got(/拍板 keep/, 'picked');
  console.log('✔ relay 重启后历史还在，挂着的那件接着记');

  // 7) 两个数：Awen 用只读工具查
  web.send({ t: 'sup_send', text: '这周要我拍板几件，你替我定的被推翻几件' });
  const sec = await agent.take('sup_run', m => m.role === 'secretary' && m.trigger === 'user');
  const rep = await call(sec, 'read_decisions', { by: 'week' });
  delete rep.needUser.noise; // 口径见 innerasks.test.ts
  assert.deepEqual(rep.needUser, { total: 9, picked: 5, dismissed: 1, expired: 1, withdrawn: 2, followedRecommend: '3/5' }, JSON.stringify(rep.needUser));
  assert.equal(rep.awenDecided.total, 3);
  assert.equal(rep.awenDecided.overturned, 2);
  assert.equal(rep.awenDecided.overturnedRate, '66.7%');
  assert.equal(rep.awenDecided.overturnedRateIfUncertainCounted, '100%');
  assert.equal(rep.periods.length, 1);
  assert.equal((await call(sec, 'read_decisions', { kind: 'config' })).awenDecided.total, 1);
  assert.equal((await call(sec, 'read_decisions', { from: '2020-01-01', to: '2020-01-02' })).needUser.total, 0);
  agent.send({ t: 'sup_done', roundId: sec.roundId, ok: true, text: '查到了' });
  console.log('✔ read_decisions：两个数、按类别和时间分、明细');

  // 8) 回看规矩时带上决策
  const hb = JSON.parse((await agent.take('sup_run', m => m.trigger === 'habits' && JSON.parse(m.prompt).decisions?.length > 3)).prompt);
  assert.ok(hb.decisions.some(x => x.who === 'user' && x.userChose === '不行' && x.recommended === '行'));
  assert.ok(hb.decisions.some(x => x.who === 'awen' && x.outcome === 'overturned' && /Chart/.test(x.outcomeWhy)));
  assert.ok(hb.rules.includes('先说结论'));
  console.log('✔ 回看用户的话那一轮（habits）读得到这些决策，没有多跑一轮');

  // 9) 让执行 AI 接着做的同时把它问的挂给用户（线上第一条真实记录就是这样）：是用户来定，不算 Awen 替他定
  const e = await open('代表', '写方案');
  ask(e.sid, '第一版要不要开做', ['开做', '先看方案'], '开做');
  answer(await manager(), { action: 'continue', text: '先去线上核对，方案等用户确认', reason: '还没核对', user_ask: { kind: 'decision', title: '代表要不要开做', options: ['开做', '先看方案'], recommend: '开做' } });
  const card = await until(() => uasks().find(x => x.title === '代表要不要开做'), '挂上卡片');
  await web.request({ t: 'uask', id: card.id, sessionId: card.sessionId, act: 'choice', choice: '先看方案' });
  assert.equal((await got(/代表要不要开做/, 'picked')).choice, '先看方案');
  assert.ok(!row(/第一版要不要开做/, 'awen'), '转给用户的不算 Awen 定的');
  console.log('✔ 接着做、同时挂给用户拍板：只记用户那条');

  assert.doesNotMatch(file(), /QX7731|secret-auth|998877/, '授权码、链接不落盘');
  assert.equal(fs.readdirSync(path.join(data, 'decisions')).length, 1, '按账号分文件');
  assert.doesNotMatch(log, /\[decisions\] (没记上|核对失败)/);
  console.log('✔ 授权码、链接不进日志');
} catch (err) {
  console.error(err);
  process.exitCode = 1;
} finally {
  relay.kill();
  if (relay.exitCode == null && relay.signalCode == null) await new Promise(r => relay.once('exit', r));
  fs.rmSync(data, { recursive: true, force: true });
}
process.exit();
