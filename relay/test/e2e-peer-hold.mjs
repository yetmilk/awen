// 借用的一轮遇到短暂断线不停：两边各断几秒、换连接、断着时做完；电脑端重启照旧另开一轮。
// 真 relay + 模拟电脑和网页，不跑模型。用法：node relay/test/e2e-peer-hold.mjs relay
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
const data = fs.mkdtempSync(path.join(os.tmpdir(), 'collab-'));
const start = () => spawn(process.execPath, ['--import', 'tsx', 'src/server.ts'], {
  cwd: process.argv[2] || 'relay', stdio: ['ignore', 'pipe', 'pipe'],
  env: { ...process.env, AWEN_DIRECT_TASKS: 'on', PORT: String(port), DATA_DIR: data, RELAY_SECRET: 'x'.repeat(40),
    RELAY_PASSWORD: 'pw123456', RELAY_AGENT_TOKEN: 'agtok-123456', AUTO_RESUME_RESTART_MS: '200', AUTO_RESUME_TICK_MS: '100', MACHINE_DROP_GRACE_MS: '1200', LEAD_BATCH_MS: '40', LEAD_BATCH_MAX_MS: '80' },
});
let log = '', n = 0;
let relay = start();
async function stop() {
  if (relay.exitCode != null || relay.signalCode) return;
  const exited = new Promise(resolve => relay.once('exit', resolve));
  relay.kill();
  await exited;
}
const tap = () => { for (const stream of [relay.stdout, relay.stderr]) stream.on('data', chunk => log += chunk); };
tap();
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
    if (role === 'agent' && m.reqId && m.t !== 'sup_reply') {
      send({ t: 'reply', reqId: m.reqId, ok: m.t !== 'git', error: '主目录有没提交的改动', data: {} });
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

async function post(route, data, token) {
  const res = await fetch('http://' + host + '/api/' + route, { method: 'POST',
    headers: { 'content-type': 'application/json', ...(token ? { authorization: 'Bearer ' + token } : {}) },
    body: JSON.stringify(data) });
  const body = await res.json();
  assert.equal(res.status, 200, JSON.stringify(body));
  return body.token;
}
const up = () => until(() => fetch('http://' + host + '/api/version').catch(() => false), '启动', 1500);
let a, b, own, guest, sessionId;
try {
  await up();
  const admin = await post('login', { username: 'admin', password: 'pw123456' });
  const invite = await post('admin/invites', {}, admin);
  const friend = await post('signup', { invite, username: 'friend', password: 'friend-pw-1' });
  const machine = await post('machines', { machineId: 'mac', machineName: 'work' }, friend);
  const lend = await post('machines', { machineId: 'mac', machineName: 'lend' }, admin); // 正式配对的令牌：服务器重启后要等它连上才认得出
  const hello = async (token, name, peerTurns = [], running = []) => {
    const x = await connect('agent', token);
    x.send({ t: 'hello', machine: { id: 'mac', name }, running, peerTurns, projects: [{ id: 'p', name, path: '/private/' + name, isGit: true }],
      features: ['peer_tools_v1', 'peer_hold_v1', 'report_status', 'worktree'] });
    return x;
  };
  const lender = t => hello(lend, 'host', t), borrower = (t, r) => hello(machine, 'client', t, r);
  const web = async () => { const x = await connect('client', friend); return x; };
  const ev = event => b.send({ t: 'event', sessionId, event });
  /** 走到模型电脑开始跑，返回发给模型的内容 */
  const begin = async () => {
    const prep = await b.take('peer_prepare');
    ev({ kind: 'status', state: 'running' });
    b.send({ t: 'peer_ready', turn: prep.turn });
    return a.take('peer_model');
  };

  a = await lender(); b = await borrower(); guest = await web();
  own = await connect('client', admin);
  await sleep(200);
  const { id } = await own.request({ t: 'peer_offer', authorization: 'until_revoked', member: 'friend', machineId: 'mac', model: 'gpt-5.5' });
  const { task } = await guest.request({ t: 'task_create', title: '修改按钮', text: '把按钮改成绿色', projectId: 'mac/p', machineId: 'mac', peerId: id, model: 'opus' });
  sessionId = task.sessionIds[0];
  const { turn } = await begin();
  const read = call => a.send({ t: 'peer_call', turn, call, tool: 'read_file', args: { path: call } });
  const none = async (x, t, why) => { await sleep(500); assert.ok(!x.msgs.some(m => m.t === t), why); };
  const events = () => fs.readFileSync(path.join(data, 'events', sessionId + '.jsonl'), 'utf8');

  // 1. 发起方断一下：不取消；断着时模型发的调用连回来补到，丢了的调用也补到
  read('one');
  await b.take('peer_call');
  b.ws.close();
  await sleep(200);
  read('two');
  await none(a, 'peer_cancel', '发起方断一下就取消了');
  b = await borrower([turn], [sessionId]);
  b.send({ t: 'synced' });
  assert.deepEqual((await b.take('peer_held')).turns, [turn]);
  await b.take('peer_call', m => m.call === 'one'); await b.take('peer_call', m => m.call === 'two');
  for (const call of ['one', 'two']) { b.send({ t: 'peer_reply', turn, call, text: '内容' + call }); await a.take('peer_reply', m => m.call === call); }
  console.log('✔ 发起方断几秒：同一轮接着跑，调用补发');

  // 2. 出借方断一下：断着时到的结果，重发调用就补给它，不再让发起方执行一遍
  read('three');
  await b.take('peer_call', m => m.call === 'three');
  a.ws.close();
  await sleep(200);
  b.send({ t: 'peer_reply', turn, call: 'three', text: '内容three' });
  await none(b, 'peer_end', '出借方断一下就结束了');
  a = await lender([turn]);
  await a.take('peer_held');
  read('three');
  assert.equal((await a.take('peer_reply', m => m.call === 'three')).text, '内容three');
  await none(b, 'peer_call', '重复执行了');
  console.log('✔ 出借方断几秒：结果补给它，不重复执行');

  // 3. 新连接先到、旧连接还没断（网络切换）：一样接上
  const old = b;
  b = await borrower([turn], [sessionId]);
  b.send({ t: 'synced' });
  await b.take('peer_held');
  old.ws.close();
  await none(a, 'peer_cancel', '换连接就取消了');
  assert.match(events(), /"running"/);
  assert.ok(!/断开/.test(events()), '事项里不该出现断线报错');
  console.log('✔ 换了新连接：接着跑，事项里没有报错');

  // 4. 模型跑完时发起方断着：连回来拿到结果
  b.ws.close();
  await sleep(200);
  a.send({ t: 'peer_end', turn, text: '好了' });
  await sleep(200);
  b = await borrower([turn], [sessionId]);
  b.send({ t: 'synced' });
  assert.equal((await b.take('peer_end')).text, '好了');
  ev({ kind: 'text', text: '好了' }); ev({ kind: 'status', state: 'idle' });
  await none(b, 'peer_prepare', '做完了又重跑');
  console.log('✔ 断着时做完的：结果补到，不重跑');

  // 5. 电脑端进程换了 / 说了要走：照旧算断线，自动另开一轮
  guest.send({ t: 'send', text: '再来', sessionId });
  const next = await begin();
  b.send({ t: 'bye', reason: '更新' });
  b.ws.close();
  await a.take('peer_cancel', m => m.turn === next.turn);
  b = await borrower();
  b.send({ t: 'synced' });
  assert.notEqual((await begin()).turn, next.turn);
  console.log('✔ 电脑端重启：照旧另开一轮接着做');

  // 6. 断着时做完、断得久到已经标成打断：连回来照样按做完算，不重跑
  const last = events().trim().split('\n').length;
  guest.send({ t: 'stop', sessionId });
  ev({ kind: 'status', state: 'stopped' });
  await sleep(300);
  guest.send({ t: 'send', text: '第三件', sessionId });
  let m = await begin();
  b.ws.close();
  await sleep(200);
  a.send({ t: 'peer_end', turn: m.turn, text: '第三件好了' });
  await until(() => events().trim().split('\n').slice(last).some(l => /断开连接，任务已中断/.test(l)), '标成打断');
  b = await borrower([m.turn], [sessionId]);
  b.send({ t: 'synced' });
  assert.equal((await b.take('peer_end')).text, '第三件好了');
  ev({ kind: 'text', text: '第三件好了' }); ev({ kind: 'status', state: 'idle' });
  await sleep(1000);
  await none(b, 'peer_prepare', '标成打断后做完的又重跑');
  console.log('✔ 断得久、断着时做完的：按做完算，不重跑');

  // 7. 这一轮已经不算数、电脑上还在收尾：新发的话等它收完再发，不被旧状态停掉
  guest.send({ t: 'send', text: '第四件', sessionId });
  m = await begin();
  b.send({ t: 'bye', reason: '断' }); // 服务器马上算断线；电脑端却还报着在跑
  b.ws.close();
  await a.take('peer_cancel', x => x.turn === m.turn);
  b = await borrower([m.turn], [sessionId]);
  b.send({ t: 'synced' });
  assert.ok(!(await b.take('peer_held')).turns.includes(m.turn));
  guest.send({ t: 'send', text: '第五件', sessionId });
  await none(b, 'peer_prepare', '旧一轮没收完就发了新的');
  ev({ kind: 'status', state: 'error' });
  m = await begin();
  assert.match(m.prompt, /第五件/);
  await sleep(500);
  assert.ok(!a.msgs.some(x => x.t === 'peer_cancel' && x.turn === m.turn), '新一轮被旧状态停掉了');
  console.log('✔ 旧一轮收完尾才发新的，不误停');
} finally {
  for (const s of [a, b, own, guest]) s?.ws.close();
  await stop();
  fs.rmSync(data, { recursive: true, force: true });
}
