// node relay/test/e2e-awen-unclear.mjs relay — 事项执行 AI 停下没说清楚（unreported）归 Awen：不推手机、不进“待你处理”，
// 看板“等 Awen”，她没接上 / 回不动走补叫（ball.ts）；真要你处理的她用 ask_user 登记。普通会话照旧进“等你”（12-21 推送收口后会话等你不再推送）。
// 真 relay，模拟电脑、网页和手机；Awen 的判断由测试代替模型回答。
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
const data = fs.mkdtempSync(path.join(os.tmpdir(), 'awen-unclear-'));
const versionFile = path.join(data, 'VERSION');
fs.writeFileSync(versionFile, JSON.stringify({ commit: 'b'.repeat(40) }));
const relay = spawn(process.execPath, ['--import', 'tsx', 'src/server.ts'], {
  cwd: process.argv[2] || 'relay', stdio: ['ignore', 'pipe', 'pipe'],
  env: { ...process.env, ERRAND_VERSION_FILE: versionFile, AWEN_DIRECT_TASKS: 'on', AUTO_UPDATE_AGENTS: '0', WAIT_WAKE_TICK_MS: '100', WAIT_WAKE_MS: '600000', AWEN_PATROL_MS: '400', AWEN_PATROL_STOPPED_MS: '300', AWEN_MINUTE_MS: '60', AWEN_PATROL_FRESH_MS: '300', AWEN_RETRY_MS: '100', AWEN_REWAKE_MS: '1200', AWEN_FALLBACK_MS: '600000', AWEN_FOLLOW_TICK_MS: '200',
    PORT: String(port), DATA_DIR: data, RELAY_SECRET: 'x'.repeat(40), RELAY_PASSWORD: 'pw123456', RELAY_AGENT_TOKEN: 'agtok-123456', PUSH_WS_QUERY_TOKEN: '1' },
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
    'work_progress', 'manager', 'ruledoc', 'manager_claim', 'ship_direct', 'self_update', 'restart', 'restart_now', 'update_restart'];
  const agent = await connect('agent', 'agtok-123456');
  agent.send({ t: 'hello', machine: { id: 'mac', name: 'Mac' }, running: [], bootAt: 1000,
    projects: [{ id: 'p', name: 'proj', path: data, isGit: true, errand: true }], features,
    version: { commit: 'd'.repeat(40), originMain: 'd'.repeat(40), fetchedAt: Date.now(), behind: 0, ahead: 0 } });
  const login = await (await fetch('http://' + host + '/api/login', { method: 'POST',
    headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: 'admin', password: 'pw123456' }) })).json();
  const web = await connect('client', login.token);
  await web.take('state');
  // 手机：收推送
  const dev = await (await fetch('http://' + host + '/api/push/devices', { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${login.token}` },
    body: JSON.stringify({ deviceId: 'test-phone-1', platform: 'android' }) })).json();
  const pushes = [];
  const pws = new WebSocket(`ws://${host}/push-ws?token=${dev.token}`);
  pws.onmessage = e => { const m = JSON.parse(e.data); if (m.t === 'push') { pushes.push(m); pws.send(JSON.stringify({ t: 'ack', id: m.id })); } };
  await new Promise((r, j) => { pws.onerror = pws.onclose = e => j(Error('手机连不上 ' + JSON.stringify(dev) + ' ' + (e.code ?? ''))); pws.onopen = () => { pws.send(JSON.stringify({ t: 'hello', deviceId: 'test-phone-1', platform: 'android', appVersion: 'test', features: ['clear', 'level'] })); r(); }; });

  const state = id => web.msgs.findLast(m => m.t === 'tasks')?.tasks.find(t => t.id === id);
  const sess = id => web.msgs.findLast(m => (m.t === 'session' && m.session?.id === id))?.session;
  const uasks = () => web.msgs.findLast(m => m.t === 'uasks')?.asks ?? [];
  const ev = (sessionId, event) => agent.send({ t: 'event', sessionId, event });
  const sup = () => agent.take('sup_run', m => m.trigger === 'manager');
  const answer = (r, obj) => agent.send({ t: 'sup_done', roundId: r.roundId, ok: true, text: JSON.stringify(obj) });
  const detailOf = r => JSON.parse(r.prompt).detail ?? '';
  await web.request({ t: 'mem_set', text: '# 通用\n- 先说结论\n\n# 项目：proj\n- 默认终点：上线\n' });

  const { task } = await web.request({ t: 'task_create', title: '跑 subagent 的事项', text: '用 subagent 查一下，做完上线', projectId: 'mac/p', machineId: 'mac' });
  const sid = task.sessionIds[0];
  await agent.take('run', m => m.sessionId === sid);
  // 执行 AI 这一轮停下、没调用状态声明（像 #390 subagent 期间那样）
  ev(sid, { kind: 'status', state: 'running' });
  ev(sid, { kind: 'text', text: 'subagent 还在跑，我先停一下' });
  ev(sid, { kind: 'status', state: 'idle' });
  const w1 = await sup();
  assert.equal(sess(sid)?.pending?.kind, 'unreported');
  answer(w1, { action: 'none', reason: '等 subagent 跑完再看' });
  await until(() => state(task.id)?.board?.on === 'awen', '看板写等 Awen');
  assert.match(state(task.id).board.text, /^等 Awen 看下一步/);
  await sleep(600);
  assert.ok(!pushes.some(p => p.tag === 's:' + sid), '事项的没说清楚不推送到手机 ' + JSON.stringify(pushes));
  assert.equal(uasks().length, 0, '也不进待你处理');
  console.log('✔ 执行 AI 没说清楚：先叫 Awen；她回“不动”时不推送、不进待你处理，看板写“等 Awen”');

  // 补叫：她回不动、球在她手里，过一阵系统再叫她
  const w2 = await sup();
  assert.match(detailOf(w2), /看了没动（当时：等 subagent 跑完再看）/, '补叫 ' + detailOf(w2));
  // 这次她觉得要你拍板：用 ask_user 登记（和 list_asks 一致）
  answer(w2, { action: 'none', user_ask: { id: 'sub-1', kind: 'decision', title: 'subagent 查完了，要不要按 B 方案改', options: ['按 B 改', '先不改'] } });
  const ua = await until(() => uasks().find(a => a.id === 'sub-1'), 'Awen 登记的待你处理');
  assert.equal(ua.taskId, task.id);
  assert.ok(!pushes.some(p => p.tag === 's:' + sid), '会话本身仍不推送');
  console.log('✔ 补叫到她，她判断要你拍板时用 ask_user 登记进“待你处理”（会话的没说清楚本身不推送）');

  // Awen 这次叫不醒 / 判断没完成：照样不推给你，补叫她
  ev(sid, { kind: 'status', state: 'running' });
  ev(sid, { kind: 'text', text: '又停了' });
  ev(sid, { kind: 'status', state: 'idle' });
  const w3 = await until(() => { const i = agent.msgs.findLastIndex(m => m.t === 'sup_run' && m.trigger === 'manager' && /又停了/.test(m.prompt)); return i >= 0 && agent.msgs.splice(i, 1)[0]; }, '再停叫她');
  agent.send({ t: 'sup_done', roundId: w3.roundId, ok: false, error: '断线' });
  const w4 = await until(() => { const i = agent.msgs.findIndex(m => m.t === 'sup_run' && m.trigger === 'manager' && /上次判断没完成|巡查发现：等 Awen 看下一步/.test(detailOf(m))); return i >= 0 && agent.msgs.splice(i, 1)[0]; }, '没判断成后再叫她（补叫或巡查）')
    ;
  assert.ok(!pushes.some(p => p.tag === 's:' + sid), '叫不醒也不推送');
  // 她让它接着做：没说清楚那条清掉
  answer(w4, { action: 'continue', text: '接着把结果用 report_status 报一下', reason: '它没说清楚' });
  await agent.take('run', m => m.sessionId === sid);
  await until(() => !sess(sid)?.pending, '推它以后待处理清掉');
  console.log('✔ 判断没完成：不推送，补叫她；她推执行 AI 后“没说清楚”清掉');

  // 不属于事项的普通会话：照旧进“等你”；推送收口（pushpolicy.ts）后不再推到手机
  const cs = await web.request({ t: 'create_session', projectId: 'mac/p', text: '整理一下日志' });
  const W = cs.session.id;
  await agent.take('run', m => m.sessionId === W);
  ev(W, { kind: 'status', state: 'running' });
  ev(W, { kind: 'status', state: 'idle' });
  await until(() => sess(W)?.pending?.kind === 'unreported', '普通会话进“等你”');
  await sleep(800);
  assert.ok(!pushes.some(p => p.tag === 's:' + W), '会话等你不再推送 ' + JSON.stringify(pushes));
  console.log('✔ 不属于事项的普通会话没说清楚：照旧进“等你”，但不推送（推送收口）');
} finally {
  relay.kill();
  fs.rmSync(data, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }); // relay 退出前还在写，多试几次，不然会盖住真正的结果
}
