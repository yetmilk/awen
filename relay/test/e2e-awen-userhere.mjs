// node relay/test/e2e-awen-userhere.mjs relay — 你本人正在事项里处理时，Awen 看得到这个事实、自己判断不再在聊天里找你
// （你 12-18 说的 261 号事项：你在事项页里正回答执行 AI，退出来发现 Awen 又在聊天里问同一件事）。
// 1. 你开着事项页、刚在里面说过话：交给她的输入里有 here（开着页面 + 你的原话），她说不用发就不发（哪怕是要你拍板的问题）；
// 2. 你不在事项里：没有 here，要你拍板的照旧一定发（她说 skip 也发）；
// 3. 等她说的时候你已经在事项里回答了：旧问题不再发到聊天里；
// 4. 事项页里聊天轮的事项列表、开着事项页时不推手机通知（只核对不推）。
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
const data = fs.mkdtempSync(path.join(os.tmpdir(), 'awen-userhere-'));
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
  const phone = await connect('client', login.token); // 另一台设备开着 Awen 聊天（261 那次就是这样：提醒马上发了）
  await web.take('state');
  await phone.take('state');
  phone.send({ t: 'sup_presence', present: true });
  const ev = (sessionId, event) => agent.send({ t: 'event', sessionId, event });
  const turn = (sid, event) => { ev(sid, { kind: 'status', state: 'running' }); ev(sid, event); ev(sid, { kind: 'status', state: 'idle' }); };
  await web.request({ t: 'mem_set', text: '# 通用\n- 先说结论\n\n# 项目：proj\n- 默认终点：上线\n' });
  const supMsgs = () => phone.msgs.filter(m => m.t === 'events').flatMap(m => m.events).filter(e => e.kind === 'sup_msg');
  const asksFor = sid => supMsgs().filter(e => (e.cards ?? []).includes(sid) || (e.taskCards ?? []).length && e.needsYou);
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

  // 1. 你开着事项页，在里面直接问执行 AI；它回头问你要不要接着做
  web.send({ t: 'task_presence', taskId: task.id });
  await sleep(100);
  web.send({ t: 'send', sessionId: sid, text: '1691 这个单子是啥？你直接开始做我不太放心' });
  await agent.take('run', m => m.sessionId === sid && /1691/.test(JSON.stringify(m)));
  turn(sid, { kind: 'report', status: 'needs_decision', text: '#1691 讲清楚了，要不要接着做到上线？', options: ['接着做到上线', '做完先给我看', '先停下'] });
  const v1 = await voice();
  const in1 = JSON.parse(v1.prompt);
  assert.ok(Array.isArray(in1.here), '输入里有 here ' + v1.prompt.slice(0, 400));
  assert.ok(in1.here.some(h => /正开着这个事项的页面/.test(h)), '开着页面 ' + JSON.stringify(in1.here));
  assert.ok(in1.here.some(h => /1691 这个单子是啥/.test(h)), '你在事项里的原话 ' + JSON.stringify(in1.here));
  agent.send({ t: 'sup_done', roundId: v1.roundId, ok: true, text: '{"skip":true}' });
  await sleep(600);
  assert.equal(asksFor(sid).length, 0, '她看你在事项里自己处理，说不用发：聊天里没有这条 ' + JSON.stringify(supMsgs().map(e => e.title)));
  console.log('✔ 你正在事项里处理：她拿到 here（开着页面 + 你的原话），说不用发就不发');

  // 事项页里的问题还在（你回答了才清）；回答以后待处理清掉
  web.send({ t: 'send', sessionId: sid, text: '做完先给我看' });
  await agent.take('run', m => m.sessionId === sid && /做完先给我看/.test(JSON.stringify(m)));
  const sess = () => web.msgs.findLast(m => m.t === 'session' && m.session.id === sid)?.session;
  await until(() => sess() && !sess().pending, '回答后待处理清掉');
  turn(sid, { kind: 'report', status: 'waiting', text: '按做完先给我看走', waitingFor: '等执行 AI 写完' });
  console.log('✔ 你在事项里回答后，待你回答的状态马上清掉');

  // 2. 你离开了事项页，也过了“最近”：没有 here，要你拍板的照旧一定发（她说 skip 也发）
  web.send({ t: 'task_presence', taskId: null });
  await sleep(1700);
  agent.msgs.length = 0;
  turn(sid, { kind: 'report', status: 'needs_decision', text: '#1216 要不要一起打回？', options: ['打回', '不动'] });
  const v2 = await voice();
  const in2 = JSON.parse(v2.prompt);
  assert.equal(in2.here, undefined, '不在事项里：没有 here');
  agent.send({ t: 'sup_done', roundId: v2.roundId, ok: true, text: '{"skip":true}' });
  await until(() => supMsgs().some(e => /1216/.test(e.text) && e.needsYou), '不在事项里，要你拍板的照发');
  console.log('✔ 你不在事项里：要你拍板的照旧一定发到聊天里');

  // 3. 等她说的这会儿你已经在事项里回答了：旧问题不再发到聊天里
  web.send({ t: 'send', sessionId: sid, text: '打回' });
  await agent.take('run', m => m.sessionId === sid && /打回/.test(JSON.stringify(m)));
  turn(sid, { kind: 'report', status: 'done', text: '打回了' });
  await sleep(1700);
  agent.msgs.length = 0;
  turn(sid, { kind: 'report', status: 'needs_decision', text: '#1350 要不要顺手也做？', options: ['做', '不做'] });
  const v3 = await voice();
  web.send({ t: 'send', sessionId: sid, text: '不做' }); // 她还没说完，你在事项里先答了
  await agent.take('run', m => m.sessionId === sid && /不做/.test(JSON.stringify(m)));
  agent.send({ t: 'sup_done', roundId: v3.roundId, ok: true, text: '{"title":"#1350 要不要顺手做？","text":"它问要不要顺手做 #1350。"}' });
  await sleep(600);
  assert.ok(!supMsgs().some(e => /1350/.test(e.text)), '你已经答了：旧问题不发 ' + JSON.stringify(supMsgs().map(e => e.title)));
  console.log('✔ 等她说的时候你已经在事项里答了：旧问题不再发');

  // 4. 聊天轮里的事项列表也带着这个事实
  web.send({ t: 'task_presence', taskId: task.id });
  await sleep(100);
  phone.send({ t: 'sup_send', text: '那个工单的事怎么样了' });
  const sec = await agent.take('sup_run', m => m.role === 'secretary' && m.trigger === 'user');
  assert.match(sec.prompt, /用户本人现在正开着这个事项的页面/, '聊天轮的事项列表里有 here');
  agent.send({ t: 'sup_done', roundId: sec.roundId, ok: true });
  console.log('✔ 聊天轮的事项列表里也看得到你正开着这个事项');
  clearInterval(autoMgr);
} catch (err) {
  console.error(log.slice(-3000));
  throw err;
} finally {
  relay.kill();
  fs.rmSync(data, { recursive: true, force: true });
}
