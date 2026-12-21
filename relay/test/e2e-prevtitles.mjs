// node relay/test/e2e-prevtitles.mjs relay — 事项曾用名：改名留旧名（去重、上限、重启后还在）、Awen 的 list_tasks 按旧名找到、执行 AI / 复盘轮改不了标题。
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
const data = fs.mkdtempSync(path.join(os.tmpdir(), 'prevtitles-'));
const versionFile = path.join(data, 'VERSION');
fs.writeFileSync(versionFile, JSON.stringify({ commit: 'b'.repeat(40) }));
const start = () => spawn(process.execPath, ['--import', 'tsx', 'src/server.ts'], {
  cwd: process.argv[2] || 'relay', stdio: ['ignore', 'pipe', 'pipe'],
  env: { ...process.env, ERRAND_VERSION_FILE: versionFile, AWEN_DIRECT_TASKS: 'on', WAIT_WAKE_TICK_MS: '100', WAIT_WAKE_MS: '500', AUTO_RESUME_TICK_MS: '50', AUTO_RESUME_BACKOFF_MS: '50', PORT: String(port), DATA_DIR: data, RELAY_SECRET: 'x'.repeat(40),
    RELAY_PASSWORD: 'pw123456', RELAY_AGENT_TOKEN: 'agtok-123456', LEAD_BATCH_MS: '40', LEAD_BATCH_MAX_MS: '80' },
});
let log = '', n = 0, holdGit = false;
let release = false, shipped = false, live = false, ships = 0;
const commit = 'a'.repeat(40);
let relay = start();
async function stop() {
  if (relay.exitCode != null || relay.signalCode) return;
  const exited = new Promise(resolve => relay.once('exit', resolve));
  relay.kill();
  await exited;
}
for (const stream of [relay.stdout, relay.stderr]) stream.on('data', chunk => log += chunk);
async function until(fn, name, attempts = 250) {
  for (let i = 0; i < attempts; i++) {
    const v = await fn();
    if (v) return v;
    await sleep(20);
  }
  throw Error('等不到' + name + '\n' + log.slice(-1600));
}
const host = '127.0.0.1:' + port;
async function connect(role, token) {
  const ws = new WebSocket('ws://' + host + '/ws?role=' + role + '&token=' + token);
  const msgs = [];
  const send = msg => ws.send(JSON.stringify(msg));
  ws.onmessage = e => {
    const m = JSON.parse(e.data);
    msgs.push(m);
    if (holdGit && m.t === 'git' && m.op === 'info') return;
    if (role === 'agent' && m.reqId && m.t !== 'sup_reply') {
      if (release && m.t === 'git') {
        if (m.op === 'ship') { shipped = true; ships++; }
        send({ t: 'reply', reqId: m.reqId, ok: true, data: m.op === 'info'
          ? { dirty: shipped ? 0 : 1, ahead: 0, remote: 'origin' } : { commit } });
      } else if (release && m.t === 'verify_commit') {
        send({ t: 'reply', reqId: m.reqId, ok: true, data: { commit, exists: true, onMain: shipped, upstream: 'origin/main', deployed: live } });
      } else send({ t: 'reply', reqId: m.reqId, ok: m.t !== 'git', error: '主目录有没提交的改动', data: {} });
    }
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
  let agent = await connect('agent', 'agtok-123456');
  const hello = () => agent.send({ t: 'hello', machine: { id: 'mac', name: 'Mac' }, running: [],
    projects: [{ id: 'p', name: 'proj', path: data, isGit: true, errand: true }],
    features: ['providers', 'codex_worker', 'claim', 'ship', 'lead', 'secretary', 'supervisor', 'files', 'report_status', 'worktree', 'help', 'work_progress', 'manager', 'ruledoc'] });
  hello();
  const login = await (await fetch('http://' + host + '/api/login', { method: 'POST',
    headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: 'admin', password: 'pw123456' }) })).json();
  let web = await connect('client', login.token);
  async function restart() {
    web.ws.close();
    agent.ws.close();
    await stop();
    relay = start();
    for (const stream of [relay.stdout, relay.stderr]) stream.on('data', chunk => log += chunk);
    await until(() => fetch('http://' + host + '/api/version').catch(() => false), '重启');
    web = await connect('client', login.token);
    const snapshot = await web.take('state');
    agent = await connect('agent', 'agtok-123456');
    hello();
    await web.take('state', m => m.machines.some(x => x.online));
    return snapshot;
  }
  const call = (r, tool, args) => agent.request({ t: 'sup_call', roundId: r.roundId, tool, args });
  const done = r => agent.send({ t: 'sup_done', roundId: r.roundId, ok: true });
  const state = id => web.msgs.findLast(m => (m.t === 'tasks' || m.t === 'state') && Array.isArray(m.tasks))?.tasks.find(t => t.id === id);
  const ev = (sessionId, event) => agent.send({ t: 'event', sessionId, event });
  const status = (sid, state) => ev(sid, { kind: 'status', state });
  const taskRequest = { t: 'task_create', title: '修改按钮', text: '改成绿色', projectId: 'mac/p', machineId: 'mac', model: 'opus', effort: 'high' };
  await web.take('state');
  const sup = () => agent.take('sup_run', m => m.trigger === 'manager');
  const answer = (r, obj) => agent.send({ t: 'sup_done', roundId: r.roundId, ok: true, text: JSON.stringify(obj) });
  const notices = sid => web.msgs.filter(m => m.t === 'events' && m.sessionId === sid).flatMap(m => m.events).filter(e => e.kind === 'notice');

  // 1. 网页上手改名几次：旧名新的在前；改回某个旧名时它从曾用名里拿掉（当前标题不留在曾用名里）
  const { task } = await web.request({ t: 'task_create', title: '查查按钮为什么不显示', text: '只读查一下按钮', projectId: 'mac/p', machineId: 'mac' });
  const sid = task.sessionIds[0];
  await agent.take('run', m => m.sessionId === sid);
  status(sid, 'running'); status(sid, 'idle');
  await web.request({ t: 'task_update', taskId: task.id, title: '修好按钮' });
  await web.request({ t: 'task_update', taskId: task.id, title: '修好按钮' }); // 没变：不重复记
  await web.request({ t: 'task_update', taskId: task.id, goal: '只改目标' }); // 只改目标：不动曾用名
  await web.request({ t: 'task_update', taskId: task.id, title: '按钮修复上线' });
  await until(() => state(task.id)?.title === '按钮修复上线', '改名');
  assert.deepEqual(state(task.id).prevTitles, ['修好按钮', '查查按钮为什么不显示']);
  await web.request({ t: 'task_update', taskId: task.id, title: '查查按钮为什么不显示' });
  await until(() => state(task.id)?.title === '查查按钮为什么不显示', '改回原名');
  assert.deepEqual(state(task.id).prevTitles, ['按钮修复上线', '修好按钮'], '改回原名：当前标题不留在曾用名里');
  console.log('✔ 网页改名：旧名留下、新的在前、去重、当前标题不在曾用名里');

  // 2. 上限 10 个
  for (let i = 1; i <= 12; i++) await web.request({ t: 'task_update', taskId: task.id, title: '临时名 ' + i });
  await until(() => state(task.id)?.title === '临时名 12', '连改');
  assert.equal(state(task.id).prevTitles.length, 10, '最多 10 个');
  assert.equal(state(task.id).prevTitles[0], '临时名 11');
  await web.request({ t: 'task_update', taskId: task.id, title: '按钮修复上线' });
  console.log('✔ 曾用名最多留 10 个，最新的在前');

  // 3. 重启后还在（持久化）；旧数据（手改过的文件、没有这个字段的）照常读
  const file = path.join(data, 'tasks', fs.readdirSync(path.join(data, 'tasks')).find(f => f.endsWith('.json')));
  const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
  const keep = raw.find(t => t.id === task.id).prevTitles;
  raw.push({ ...raw.find(t => t.id === task.id), id: 'old-1', no: 99, title: '老事项', sessionIds: [], prevTitles: ['老事项', '旧 A', '旧 a ', 42, '旧 B'] });
  raw.push({ ...raw.find(t => t.id === task.id), id: 'old-2', no: 98, title: '更老的事项', sessionIds: [], prevTitles: undefined });
  await stop();
  fs.writeFileSync(file, JSON.stringify(raw));
  relay = start();
  for (const stream of [relay.stdout, relay.stderr]) stream.on('data', chunk => log += chunk);
  await until(() => fetch('http://' + host + '/api/version').catch(() => false), '重启');
  web = await connect('client', login.token);
  await until(() => web.msgs.some(m => m.t === 'state'), 'state');
  agent = await connect('agent', 'agtok-123456');
  hello();
  await until(() => state(task.id), '重启后的事项列表');
  assert.deepEqual(state(task.id).prevTitles, keep, '重启后曾用名还在');
  assert.deepEqual(state('old-1').prevTitles, ['旧 A', '旧 B'], '手改过的旧数据：去掉当前标题、重复、非字符串');
  assert.equal(state('old-2').prevTitles, undefined, '没有曾用名的老事项照常');
  console.log('✔ 重启后曾用名还在；旧数据兼容');

  // 4. Awen 的 list_tasks：按旧名找到，并标出“按原名找到”；按现名找的照常
  web.send({ t: 'sup_send', text: '之前那个“临时名 5”的事项到哪了' });
  const sec = await agent.take('sup_run', m => m.role === 'secretary' && m.trigger === 'user');
  const gone = await call(sec, 'list_tasks', { filter: 'all', query: '修好按钮' });
  assert.equal(gone.total, 0, '挤出上限的旧名不再命中');
  const hit = await call(sec, 'list_tasks', { filter: 'all', query: '临时名 5' });
  assert.equal(hit.total, 1, JSON.stringify(hit));
  assert.match(hit.tasks[0], /按钮修复上线/);
  assert.match(hit.tasks[0], /按原名找到：原名“临时名 5”，现在叫“按钮修复上线”/);
  const cur = await call(sec, 'list_tasks', { filter: 'all', query: '修复上线' });
  assert.equal(cur.total, 1);
  assert.match(cur.tasks[0], /曾用名：“临时名 12”/, '按现名找到的也列出曾用名');
  const none = await call(sec, 'list_tasks', { filter: 'all', query: '完全不相干' });
  assert.equal(none.total, 0);

  // 5. Awen 的 update_task：你明确说了改名才改，改了旧名留下、list_tasks 用旧名照样找到
  const up = await call(sec, 'update_task', { taskId: task.id, title: '按钮修好了' });
  assert.equal(up.title, '按钮修好了');
  done(sec);
  await until(() => state(task.id)?.title === '按钮修好了', 'update_task 改名');
  assert.equal(state(task.id).prevTitles[0], '按钮修复上线');
  console.log('✔ list_tasks 按曾用名找到并标出原名；update_task 改名也留旧名');

  // 6. 执行 AI 报 title、复盘轮 edit_task 带 title：都不改标题（只改目标）
  web.send({ t: 'send', sessionId: sid, text: '顺便加个重试按钮' });
  await agent.take('run', m => m.sessionId === sid);
  status(sid, 'running');
  ev(sid, { kind: 'report', status: 'waiting', waitingFor: '等构建', title: '执行 AI 起的新标题', goal: '按钮能重试', text: '好' });
  status(sid, 'idle');
  await until(() => state(task.id)?.goal === '按钮能重试', '目标跟着改');
  assert.equal(state(task.id).title, '按钮修好了', '执行 AI 改不了标题');
  console.log('✔ 执行 AI 报的标题不认，目标照改');
} finally {
  await stop();
  fs.rmSync(data, { recursive: true, force: true });
}
