// node relay/test/e2e-awen-noecho.mjs relay — 事项交给 Awen 后，执行 AI 停下来问你：系统不再先把问题转进聊天、她再说一次（12-18 #232 发两次）。
// 她判断期间不发“在等你”的提醒；她让它接着做就不发；她判断要你拍板，才发一条。真 relay，模拟电脑和网页；Awen 的判断由测试代替模型回答。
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
const data = fs.mkdtempSync(path.join(os.tmpdir(), 'awen-noecho-'));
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
  const agent = await connect('agent', 'agtok-123456');
  agent.send({ t: 'hello', machine: { id: 'mac', name: 'Mac' }, running: [],
    projects: [{ id: 'p', name: 'proj', path: data, isGit: true, errand: true }],
    features: ['providers', 'codex_worker', 'claim', 'ship', 'lead', 'secretary', 'supervisor', 'files', 'report_status', 'worktree', 'help', 'work_progress', 'manager', 'ruledoc'] });
  const login = await (await fetch('http://' + host + '/api/login', { method: 'POST',
    headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: 'admin', password: 'pw123456' }) })).json();
  const web = await connect('client', login.token);
  await web.take('state');
  const call = (r, tool, args) => agent.request({ t: 'sup_call', roundId: r.roundId, tool, args });
  const state = id => web.msgs.findLast(m => m.t === 'tasks')?.tasks.find(t => t.id === id);
  const ev = (sessionId, event) => agent.send({ t: 'event', sessionId, event });
  const turn = (sid, event) => { ev(sid, { kind: 'status', state: 'running' }); ev(sid, event); ev(sid, { kind: 'status', state: 'idle' }); };
  const sup = () => agent.take('sup_run', m => m.trigger === 'manager');
  const answer = (r, obj) => agent.send({ t: 'sup_done', roundId: r.roundId, ok: true, text: JSON.stringify(obj) });
  // Awen 用自己的话说：测试里答一个认不出的，照模板原话发
  const autoVoice = setInterval(() => {
    for (let i = agent.msgs.length - 1; i >= 0; i--) {
      const m = agent.msgs[i];
      if (m.t === 'sup_run' && m.trigger === 'voice') { agent.msgs.splice(i, 1); agent.send({ t: 'sup_done', roundId: m.roundId, ok: true, text: '' }); }
    }
  }, 20);
  const supMsgs = () => web.msgs.filter(m => m.t === 'events').flatMap(m => m.events).filter(e => e.kind === 'sup_msg');
  const asksFor = sid => supMsgs().filter(e => (e.cards ?? []).includes(sid));

  await web.request({ t: 'mem_set', text: '# 项目：proj\n- 默认终点：合进主分支\n' });
  web.send({ t: 'sup_presence', present: true }); // 开着 Awen 聊天：有在等你的事马上提醒
  web.send({ t: 'sup_send', text: '把按钮改成绿色' });
  const sec = await agent.take('sup_run', m => m.role === 'secretary' && m.trigger === 'user');
  const made = await call(sec, 'create_task', { title: '绿色按钮', project: 'proj', text: '把按钮改成绿色', start: true });
  agent.send({ t: 'sup_done', roundId: sec.roundId, ok: true });
  const sid = (await agent.take('run')).sessionId;
  await until(() => state(made.taskId)?.handoff, '接手');

  // 1. 执行 AI 停下来问要不要合：她判断期间聊天里没有系统转的问题；她让它接着做，也不发
  turn(sid, { kind: 'report', status: 'needs_decision', text: '#1694 要不要合进 release？', options: ['合入', '不合'] });
  const r1 = await sup();
  await sleep(1200);
  assert.equal(asksFor(sid).length, 0, '她在判断：系统不先把问题转进聊天');
  answer(r1, { action: 'continue', text: '合进 release，合完报告', reason: '你定过要做' });
  await agent.take('run', m => m.sessionId === sid);
  await sleep(800);
  assert.equal(asksFor(sid).length, 0, '她替你定了：聊天里不再出现执行 AI 的问题');
  console.log('✔ 接手了的事项：执行 AI 问的由 Awen 判断，她推了就不再转给你');

  // 2. 她判断这一步要你拍板：发一条（只一条）
  turn(sid, { kind: 'report', status: 'needs_decision', text: '要不要把旧按钮样式也删掉？', options: ['删', '留着'] });
  const r2 = await sup();
  await sleep(1200);
  assert.equal(asksFor(sid).length, 0, '她在判断：先不发');
  answer(r2, { action: 'ask', question: '要不要把旧按钮样式也删掉？', reason: '要你定' });
  await until(() => asksFor(sid).length, '她判断要你拍板后提醒你');
  await sleep(800);
  assert.equal(asksFor(sid).length, 1, '只发一条');
  console.log('✔ 她判断要你拍板：判断完才提醒你，只发一条');
  clearInterval(autoVoice);
} catch (err) {
  console.error(log.slice(-3000));
  throw err;
} finally {
  await stop();
  fs.rmSync(data, { recursive: true, force: true });
}
