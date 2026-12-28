// node relay/test/e2e-blocked-act.mjs relay — 执行会话说卡住了：先交给 Awen；要你本人动手的（解锁手机）变成带“我已解锁”按钮的卡片，点了发给它接着做。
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
const data = fs.mkdtempSync(path.join(os.tmpdir(), 'blocked-act-'));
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

  await web.request({ t: 'mem_set', text: '# 项目：proj\n- 默认终点：合进主分支\n' });
  web.send({ t: 'sup_send', text: '在手机上跑测试包' });
  const sec = await agent.take('sup_run', m => m.role === 'secretary' && m.trigger === 'user');
  const made = await call(sec, 'create_task', { title: '跑测试包', project: 'proj', text: '在手机上跑测试包', start: true });
  done(sec);
  const sid = (await agent.take('run')).sessionId;
  await until(() => state(made.taskId)?.handoff, '接手');

  // 1. 执行 AI 报卡住了并带一个按钮：不直接给你，先叫醒 Awen
  status(sid, 'running');
  ev(sid, { kind: 'report', status: 'blocked', text: '手机锁屏了，需要你解锁一次，我才能在上面跑测试包', options: ['我已解锁'] });
  status(sid, 'idle');
  const r1 = await sup();
  assert.ok(JSON.parse(r1.prompt).why.includes('卡住'));
  // Awen 也补不上：找你，用她的话、一个按钮
  answer(r1, { action: 'ask', question: '#272 要往手机上装测试包，手机锁屏了：解锁一下，解锁后点“我已解锁”', options: ['我已解锁'], reason: '只有你能解锁' });
  const m1 = await web.take('session', m => m.session.id === sid && m.session.pending?.text?.startsWith('#272'));
  const p = m1.session.pending;
  assert.equal(p.kind, 'blocked', '要你动手，不是在方案里选');
  assert.deepEqual(p.options, ['我已解锁']);
  assert.equal(p.brief, undefined, '没有“推荐”说明');
  console.log('✔ 卡住了先交给 Awen；要你动手的变成 Awen 写的话 + “我已解锁”按钮');

  // 2. 点“我已解锁”：作为你的话发给执行会话，待处理清掉
  web.send({ t: 'send', sessionId: sid, text: '我已解锁' });
  const run = await agent.take('run', m => m.sessionId === sid);
  assert.match(run.prompt ?? run.text ?? JSON.stringify(run), /我已解锁/);
  await until(() => web.msgs.findLast(m => m.t === 'session' && m.session.id === sid)?.session.pending === undefined, '待处理清掉');
  console.log('✔ 点了“我已解锁”发给它接着做');

  // 3. Awen 找你时没写按钮：用执行 AI 给的按钮
  status(sid, 'running');
  ev(sid, { kind: 'report', status: 'blocked', text: '手机又锁屏了', options: ['我已解锁'] });
  status(sid, 'idle');
  const r2 = await sup();
  answer(r2, { action: 'ask', question: '手机又锁了，解锁一下', reason: '只有你能解锁' });
  const m2 = await web.take('session', m => m.session.id === sid && m.session.pending?.text === '手机又锁了，解锁一下');
  assert.deepEqual(m2.session.pending.options, ['我已解锁']);
  assert.equal(m2.session.pending.kind, 'blocked');
  console.log('✔ Awen 没写按钮就用执行 AI 给的');

  // 4. 卡住了、Awen 看了说先不动（电脑端正在更新，她回头看）：不变成你的待处理；执行 AI 刚回过你，事项页里不再另说一行，写在现状里
  web.send({ t: 'send', sessionId: sid, text: '我已解锁' });
  await agent.take('run', m => m.sessionId === sid);
  status(sid, 'running');
  ev(sid, { kind: 'report', status: 'blocked', text: '需要重启电脑端才能核对新进程' });
  status(sid, 'idle');
  const r3 = await sup();
  answer(r3, { action: 'none', reason: '电脑端正在自动更新，更新完我再核对' });
  await until(() => state(made.taskId)?.statusText?.startsWith('Awen 在处理'), '现状写着 Awen 在处理');
  await sleep(200);
  const last = web.msgs.findLast(m => m.t === 'session' && m.session.id === sid)?.session;
  assert.equal(last?.pending, undefined, '不变成你的待处理');
  assert.ok(!web.msgs.some(m => m.t === 'events' && m.sessionId === sid && m.events.some(e => e.kind === 'notice' && /^Awen 来处理/.test(e.text))), '事项页里不另说');
  console.log('✔ Awen 说先不动的卡住：留在她手里，不找你');
} finally {
  await stop();
  fs.rmSync(data, { recursive: true, force: true });
}
