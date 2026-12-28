// node relay/test/e2e-ask-dedup.mjs relay — 同一事项在“待你处理”只留一张卡（relay/src/askdedup.ts，12-20 #311）：
// 汇报后 Awen 决定找你：事项上记“在等你”，她写的没原件的卡片不另挂；她没原件的卡片按事项固定 id（再挂是更新）；
// 你在事项页直接回复：事项自己的、Awen 挂的一起清，执行 AI 登记的授权码这类有时效的留着。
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
const data = fs.mkdtempSync(path.join(os.tmpdir(), 'ask-dedup-'));
const versionFile = path.join(data, 'VERSION');
fs.writeFileSync(versionFile, JSON.stringify({ commit: 'b'.repeat(40) }));
const relay = spawn(process.execPath, ['--import', 'tsx', 'src/server.ts'], {
  cwd: process.argv[2] || 'relay', stdio: ['ignore', 'pipe', 'pipe'],
  env: { ...process.env, ERRAND_VERSION_FILE: versionFile, AWEN_DIRECT_TASKS: 'on', AUTO_UPDATE_AGENTS: '0', WAIT_WAKE_TICK_MS: '100', WAIT_WAKE_MS: '600000', AWEN_PATROL_MS: '400', AWEN_PATROL_STOPPED_MS: '300', AWEN_MINUTE_MS: '60', AWEN_PATROL_FRESH_MS: '300', AWEN_RETRY_MS: '100', AWEN_REWAKE_MS: '1200', AWEN_FALLBACK_MS: '3500', AWEN_FOLLOW_TICK_MS: '200', AASK_FALLBACK_MS: '1500', AASK_FALLBACK_MIN_MS: '500', AWEN_PATROL_MS: '600000',
    PORT: String(port), DATA_DIR: data, RELAY_SECRET: 'x'.repeat(40), RELAY_PASSWORD: 'pw123456', RELAY_AGENT_TOKEN: 'agtok-123456' },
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
    'work_progress', 'manager', 'ruledoc', 'manager_claim', 'ship_direct', 'self_update', 'restart', 'restart_now', 'update_restart', 'inject_now'];
  const agent = await connect('agent', 'agtok-123456');
  agent.send({ t: 'hello', machine: { id: 'mac', name: 'Mac' }, running: [], bootAt: 1000,
    projects: [{ id: 'p', name: 'proj', path: data, isGit: true, errand: true }], features,
    version: { commit: 'd'.repeat(40), originMain: 'd'.repeat(40), fetchedAt: Date.now(), behind: 0, ahead: 0 } });
  const login = await (await fetch('http://' + host + '/api/login', { method: 'POST',
    headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: 'admin', password: 'pw123456' }) })).json();
  const web = await connect('client', login.token);
  await web.take('state');
  const ev = (sessionId, event) => agent.send({ t: 'event', sessionId, event });
  const answer = (r, obj) => agent.send({ t: 'sup_done', roundId: r.roundId, ok: true, text: JSON.stringify(obj) });
  const call = (r, tool, args) => agent.request({ t: 'sup_call', roundId: r.roundId, tool, args });
  const uasks = () => web.msgs.findLast(m => m.t === 'uasks')?.asks ?? [];
  const sess = sid => web.msgs.findLast(m => m.t === 'session' && m.session.id === sid)?.session;
  await web.request({ t: 'mem_set', text: '# 通用\n- 先说结论\n\n# 项目：proj\n- 默认终点：上线\n' });

  const { task } = await web.request({ t: 'task_create', title: '修复登录', text: '修好登录，做完上线', projectId: 'mac/p', machineId: 'mac' });
  const sid = task.sessionIds[0];
  await agent.take('run', m => m.sessionId === sid);
  ev(sid, { kind: 'status', state: 'running' });
  ev(sid, { kind: 'report', status: 'done', text: '查到原因了' });
  ev(sid, { kind: 'status', state: 'idle' });
  answer(await agent.take('sup_run', m => m.trigger === 'manager'), { action: 'none', reason: '等它接着做' });
  await sleep(300);

  // 1) Awen 在聊天里给这个事项挂没原件的卡：按事项固定 id，再挂是更新同一张
  web.send({ t: 'sup_send', text: '登录那个要不要先问下我' });
  const sec = await agent.take('sup_run', m => m.role === 'secretary' && m.trigger === 'user');
  const a1 = await call(sec, 'ask_user', { taskId: task.id, kind: 'decision', title: '#1 要不要先灰度', options: ['要', '不要'] });
  const a2 = await call(sec, 'ask_user', { taskId: task.id, kind: 'decision', title: '#1 要不要先灰度一半', options: ['要', '不要'] });
  agent.send({ t: 'sup_done', roundId: sec.roundId, ok: true });
  assert.equal(a1.id, 'awen-' + task.id);
  assert.equal(a2.id, a1.id);
  await until(() => uasks().find(a => a.id === a1.id)?.title === '#1 要不要先灰度一半', '更新同一张');
  assert.equal(uasks().filter(a => a.taskId === task.id).length, 1);
  console.log('✔ 没原件的卡片按事项固定 id：再挂是更新那一张，不另开');

  // 2) 汇报后 Awen 决定找你：事项上记“在等你”，她顺手写的没原件的卡片不另挂
  ev(sid, { kind: 'status', state: 'running' });
  ev(sid, { kind: 'report', status: 'done', text: '修好了，要上线吗' });
  ev(sid, { kind: 'status', state: 'idle' });
  const before = uasks().length;
  answer(await agent.take('sup_run', m => m.trigger === 'manager'), { action: 'ask', question: '#1 修好了，现在上线吗', options: ['上线', '再等等'], recommended: '上线',
    user_ask: { kind: 'decision', id: 'awen-other', title: '#1 修好了，现在上线吗', options: ['上线', '再等等'] } });
  await until(() => sess(sid)?.pending, '事项上在等你');
  await sleep(300);
  // 她写了自己的 id 也算没原件：不另挂
  assert.ok(!uasks().some(a => a.id === 'awen-other'), '没原件的卡片不另挂');
  assert.equal(uasks().length, before);
  console.log('✔ 汇报后 Awen 找你：只有事项上的“在等你”，她写的卡片不另挂第二张');

  // 3) 执行 AI 中途登记的授权码（有时效）
  ev(sid, { kind: 'user_ask', id: 'code-1', ask: 'auth', title: '打开授权页', url: 'https://b.example/auth', code: 'AB12', expiresInSec: 420 });
  await until(() => uasks().find(a => a.id === 'code-1'), '授权码登记');

  // 4) 你在事项页直接回复：在等你、Awen 挂的一起清；授权码留着
  web.send({ t: 'send', sessionId: sid, text: '上线吧' });
  await until(() => !sess(sid)?.pending && !uasks().some(a => a.id === a1.id), '回复后清掉');
  assert.ok(uasks().some(a => a.id === 'code-1'), '有时效的留着');
  assert.equal(uasks().filter(a => a.sessionId === sid).length, 1);
  console.log('✔ 你在事项页直接回复：在等你和 Awen 挂的卡一起清，执行 AI 登记的授权码留着');

  // 5) 事项又在等你、Awen 也挂着这件的卡：点事项卡片的“不用管了”，一起清
  const s2 = await (web.send({ t: 'sup_send', text: '再挂一下' }), agent.take('sup_run', m => m.role === 'secretary' && m.trigger === 'user'));
  await call(s2, 'ask_user', { taskId: task.id, kind: 'act', title: '#1 上线后看一眼首页', options: ['看过了'] });
  agent.send({ t: 'sup_done', roundId: s2.roundId, ok: true });
  await until(() => uasks().find(a => a.id === 'awen-' + task.id), '再挂一张');
  await agent.take('run', m => m.sessionId === sid).catch(() => {});
  ev(sid, { kind: 'status', state: 'running' });
  ev(sid, { kind: 'report', status: 'done', text: '上线了，首页要看吗' });
  ev(sid, { kind: 'status', state: 'idle' });
  answer(await agent.take('sup_run', m => m.trigger === 'manager'), { action: 'ask', question: '#1 首页你看一眼？', options: ['看过了'] });
  await until(() => sess(sid)?.pending, '又在等你');
  web.send({ t: 'dismiss_pending', sessionId: sid });
  await until(() => !uasks().some(a => a.id === 'awen-' + task.id), '不用管了一起清');
  assert.ok(uasks().some(a => a.id === 'code-1'), '有时效的还留着');
  console.log('✔ 事项卡片点“不用管了”：同一事项 Awen 挂的卡一起清，授权码留着');
} finally {
  relay.kill();
  fs.rmSync(data, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }); // relay 退出前还在写，多试几次，不然会盖住真正的结果
}
