// 借用的会话断线后自动接着跑：重启服务器、出借方电脑重启、发起方电脑断网；停止和逐轮确认的不续。
// 真 relay（真的杀掉重启）+ 模拟电脑和网页，不跑模型。用法：node relay/test/e2e-peer-resume.mjs relay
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
    RELAY_PASSWORD: 'pw123456', RELAY_AGENT_TOKEN: 'agtok-123456', AUTO_RESUME_RESTART_MS: '200', AUTO_RESUME_TICK_MS: '100', LEAD_BATCH_MS: '40', LEAD_BATCH_MAX_MS: '80' },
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
const up = () => until(() => fetch('http://' + host + '/api/version').catch(() => false), '启动');
let a, b, own, guest, sessionId;
try {
  await up();
  const admin = await post('login', { username: 'admin', password: 'pw123456' });
  const invite = await post('admin/invites', {}, admin);
  const friend = await post('signup', { invite, username: 'friend', password: 'friend-pw-1' });
  const machine = await post('machines', { machineId: 'mac', machineName: 'work' }, friend);
  const lend = await post('machines', { machineId: 'mac', machineName: 'lend' }, admin); // 正式配对的令牌：服务器重启后要等它连上才认得出
  const hello = async (token, name) => {
    const x = await connect('agent', token);
    x.send({ t: 'hello', machine: { id: 'mac', name }, running: [], projects: [{ id: 'p', name, path: '/private/' + name, isGit: true }],
      features: ['peer_tools_v1', 'report_status', 'worktree'] });
    return x;
  };
  const lender = () => hello(lend, 'host'), borrower = () => hello(machine, 'client');
  const web = async () => { const x = await connect('client', friend); return x; };
  const ev = event => b.send({ t: 'event', sessionId, event });
  /** 走到模型电脑开始跑，返回发给模型的内容 */
  const begin = async () => {
    const prep = await b.take('peer_prepare');
    ev({ kind: 'status', state: 'running' });
    b.send({ t: 'peer_ready', turn: prep.turn });
    return a.take('peer_model');
  };
  const quiet = async (ms, why) => { await sleep(ms); assert.ok(!b.msgs.some(m => m.t === 'peer_prepare'), why); };
  /** 发起方电脑端断线后报的（新版报 error，老版报 stopped） */
  const report = st => { ev({ kind: 'error', message: '你的电脑与服务器连接断开了，本轮协作已中断。已经改的文件都在你项目里，不会丢；网络恢复后发一句“继续”可接着做。' }); ev({ kind: 'status', state: st }); };

  a = await lender(); b = await borrower(); guest = await web();
  own = await connect('client', admin);
  await sleep(200);
  const { id } = await own.request({ t: 'peer_offer', authorization: 'until_revoked', member: 'friend', machineId: 'mac', model: 'gpt-5.5' });
  const { task } = await guest.request({ t: 'task_create', title: '修改按钮', text: '把按钮改成绿色', projectId: 'mac/p', machineId: 'mac', peerId: id, model: 'opus' });
  sessionId = task.sessionIds[0];
  assert.match((await begin()).prompt, /把按钮改成绿色/);
  ev({ kind: 'text', text: '已经改了首页那个' });
  await sleep(1500); // 会话落盘

  // 1. 部署重启服务器：发起方先连回来，出借方晚一点；老电脑端报 stopped 也要续
  await stop();
  relay = start(); tap();
  await up();
  b = await borrower(); guest = await web(); own = await connect('client', admin);
  report('stopped');
  b.send({ t: 'synced' });
  await quiet(1200, '出借方还没连上就发了');
  a = await lender();
  let m = await begin();
  assert.match(m.prompt, /把按钮改成绿色/);
  assert.match(m.prompt, /已经改了首页那个/);
  console.log('✔ 服务器重启：两边都连回来后自动接着跑，带着原要求和进度');

  // 2. 出借方电脑重启
  a.ws.close();
  assert.match((await b.take('peer_end')).text, /对方电脑断开了/);
  ev({ kind: 'error', message: '协作停下了：对方电脑断开了。' }); ev({ kind: 'status', state: 'error' });
  await quiet(800, '出借方不在线就发了');
  a = await lender();
  m = await begin();
  assert.match(m.prompt, /把按钮改成绿色/);
  console.log('✔ 出借方电脑重启：连回来后自动接着跑');

  // 3. 断线时排着一条用户的话：等对方连回来再发，不丢
  guest.send({ t: 'send', text: '顺便把字号调大', sessionId });
  await sleep(200);
  a.ws.close();
  await b.take('peer_end');
  ev({ kind: 'error', message: '协作停下了：对方电脑断开了。' }); ev({ kind: 'status', state: 'error' });
  await quiet(800, '排队的话在对方离线时就发了');
  a = await lender();
  m = await begin();
  assert.match(m.prompt, /顺便把字号调大$/);
  assert.match(m.prompt, /把按钮改成绿色/);
  console.log('✔ 断线时排着的话：对方连回来再发');

  // 4. 发起方电脑断网
  b.ws.close();
  await a.take('peer_cancel');
  await sleep(500);
  b = await borrower();
  report('stopped');
  b.send({ t: 'synced' });
  m = await begin();
  assert.match(m.prompt, /顺便把字号调大/);
  console.log('✔ 发起方电脑断网：连回来后自动接着跑');

  // 5. 额度用完不续
  a.send({ t: 'peer_end', turn: m.turn, error: true, text: '对方的 Claude 额度或请求频率到上限了' });
  await b.take('peer_end');
  ev({ kind: 'error', message: '对方的 Claude 额度或请求频率到上限了' }); ev({ kind: 'status', state: 'error' });
  await quiet(1000, '额度用完也续了');
  // 6. 用户停的不续：停下后再断线、重连也不续
  guest.send({ t: 'send', text: '继续', sessionId });
  await begin();
  guest.send({ t: 'stop', sessionId });
  await a.take('peer_cancel');
  ev({ kind: 'error', message: '本轮协作已停止' }); ev({ kind: 'status', state: 'stopped' });
  a.ws.close();
  await sleep(300);
  a = await lender();
  await quiet(1000, '用户停的也续了');
  // 6b. 点了停止、还没停干净服务器就重启了：也不续（老电脑端会报成断线）
  guest.send({ t: 'send', text: '再试试', sessionId });
  await begin();
  guest.send({ t: 'stop', sessionId });
  await a.take('peer_cancel');
  await sleep(1500);
  await stop();
  relay = start(); tap();
  await up();
  b = await borrower(); guest = await web(); own = await connect('client', admin);
  report('stopped');
  b.send({ t: 'synced' });
  a = await lender();
  await quiet(1200, '停止途中服务器重启也续了');
  // 6c. 等对方连回来时又发了一句：排着，连上再发，不报错
  guest.send({ t: 'send', text: '再来', sessionId });
  await begin();
  a.ws.close();
  await b.take('peer_end');
  ev({ kind: 'error', message: '协作停下了：对方电脑断开了。' }); ev({ kind: 'status', state: 'error' });
  await sleep(300);
  guest.send({ t: 'send', text: '背景也换掉', sessionId });
  await quiet(600, '对方离线时就发了');
  a = await lender();
  assert.match((m = await begin()).prompt, /背景也换掉$/);
  a.send({ t: 'peer_end', turn: m.turn, text: '好了' });
  await b.take('peer_end');
  ev({ kind: 'text', text: '好了' }); ev({ kind: 'status', state: 'idle' });
  console.log('✔ 停止途中重启不续；等对方时新发的话连上再发');
  // 7. 断线后取消自动继续 / 授权撤销：不续
  guest.send({ t: 'send', text: '再来', sessionId });
  await begin();
  a.ws.close();
  await b.take('peer_end');
  ev({ kind: 'error', message: '协作停下了：对方电脑断开了。' }); ev({ kind: 'status', state: 'error' });
  await sleep(300);
  await own.request({ t: 'peer_revoke', id });
  a = await lender();
  await quiet(1000, '授权撤销了还续');
  console.log('✔ 额度用完、用户停的、授权撤销：都不自动续');
} finally {
  for (const s of [a, b, own, guest]) s?.ws.close();
  await stop();
  fs.rmSync(data, { recursive: true, force: true });
}
