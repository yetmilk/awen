// node relay/test/e2e-taskedit.mjs relay — 事项目标 / 终点跟着你的话改，标题只在你明确要改名时由 Awen 改（relay/src/taskedit.ts）。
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
const data = fs.mkdtempSync(path.join(os.tmpdir(), 'taskedit-'));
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
  const state = id => web.msgs.findLast(m => m.t === 'tasks')?.tasks.find(t => t.id === id);
  const ev = (sessionId, event) => agent.send({ t: 'event', sessionId, event });
  const status = (sid, state) => ev(sid, { kind: 'status', state });
  const taskRequest = { t: 'task_create', title: '修改按钮', text: '改成绿色', projectId: 'mac/p', machineId: 'mac', model: 'opus', effort: 'high' };
  await web.take('state');
  const sup = () => agent.take('sup_run', m => m.trigger === 'manager');
  const answer = (r, obj) => agent.send({ t: 'sup_done', roundId: r.roundId, ok: true, text: JSON.stringify(obj) });
  const notices = sid => web.msgs.filter(m => m.t === 'events' && m.sessionId === sid).flatMap(m => m.events).filter(e => e.kind === 'notice');


  // 规矩里这个项目默认终点是合进主分支
  await web.request({ t: 'mem_set', text: '# 项目：proj\n- 默认终点：合进主分支\n' });

  // 1. 只读排查开的事项，你在事项里追加做功能：执行 AI 报新标题、新目标、终点 main，没说“上线”也能放宽到项目默认
  const { task } = await web.request({ t: 'task_create', title: '查查按钮为什么不显示', text: '只读查一下按钮为什么不显示，先别改', projectId: 'mac/p', machineId: 'mac' });
  const sid = task.sessionIds[0];
  await agent.take('run', m => m.sessionId === sid);
  status(sid, 'running'); ev(sid, { kind: 'report', status: 'done', goalDone: false, handoff: true, endpoint: 'local', text: '查到原因了' }); status(sid, 'idle');
  await until(() => state(task.id)?.handoff?.endpoint === 'local', '先按本地接手');
  web.send({ t: 'send', sessionId: sid, text: '那顺便把这个修了，再加个重试按钮' });
  await agent.take('run', m => m.sessionId === sid);
  status(sid, 'running');
  ev(sid, { kind: 'report', status: 'waiting', waitingFor: '等测试跑完', endpoint: 'main', title: '修好按钮不显示并加重试按钮', goal: '按钮正常显示，并能重试', text: '开始改' });
  status(sid, 'idle');
  await until(() => state(task.id)?.goal === '按钮正常显示，并能重试', '目标跟着改');
  assert.equal(state(task.id).title, '查查按钮为什么不显示', '标题不跟着改（执行 AI 报的 title 不认）');
  assert.ok(!state(task.id).prevTitles, '标题没变就没有曾用名');
  await until(() => state(task.id)?.handoff?.endpoint === 'main', '终点放宽到项目默认');
  assert.ok(notices(sid).some(e => /改了事项：目标改为“按钮正常显示，并能重试”/.test(e.text)), '事项记录里留一行');
  assert.ok(!notices(sid).some(e => /改了事项：标题/.test(e.text)), '没有改标题的记录');
  console.log('✔ 你追加了需求：目标跟着改、标题不动，终点放宽到项目默认，记录里留一行');

  // 2. 比项目默认还宽的（上线），你原话里没说就不放
  web.send({ t: 'send', sessionId: sid, text: '重试按钮放右边' });
  await agent.take('run', m => m.sessionId === sid);
  status(sid, 'running'); ev(sid, { kind: 'report', status: 'waiting', waitingFor: '等构建', endpoint: 'deploy', text: '好的' }); status(sid, 'idle');
  await sleep(200);
  assert.equal(state(task.id).handoff.endpoint, 'main', '没说上线不放宽到默认之外');
  console.log('✔ 比默认还宽的，你没说就不放');

  // 3. 不是你发话引起的那一轮（Awen 推进），执行 AI 改不了标题
  web.send({ t: 'sup_send', text: '跟它说一声重试按钮用蓝色' });
  const sec0 = await agent.take('sup_run', m => m.role === 'secretary' && m.trigger === 'user');
  await call(sec0, 'relay_to_task', { taskId: task.id, text: '用户说重试按钮用蓝色' });
  done(sec0);
  await agent.take('run', m => m.sessionId === sid);
  const before = state(task.id).title;
  status(sid, 'running'); ev(sid, { kind: 'report', status: 'waiting', waitingFor: '等构建', title: '执行 AI 自己起的标题', text: '好' }); status(sid, 'idle');
  await sleep(200);
  assert.equal(state(task.id).title, before, 'Awen 转话引起的那一轮，执行 AI 改不了标题');
  console.log('✔ 不是你本人发话的那一轮，执行 AI 改不了标题');

  // 4. Awen 的 update_task：只在你发消息的那一轮；终点比默认宽要你原话说到
  const m0 = { roundId: 'nope' };
  web.send({ t: 'sup_send', text: '把这个事项标题改成“按钮修复”，做完直接上线' });
  const sec = await agent.take('sup_run', m => m.role === 'secretary' && m.trigger === 'user');
  const r = await call(sec, 'update_task', { taskId: String(state(task.id).no), title: '按钮修复', goal: '', endpoint: 'deploy' });
  done(sec);
  assert.equal(r.endpoint, 'deploy');
  await until(() => state(task.id)?.title === '按钮修复' && state(task.id)?.handoff?.endpoint === 'deploy', 'Awen 改标题和终点');
  assert.deepEqual(state(task.id).prevTitles, ['查查按钮为什么不显示'], '旧标题留作曾用名');
  assert.ok(!state(task.id).goal, '目标清空');
  assert.ok(notices(sid).some(e => /^Awen改了事项：标题.*→“按钮修复”；目标清空/.test(e.text)));
  web.send({ t: 'sup_send', text: '这个先只在本地做吧' });
  const sec2 = await agent.take('sup_run', m => m.role === 'secretary' && m.trigger === 'user');
  await call(sec2, 'update_task', { taskId: task.id, endpoint: 'local' });
  done(sec2);
  await until(() => state(task.id)?.handoff?.endpoint === 'local', '收窄');
  web.send({ t: 'sup_send', text: '还是照常推进吧' });
  const sec3 = await agent.take('sup_run', m => m.role === 'secretary' && m.trigger === 'user');
  const r3 = await call(sec3, 'update_task', { taskId: task.id, endpoint: 'deploy' });
  done(sec3);
  assert.equal(r3.endpoint, 'main', '没说上线只放到项目默认');
  assert.match(r3.note, /更宽/);
  // 非你发消息的轮次不能用
  const bad = await new Promise(resolve => {
    const reqId = 'bad1';
    agent.send({ t: 'sup_call', roundId: m0.roundId, tool: 'update_task', args: { taskId: task.id, title: 'x' }, reqId });
    agent.take('sup_reply', m => m.reqId === reqId).then(resolve);
  });
  assert.equal(bad.ok, false);
  assert.equal(state(task.id).title, '按钮修复');
  console.log('✔ Awen 的 update_task：改标题 / 目标 / 终点，留记录；比默认宽要你说到；别的轮次用不了');
} finally {
  await stop();
  fs.rmSync(data, { recursive: true, force: true });
}
