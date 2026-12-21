// node relay/test/e2e-awen-userstate.mjs relay — 用户此刻的状态记得更细，交给 Awen（12-18）：
// 每台设备在哪一页、前台 / 后台 / 锁屏、手机还是电脑、在哪个框里打字（不带内容）、最后操作、Awen 消息和事项结果看没看过。
// 真 relay，模拟电脑和网页；Awen 的回答由测试代替模型。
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
const data = fs.mkdtempSync(path.join(os.tmpdir(), 'awen-userstate-'));
const versionFile = path.join(data, 'VERSION');
fs.writeFileSync(versionFile, JSON.stringify({ commit: 'b'.repeat(40) }));
const relay = spawn(process.execPath, ['--import', 'tsx', 'src/server.ts'], {
  cwd: process.argv[2] || 'relay', stdio: ['ignore', 'pipe', 'pipe'],
  env: { ...process.env, ERRAND_VERSION_FILE: versionFile, AWEN_DIRECT_TASKS: 'on', AUTO_UPDATE_AGENTS: '0', USER_HERE_RECENT_MS: '1500',
    PORT: String(port), DATA_DIR: data, RELAY_SECRET: 'x'.repeat(40), RELAY_PASSWORD: 'pw123456', RELAY_AGENT_TOKEN: 'agtok-123456' },
});
let log = '', n = 0;
for (const stream of [relay.stdout, relay.stderr]) stream.on('data', chunk => log += chunk);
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
    if (role === 'agent' && m.reqId && m.t !== 'sup_reply') send({ t: 'reply', reqId: m.reqId, ok: true, data: {} });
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
    'work_progress', 'manager', 'ruledoc', 'manager_claim', 'ship_direct', 'awen_voice'];
  const agent = await connect('agent', 'agtok-123456');
  agent.send({ t: 'hello', machine: { id: 'mac', name: 'Mac' }, running: [], bootAt: 1000,
    projects: [{ id: 'p', name: 'proj', path: data, isGit: true, errand: true }], features,
    version: { commit: 'd'.repeat(40), originMain: 'd'.repeat(40), fetchedAt: Date.now(), behind: 0, ahead: 0 } });
  const login = await (await fetch('http://' + host + '/api/login', { method: 'POST',
    headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: 'admin', password: 'pw123456' }) })).json();
  const web = await connect('client', login.token);
  const phone = await connect('client', login.token);
  await web.take('state');
  await phone.take('state');
  phone.send({ t: 'sup_presence', present: true });
  const ev = (sessionId, event) => agent.send({ t: 'event', sessionId, event });
  const turn = (sid, event) => { ev(sid, { kind: 'status', state: 'running' }); ev(sid, event); ev(sid, { kind: 'status', state: 'idle' }); };
  await web.request({ t: 'mem_set', text: '# 通用\n- 先说结论\n\n# 项目：proj\n- 默认终点：上线\n' });
  const autoMgr = setInterval(() => {
    for (let i = agent.msgs.length - 1; i >= 0; i--) {
      const m = agent.msgs[i];
      if (m.t === 'sup_run' && m.trigger === 'manager') { agent.msgs.splice(i, 1); agent.send({ t: 'sup_done', roundId: m.roundId, ok: true, text: '{"action":"none"}' }); }
    }
  }, 20);
  const voice = () => agent.take('sup_run', m => m.trigger === 'voice');

  const { task } = await web.request({ t: 'task_create', title: '结掉已上线的工单', text: '把已上线的工单结掉', projectId: 'mac/p', machineId: 'mac' });
  const sid = task.sessionIds[0];
  await agent.take('run', m => m.sessionId === sid);
  turn(sid, { kind: 'report', status: 'done', text: '结了 6 张' });
  await sleep(300);
  agent.msgs.length = 0;

  // 电脑网页开着事项页、在回复框里打字（内容不上报）；手机 App 锁屏了，停在 Awen 聊天
  web.send({ t: 'task_presence', taskId: task.id, st: { page: { name: 'task', id: task.id }, front: true, device: 'web', typing: { box: 'task-reply', id: sid, taskId: task.id }, ago: 0 } });
  phone.send({ t: 'task_presence', taskId: null, st: { page: { name: 'chat' }, front: false, app: 'locked', device: 'android-app', ago: 60_000 } });
  await sleep(150);
  turn(sid, { kind: 'report', status: 'needs_decision', text: '#1691 要不要接着做到上线？', options: ['接着做', '先停下'] });
  const v1 = await voice();
  const in1 = JSON.parse(v1.prompt);
  assert.ok(Array.isArray(in1.user), '输入里有 user ' + v1.prompt.slice(0, 600));
  const u1 = in1.user.join('\n');
  assert.match(u1, /^用户此刻（\d\d:\d\d 的数据）：/, '写明几点的数据 ' + u1);
  assert.match(u1, /电脑网页：在前台，开着事项「结掉已上线的工单」\[task:[^\]]+\]的页面/, u1);
  assert.match(u1, /正在事项「结掉已上线的工单」里回复工人「[^」]*」的框里打字（\d\d:\d\d 起，还没发出去）/, u1);
  assert.match(u1, /安卓 App：手机锁屏了（\d\d:\d\d 起），停在Awen 聊天/, u1);
  assert.match(u1, /最后一次操作：\d\d:\d\d（电脑网页）/, u1);
  assert.match(u1, /Awen 聊天：/, u1);
  assert.match(u1, /这个事项最新一轮结果 \d\d:\d\d 出来，用户还没打开看过/, '事项结果看没看过 ' + u1);
  assert.ok(in1.here.some(h => /正在这个事项里打字回复/.test(h)), 'here 里有正在打字 ' + JSON.stringify(in1.here));
  agent.send({ t: 'sup_done', roundId: v1.roundId, ok: true, text: '{"title":"#1691 要不要接着做？","text":"它问要不要接着做到上线。"}' });
  console.log('✔ 交给 Awen 的输入里有用户此刻：页面、前台 / 锁屏、在哪打字、最后操作、结果看没看过，写明几点的数据');

  // 打开会话（看过结果）、读完聊天：她看得到“看过了”和几点读的
  web.send({ t: 'mark_read', sessionId: sid });
  const supId = await until(() => web.msgs.findLast(m => m.t === 'supervisor')?.supervisor, 'supervisor');
  web.send({ t: 'sup_read' });
  await sleep(200);
  phone.send({ t: 'sup_send', text: '那个工单的事怎么样了' });
  const sec = await agent.take('sup_run', m => m.role === 'secretary' && m.trigger === 'user');
  assert.match(sec.prompt, /## 用户此刻（\d\d:\d\d 的数据）/, '聊天轮里有用户此刻');
  assert.match(sec.prompt, /安卓 App：手机锁屏了/);
  agent.send({ t: 'sup_done', roundId: sec.roundId, ok: true });
  console.log('✔ 聊天轮里也有用户此刻');

  // 手机断开：记下几点断开的
  phone.ws.close();
  web.ws.close();
  await sleep(300);
  const web2 = await connect('client', login.token);
  await web2.take('state');
  web2.send({ t: 'sup_send', text: '还在吗' });
  const sec2 = await agent.take('sup_run', m => m.role === 'secretary' && m.trigger === 'user');
  assert.match(sec2.prompt, /没有开着的页面（App、网页都没连着）；最近一次是(安卓 App|电脑网页)，\d\d:\d\d 断开的/, '断开后记几点断开 ' + (sec2.prompt.match(/## 用户此刻[\s\S]{0,300}/)?.[0] ?? '（没有用户此刻）'));
  agent.send({ t: 'sup_done', roundId: sec2.roundId, ok: true });
  console.log('✔ 设备都断开后：她看得到最近一次几点断开的');
  void supId;
  clearInterval(autoMgr);
} catch (err) {
  console.error(log.slice(-3000));
  throw err;
} finally {
  relay.kill();
  fs.rmSync(data, { recursive: true, force: true });
}
