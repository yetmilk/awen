// node relay/test/e2e-awen-note.mjs relay — 执行 AI 给 Awen 提个醒（ask_awen 的 note，relay/src/awenasks.ts）：她看过有回执，不打扰用户；没接上照实说。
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
const data = fs.mkdtempSync(path.join(os.tmpdir(), 'awen-ask-'));
const versionFile = path.join(data, 'VERSION');
fs.writeFileSync(versionFile, JSON.stringify({ commit: 'b'.repeat(40) }));
const relay = spawn(process.execPath, ['--import', 'tsx', 'src/server.ts'], {
  cwd: process.argv[2] || 'relay', stdio: ['ignore', 'pipe', 'pipe'],
  env: { ...process.env, ERRAND_VERSION_FILE: versionFile, AWEN_DIRECT_TASKS: 'on', AUTO_UPDATE_AGENTS: '0', WAIT_WAKE_TICK_MS: '100', WAIT_WAKE_MS: '600000', AASK_NOTE_RETRY_MS: '200', AASK_FALLBACK_MS: '1500', AWEN_PATROL_MS: '400', AWEN_PATROL_STOPPED_MS: '300', AWEN_MINUTE_MS: '60', AWEN_PATROL_FRESH_MS: '300', AWEN_RETRY_MS: '100', AWEN_REWAKE_MS: '1200', AWEN_FALLBACK_MS: '3500', AWEN_FOLLOW_TICK_MS: '200', AASK_FALLBACK_MS: '1500', AASK_FALLBACK_MIN_MS: '500', AWEN_PATROL_MS: '600000',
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
  const askRun = () => agent.take('sup_run', m => m.trigger === 'manager' && /跑到一半/.test(JSON.parse(m.prompt).why ?? ''));
  const uasks = () => web.msgs.findLast(m => m.t === 'uasks')?.asks ?? [];
  const toWorker = (sid, re) => agent.msgs.find(m => (m.t === 'run' || m.t === 'inject') && m.sessionId === sid && re.test(JSON.stringify(m)));
  const timeline = sid => web.msgs.filter(m => m.t === 'events').flatMap(m => m.events).filter(e => e.sessionId === sid || true);
  await web.request({ t: 'mem_set', text: '# 通用\n- 先说结论\n\n# 项目：proj\n- 默认终点：上线\n' });

  // 交给 Awen 的事项：先让她接手
  const { task } = await web.request({ t: 'task_create', title: 'DemoApp 接入', text: '接上 DemoApp 登录，做完上线', projectId: 'mac/p', machineId: 'mac' });
  const sid = task.sessionIds[0];
  await agent.take('run', m => m.sessionId === sid);
  ev(sid, { kind: 'status', state: 'running' });
  ev(sid, { kind: 'report', status: 'done', text: '接好了第一步，还差登录' });
  ev(sid, { kind: 'status', state: 'idle' });
  answer(await agent.take('sup_run', m => m.trigger === 'manager'), { action: 'none', reason: '等它接着做' });
  await sleep(300);

  const says = re => web.msgs.filter(m => m.t === 'events').flatMap(m => m.events).some(e => e.kind === 'notice' && re.test(e.text));
  const note = (id, title, text) => ev(sid, { kind: 'awen_ask', id, ask: 'note', title, text });

  // 1) 知道就行的：她看过在事项页留一句，不进待你处理，也不另发给执行 AI
  ev(sid, { kind: 'status', state: 'running' });
  note('n1', '定时上限 20 个，今天满过一次', '请看看有没有漏挂');
  const r1 = await askRun();
  assert.match(r1.prompt, /给你提个醒/);
  answer(r1, { action: 'none', reason: '查过了，三条都在' });
  await until(() => says(/Awen 看到了提醒「定时上限 20 个.*三条都在/), '回执');
  await sleep(800);
  assert.ok(!uasks().some(a => a.id === 'n1'));
  assert.ok(!toWorker(sid, /定时上限 20 个/));
  console.log('✔ 提醒：她看过，事项页留回执，不打扰你和执行 AI');

  // 2) 要用工具核对的：交给聊天里的她，办完才算完
  note('n2', '周报定时没回报 id');
  answer(await askRun(), { action: 'none', reason: '去查', to_awen: '查一下周报定时在不在' });
  const chat = await agent.take('sup_run', m => m.trigger !== 'manager' && /查一下周报定时在不在/.test(m.prompt));
  assert.ok(!says(/Awen 看到了提醒.*周报/), '还没办，不能说看到了就完');
  await call(chat, 'list_tasks', {}); // 只读核对也算办了
  agent.send({ t: 'sup_done', roundId: chat.roundId, ok: true, text: '' });
  await until(() => says(/按提醒「周报定时没回报 id」查过/), '办完的回执');
  console.log('✔ 提醒要用工具核对的：聊天里的她办完才回执');

  // 聊天里的她两轮都没查没办：事项页照实写没办成，不挂卡片
  note('n4', '看看别的事项');
  answer(await askRun(), { action: 'none', reason: '去查', to_awen: '翻一下别的事项' });
  for (let i = 0; i < 2; i++) agent.send({ t: 'sup_done', roundId: (await agent.take('sup_run', m => m.trigger !== 'manager' && /翻一下别的事项/.test(m.prompt))).roundId, ok: true, text: '' });
  await until(() => says(/看到了提醒「看看别的事项」，但还没办成/), '没办成照实写');
  assert.ok(!uasks().some(a => /翻一下别的事项/.test(a.title)));
  // 正在查的提醒改成要你动手：查完只收提醒，新的那件照常挂给你
  note('n5', '手机好像锁了');
  answer(await askRun(), { action: 'none', reason: '去查', to_awen: '看看手机在不在线' });
  const up = await agent.take('sup_run', m => m.trigger !== 'manager' && /看看手机在不在线/.test(m.prompt));
  ev(sid, { kind: 'awen_ask', id: 'n5', ask: 'act', title: '解锁手机' });
  const r5 = await askRun();
  await call(up, 'list_tasks', {});
  agent.send({ t: 'sup_done', roundId: up.roundId, ok: true, text: '' });
  await until(() => says(/按提醒「手机好像锁了」查过/), '回执');
  answer(r5, { action: 'none', user_ask: { from: 'n5', kind: 'act', title: '解锁手机' } });
  await until(() => uasks().find(a => a.id === 'n5'), '升级后的照常挂给你');
  console.log('✔ 提醒中途改成要你动手：不被旧的那次吞掉');
  // 和已经挂着的卡撞了 id：卡片不动
  ev(sid, { kind: 'awen_ask', id: 'same', ask: 'act', title: '插线' });
  answer(await askRun(), { action: 'none', user_ask: { from: 'same', kind: 'act', title: '插线' } });
  await until(() => uasks().find(a => a.id === 'same'), '卡片');
  note('same', '线的事提醒一下');
  answer(await askRun(), { action: 'none', reason: '知道了' });
  await until(() => says(/看到了提醒「线的事提醒一下」/), '回执');
  assert.equal(uasks().find(a => a.id === 'same').title, '插线');
  console.log('✔ 提醒没办成写在事项页；和卡片撞 id 不改卡片');

  // 3) 她一直没回：再叫几次，最后照实说没看到，始终不转给你
  note('n3', '没人看的提醒');
  // 系统 5 秒查一次到点：没回 → 压着 → 再叫，一轮约 10 秒
  const calls = () => agent.msgs.filter(m => m.t === 'sup_run' && m.trigger === 'manager' && /没人看的提醒/.test(m.prompt)).length;
  await until(() => says(/Awen 没看到这条提醒.*没人看的提醒/), '照实说没看到', 2500);
  assert.ok(calls() >= 2, '重叫过：' + calls());
  assert.ok(!uasks().some(a => a.id === 'n3'));
  console.log('✔ 提醒没接上：重叫几次后照实写没看到，不转给你');
} finally {
  relay.kill();
  fs.rmSync(data, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
}
