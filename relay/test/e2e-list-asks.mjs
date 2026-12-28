// node relay/test/e2e-list-asks.mjs relay — Awen 的 list_asks 列出用户「待你处理」页上的每一件（relay/src/needslist.ts）：
// 执行 AI 收尾时直接问用户的（needs_decision、blocked）也在里面。真 relay，模拟电脑和网页。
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
const data = fs.mkdtempSync(path.join(os.tmpdir(), 'list-asks-'));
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

  const { task: t2 } = await web.request({ t: 'task_create', title: '订单系统压测', text: '压测', projectId: 'mac/p', machineId: 'mac' });
  const sid2 = t2.sessionIds[0];
  await agent.take('run', m => m.sessionId === sid2);
  const end = (id, report) => { ev(id, { kind: 'status', state: 'running' }); ev(id, { kind: 'report', ...report }); ev(id, { kind: 'status', state: 'idle' }); };
  end(sid, { status: 'needs_decision', text: '用哪套登录？', options: ['扫码', '密码'], brief: { context: '两套都接好了', tradeoffs: ['快', '稳'], recommend: '扫码', why: '省事' } });
  end(sid2, { status: 'blocked', text: '手机锁着', options: ['我已解锁'] });
  // Awen 看过、要用户定：放给用户
  for (const id of [sid, sid2]) await until(() => web.msgs.findLast(m => m.t === 'session' && m.session.id === id)?.session.pending, '在等用户');
  web.send({ t: 'sup_send', text: '现在有哪些在等我' });
  const sec = await agent.take('sup_run', m => m.role === 'secretary' && m.trigger === 'user');
  const mine = await call(sec, 'ask_user', { kind: 'act', title: '交周报', options: ['交了'] });
  const list = await call(sec, 'list_asks', {});
  const a = list.asks.find(x => x.id === 's:' + sid), b = list.asks.find(x => x.id === 's:' + sid2);
  assert.ok(a && b, JSON.stringify(list));
  assert.match(a.task, /DemoApp 接入/);
  assert.equal(a.title, '用哪套登录？');
  assert.deepEqual(a.options, ['扫码', '密码']);
  assert.equal(b.kind, 'blocked');
  assert.equal(list.count, list.asks.length);
  assert.ok(!list.asks.some(x => x.id === mine.id) && list.notOnPage.some(x => x.id === mine.id));
  console.log('✔ 执行 AI 直接问的（要你决定、卡住）list_asks 都列出来，带事项、问题、按钮；聊天里的卡片单独列');
  await assert.rejects(call(sec, 'resolve_ask', { id: a.id }), /不是挂的卡片/);
  await assert.rejects(call(sec, 'update_ask', { id: a.id, title: 'x' }), /不是挂的卡片/);
  await call(sec, 'resolve_ask', { id: mine.id });
  assert.ok(!(await call(sec, 'list_asks', {})).notOnPage);
  console.log('✔ 不是卡片的撤不了会照实说，挂的卡片照旧能撤');
} finally {
  relay.kill();
  fs.rmSync(data, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
}
