// node relay/test/e2e-awen-ask.mjs relay — 执行 AI 中途交给 Awen（ask_awen，relay/src/awenasks.ts）：她先看，自己能办的回执行 AI，
// 要你处理的挂进待你处理（链接、码、倒计时从原件带）；有时效的她没回马上转给你，别的再叫两次才转；没交给她的事项原样给你；她在聊天里能挂、列、改、撤。
// 真 relay，模拟电脑和网页；Awen 的判断由测试代替模型回答。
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
const data = fs.mkdtempSync(path.join(os.tmpdir(), 'awen-ask-'));
const versionFile = path.join(data, 'VERSION');
fs.writeFileSync(versionFile, JSON.stringify({ commit: 'b'.repeat(40) }));
const relay = spawn(process.execPath, ['--import', 'tsx', 'src/server.ts'], {
  cwd: process.argv[2] || 'relay', stdio: ['ignore', 'pipe', 'pipe'],
  env: { ...process.env, AASK_USER_RETRY_MS: '100', AASK_OWN_RETRY_MS: '100', AASK_TICK_MS: '100', AWEN_TODO_TICK_MS: '200', AWEN_TODO_AGAIN_MS: '300', ERRAND_VERSION_FILE: versionFile, AWEN_DIRECT_TASKS: 'on', AUTO_UPDATE_AGENTS: '0', WAIT_WAKE_TICK_MS: '100', WAIT_WAKE_MS: '600000', AWEN_PATROL_MS: '400', AWEN_PATROL_STOPPED_MS: '300', AWEN_MINUTE_MS: '60', AWEN_PATROL_FRESH_MS: '300', AWEN_RETRY_MS: '100', AWEN_REWAKE_MS: '1200', AWEN_FALLBACK_MS: '3500', AWEN_FOLLOW_TICK_MS: '200', AASK_FALLBACK_MS: '1500', AASK_FALLBACK_MIN_MS: '500', AWEN_PATROL_MS: '600000',
    PORT: String(port), DATA_DIR: data, RELAY_SECRET: 'x'.repeat(40), RELAY_PASSWORD: 'pw123456', RELAY_AGENT_TOKEN: 'agtok-123456' },
});
let log = '', n = 0;
for (const stream of [relay.stdout, relay.stderr]) stream.on('data', chunk => log += chunk);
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
  await until(() => fetch('http://' + host + '/api/version').catch(() => false), '启动');
  const features = ['providers', 'codex_worker', 'claim', 'ship', 'lead', 'secretary', 'supervisor', 'files', 'report_status', 'worktree', 'help',
    'work_progress', 'manager', 'ruledoc', 'manager_claim', 'ship_direct', 'self_update', 'restart', 'restart_now', 'update_restart', 'inject_now'];
  const agent = await connect('agent', 'agtok-123456');
  agent.send({ t: 'hello', machine: { id: 'mac', name: 'Mac' }, running: [], bootAt: 1000,
    projects: [{ id: 'p', name: 'proj', path: data, isGit: true, errand: true }], features,
    version: { commit: 'd'.repeat(40), originMain: 'd'.repeat(40), fetchedAt: Date.now(), behind: 0, ahead: 0 } });
  const login = await (await fetch('http://' + host + '/api/login', { method: 'POST',
    headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: 'admin', password: 'pw123456' }) })).json();
  const web = await connect('client', login.token);
  await web.take('state');
  const ev = (sessionId, event) => agent.send({ t: 'event', sessionId, event });
  const answer = (r, obj) => agent.send({ t: 'sup_done', roundId: r.roundId, ok: true, text: JSON.stringify(obj) });
  const call = (r, tool, args) => agent.request({ t: 'sup_call', roundId: r.roundId, tool, args });
  const askRun = () => agent.take('sup_run', m => m.trigger === 'manager' && /跑到一半/.test(JSON.parse(m.prompt).why ?? ''));
  /** 这一件叫她几次都没答上来，直到 done */
  const missAll = (title, done) => until(() => {
    for (;;) {
      const i = agent.msgs.findIndex(m => m.t === 'sup_run' && m.trigger === 'manager' && JSON.parse(m.prompt).ask?.title === title);
      if (i < 0) break;
      agent.send({ t: 'sup_done', roundId: agent.msgs.splice(i, 1)[0].roundId, ok: true, text: '我看看再说' });
    }
    return done();
  }, title + ' 有着落', 1000);
  const uasks = () => web.msgs.findLast(m => m.t === 'uasks')?.asks ?? [];
  const toWorker = (sid, re) => agent.msgs.find(m => (m.t === 'run' || m.t === 'inject') && m.sessionId === sid && re.test(JSON.stringify(m)));
  const timeline = sid => web.msgs.filter(m => m.t === 'events').flatMap(m => m.events).filter(e => e.sessionId === sid || true);
  await web.request({ t: 'mem_set', text: '# 通用\n- 先说结论\n\n# 项目：proj\n- 默认终点：上线\n' });

  // 交给 Awen 的事项：先让她接手
  const { task } = await web.request({ t: 'task_create', title: 'DemoApp 接入', text: '接上 DemoApp 登录，做完上线', projectId: 'mac/p', machineId: 'mac' });
  const sid = task.sessionIds[0];
  await agent.take('run', m => m.sessionId === sid);
  ev(sid, { kind: 'status', state: 'running' });
  ev(sid, { kind: 'report', status: 'done', text: '接好了第一步，还差登录' });
  ev(sid, { kind: 'status', state: 'idle' });
  answer(await agent.take('sup_run', m => m.trigger === 'manager'), { action: 'none', reason: '等它接着做' });
  await sleep(300);

  // 1) 跑到一半要授权：交给 Awen，她挂进待你处理；链接、码、倒计时用原件的（她写错了也不用她的）
  ev(sid, { kind: 'status', state: 'running' });
  ev(sid, { kind: 'awen_ask', id: 'auth-1', ask: 'auth', title: '打开 DemoApp 授权页', url: 'https://b.example/auth', code: 'AB12', expiresInSec: 420, options: ['我已授权'] });
  const u1 = await until(() => uasks().find(a => a.id === 'auth-1'), '挂进待你处理');
  assert.equal(u1.by, 'awen');
  assert.equal(u1.title, '打开 DemoApp 授权页');
  assert.equal(u1.url, 'https://b.example/auth');
  assert.equal(u1.code, 'AB12');
  assert.ok(u1.expiresAt > Date.now() + 300_000);
  assert.deepEqual(u1.options, ['我已授权']);
  console.log('✔ 执行 AI 中途交给 Awen：时效授权直接挂进待你处理，链接、码、倒计时由系统从原件带上');

  // 你点了：发给执行 AI
  await web.request({ t: 'uask', id: 'auth-1', act: 'choice', choice: '我已授权' });
  await until(() => toWorker(sid, /我已授权/), '点的按钮发给执行 AI');
  assert.ok(!uasks().some(a => a.id === 'auth-1'));
  console.log('✔ 你在待你处理里点的按钮作为你的话发给执行 AI');

  // 2) 要重启电脑端这类她能办的：她直接回执行 AI，不打扰你
  ev(sid, { kind: 'awen_ask', id: 'cfg-1', ask: 'stuck', title: '不知道用哪个测试账号', text: '有 A、B 两个' });
  answer(await askRun(), { action: 'continue', text: '用 A，规矩里写了测试都用 A', reason: '规矩里有' });
  await until(() => toWorker(sid, /Awen 回你交来的「不知道用哪个测试账号」.*用 A/), 'Awen 的回复发给执行 AI');
  await sleep(1800);
  assert.ok(!uasks().some(a => a.id === 'cfg-1'), '她办了的不进待你处理');
  console.log('✔ 她能办的直接回执行 AI，不进待你处理');

  // 3) 她没答上来（空回、回的认不出来）：要你动手的再叫两次，还不行才转给你，写明是哪件事；不当成“先不动”压着
  ev(sid, { kind: 'awen_ask', id: 'phone-1', ask: 'act', title: '解锁测试手机', options: ['我已解锁'] });
  const u3 = await missAll('解锁测试手机', () => uasks().find(a => a.id === 'phone-1'));
  assert.equal(u3.by, 'direct');
  assert.deepEqual(u3.options, ['我已解锁']);
  assert.match(u3.text, /DemoApp 接入/);
  console.log('✔ Awen 几次都没答上来：转进待你处理，写明是哪件事');

  // 有时效的（登录）：到时间没回马上转；转出去以后她才回，这次判断作废，不挂第二张、不改卡片
  ev(sid, { kind: 'awen_ask', id: 'late-1', ask: 'auth', title: '登录测试后台', url: 'https://t.example' });
  const late = await askRun();
  await until(() => uasks().find(a => a.id === 'late-1'), '先兜底转出', 600);
  answer(late, { action: 'none', user_ask: { from: 'late-1', kind: 'auth', title: '她迟到的标题' } });
  await sleep(600);
  assert.equal(uasks().filter(a => a.id === 'late-1').length, 1);
  assert.equal(uasks().find(a => a.id === 'late-1').title, '登录测试后台', '迟到的判断不改卡片');
  console.log('✔ 登录没接上马上转给你；转出后她迟到的判断作废，不挂两张');

  // 执行 AI 撤回：卡片跟着撤
  ev(sid, { kind: 'awen_ask_done', id: 'phone-1', reason: '不用了' });
  await until(() => !uasks().some(a => a.id === 'phone-1'), '撤回后卡片撤下');
  console.log('✔ 执行 AI 撤回，待你处理里的那件跟着撤掉');

  // 4) 还没交给 Awen 的事项：原样给你（不替你答）
  const { task: t2 } = await web.request({ t: 'task_create', title: '看一下日志', text: '看看日志', projectId: 'mac/p', machineId: 'mac' });
  const sid2 = t2.sessionIds[0];
  await agent.take('run', m => m.sessionId === sid2);
  ev(sid2, { kind: 'status', state: 'running' });
  ev(sid2, { kind: 'awen_ask', id: 'x-1', ask: 'decision', title: '要不要看昨天的', options: ['看', '不看'] });
  const u4 = await missAll('要不要看昨天的', () => uasks().find(a => a.id === 'x-1'));
  assert.equal(u4.by, 'direct');
  console.log('✔ 还没交给 Awen 的事项：原样转给你');

  // 5) Awen 在聊天里管待你处理：挂一件（不属于事项）、列出来、改、你点了发回给她、撤掉
  web.send({ t: 'sup_send', text: '提醒我明天交周报' });
  const sec = await agent.take('sup_run', m => m.role === 'secretary' && m.trigger === 'user');
  const a1 = await call(sec, 'ask_user', { kind: 'act', title: '交周报', options: ['交了'], expires_in_sec: 3600 });
  const a2 = await call(sec, 'ask_user', { taskId: task.id, kind: 'decision', title: '#1 上线前要不要录视频', options: ['要', '不要'], recommend: '不要' });
  const list = await call(sec, 'list_asks', {});
  assert.ok(list.notOnPage.some(x => x.id === a1.id && x.by === '你挂的' && /聊天里/.test(x.why)), '只在聊天里的卡片单独列，不算页面上的');
  assert.ok(list.asks.some(x => x.id === a2.id && /DemoApp 接入/.test(x.task)));
  await call(sec, 'update_ask', { id: a2.id, title: '#1 上线前要不要录个视频' });
  await until(() => uasks().find(a => a.id === a2.id)?.title === '#1 上线前要不要录个视频', '改了');
  assert.equal(uasks().find(a => a.id === a2.id).recommend, '不要');
  await call(sec, 'resolve_ask', { id: a2.id, reason: '用户说不用' });
  await until(() => !uasks().some(a => a.id === a2.id), '撤掉');
  agent.send({ t: 'sup_done', roundId: sec.roundId, ok: true });
  await web.request({ t: 'uask', id: a1.id, act: 'choice', choice: '交了' });
  await until(() => agent.msgs.some(m => m.t === 'sup_run' && m.role === 'secretary' && /交周报.*交了/.test(m.prompt)), '你点的发回给 Awen');
  console.log('✔ Awen 在聊天里能挂、列、改、撤待你处理；不属于事项的，你点了发回给她');
} finally {
  relay.kill();
  fs.rmSync(data, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }); // relay 退出前还在写，多试几次，不然会盖住真正的结果
}
