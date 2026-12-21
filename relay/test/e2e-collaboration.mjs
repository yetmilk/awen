// node relay/test/e2e-collaboration.mjs relay — 真 relay，模拟电脑和网页，不连接项目或模型。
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
    RELAY_PASSWORD: 'pw123456', RELAY_AGENT_TOKEN: 'agtok-123456', LEAD_BATCH_MS: '40', LEAD_BATCH_MAX_MS: '80' },
});
let log = '', n = 0;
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
const sockets = [];
try {
  await until(() => fetch('http://' + host + '/api/version').catch(() => false), '启动');
  const admin = await post('login', { username: 'admin', password: 'pw123456' });
  const invite = await post('admin/invites', {}, admin);
  const friend = await post('signup', { invite, username: 'friend', password: 'friend-pw-1' });
  const machine = await post('machines', { machineId: 'mac', machineName: 'work' }, friend);
  const [a, b, own, guest] = await Promise.all([connect('agent', 'agtok-123456'), connect('agent', machine), connect('client', admin), connect('client', friend)]);
  sockets.push(a,b,own,guest);
  for (const [agent, name] of [[a, 'host'], [b, 'client']]) {
    agent.send({ t: 'hello', machine: { id: 'mac', name }, running: [],
      projects: [{ id: 'p', name, path: '/private/' + name, isGit: true }],
      features: ['peer_tools_v1', 'report_status', 'worktree'] });
  }
  for (const [web, name] of [[own, 'host'], [guest, 'client']]) {
    const m = await web.take('state', x => x.machines.some(y => y.canCollaborate));
    assert.deepEqual(m.projects.filter(p => !p.chat).map(p => p.name), [name]);
  }
  const offer = { t: 'peer_offer', authorization: 'until_revoked', member: 'friend', machineId: 'mac', model: 'gpt-5.5' };
  await assert.rejects(guest.request(offer), /准确用户名/);
  await assert.rejects(own.request({ ...offer, model: '--help' }), /文字模型/);
  const { id } = await own.request(offer);
  const incoming = (await guest.take('peer_view')).peer.incoming;
  assert.deepEqual(incoming.map(({ id, owner, model, automatic }) => ({ id, owner, model, automatic })), [{ id, owner: 'admin', model: 'gpt-5.5', automatic: true }]); // 另外带着对方电脑名、用不了的原因（ui-peer-member）
  const create = { t: 'task_create', title: '修改按钮', text: '检查按钮', projectId: 'mac/p', machineId: 'mac', peerId: id, model: 'opus' };
  await assert.rejects(own.request(create), /邀请失效/);
  const { task } = await guest.request(create);
  const sessionId = task.sessionIds[0];
  const ev = event => b.send({ t: 'event', sessionId, event });
  const decide = (id, allow = true) => ({ t: 'peer_decide', id, allow });
  async function begin() {
    const prep = await b.take('peer_prepare');
    assert.equal(prep.sessionId, sessionId);
    assert.equal(prep.projectId, 'p');
    ev({ kind: 'status', state: 'running' });
    assert.ok(!a.msgs.some(m => m.t === 'peer_model'));
    b.send({ t: 'peer_ready', turn: prep.turn });
    b.send({ t: 'peer_ready', turn: prep.turn });
    const model = await a.take('peer_model');
    const x = await own.take('peer_view', m => m.peer.turns.some(t => t.id === prep.turn));
    assert.equal(x.peer.turns[0].running, true);
    assert.equal(x.peer.turns[0].prompt, undefined);
    await assert.rejects(guest.request(decide(prep.turn)), /无权/);
    assert.equal(model.model, 'gpt-5.5');
    assert.equal(model.turn, prep.turn);
    assert.ok(!JSON.stringify(model).includes('/private/') && !model.sessionId);
    return model;
  }
  const { turn, prompt } = await begin();
  assert.equal(prompt, '检查按钮');
  await assert.rejects(own.request(decide(turn)), /已处理/);
  const read = { t: 'peer_call', turn, call: 'r', tool: 'read_file', args: { path: 'foo' } };
  b.send({ ...read, call: 'spoof' });
  a.send({ ...read, sessionId: 'forged', projectId: 'forged' });
  assert.deepEqual(await b.take('peer_call'), read);
  const reply = { t: 'peer_reply', turn, call: 'r', text: 'green', error: false };
  a.send({ ...reply, text: 'spoof' });
  b.send(reply);
  assert.deepEqual(await a.take('peer_reply'), reply);
  for (const tool of ['apply_patch','run_test']) {
    const args = tool === 'apply_patch' ? { path:'foo', before:'green', after:'red' } : {};
    const call = { t: 'peer_call', tool, args, turn, call: tool.replace('_', '-') };
    a.send(call);
    const m = await guest.take('peer_view', m => m.peer.reviews.length);
    const review = m.peer.reviews[0];
    assert.deepEqual(review.args, args);
    assert.equal(review.sessionId, sessionId);
    assert.ok(!b.msgs.some(x => x.t === 'peer_call'));
    await assert.rejects(own.request(decide(review.id)), /无权/);
    await guest.request(decide(review.id, tool === 'apply_patch'));
    await assert.rejects(guest.request(decide(review.id)), /无权/);
    if (tool === 'apply_patch') {
      assert.deepEqual(await b.take('peer_call'), call);
      b.send({ ...reply, call: call.call, text: 'ok' });
    }
    assert.equal((await a.take('peer_reply')).error, tool !== 'apply_patch');
  }
  a.send({ t: 'peer_end', turn, text: '已更新' });
  assert.equal((await b.take('peer_end')).text, '已更新');
  ev({ kind: 'text', text: '已更新' });
  ev({ kind: 'status', state: 'idle' });
  await guest.take('session', x => x.session.id === sessionId && x.session.state === 'idle' && x.session.lastSeq > 2);
  guest.send({ t: 'send', text: '再检查一下', sessionId });
  const again = await begin();
  assert.notEqual(again.turn, turn);
  assert.match(again.prompt, /已更新/);
  await own.request({ t: 'peer_revoke', id });
  await a.take('peer_cancel', m => m.turn === again.turn);
  assert.equal((await b.take('peer_end')).error, true);
  a.send({ ...read, turn: again.turn });
  ev({ kind: 'status', state: 'error' });
  await assert.rejects(guest.request(create), /邀请失效/);
  assert.ok(![...a.msgs, ...b.msgs].some(m => ['run','peer_call','peer_model','sup_run'].includes(m.t)));
  console.log('✔ 两账号同名电脑隔离、一次授权连续两轮、重复就绪不重发、工具审批与拒绝、历史、撤销和禁止降级');
} finally {
  for (const s of sockets) s.ws.close();
  await stop();
  fs.rmSync(data, { recursive: true, force: true });
}
