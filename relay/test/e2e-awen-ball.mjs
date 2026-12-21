// node relay/test/e2e-awen-ball.mjs relay — 球在谁手里（事项 254 那次）：执行 AI 做完一轮、只剩 Awen 的活时看板写“等 Awen”；
// 叫不醒补叫、她回“不动”过一阵再叫、停太久没人跟你说系统兜底推送一次（12-19 起不进 Awen 聊天，chatroute.ts）；她在聊天里挂的回头看（电脑端重启完）到了叫她。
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
const data = fs.mkdtempSync(path.join(os.tmpdir(), 'awen-ball-'));
const versionFile = path.join(data, 'VERSION');
fs.writeFileSync(versionFile, JSON.stringify({ commit: 'b'.repeat(40) }));
const relay = spawn(process.execPath, ['--import', 'tsx', 'src/server.ts'], {
  cwd: process.argv[2] || 'relay', stdio: ['ignore', 'pipe', 'pipe'],
  env: { ...process.env, ERRAND_VERSION_FILE: versionFile, AWEN_DIRECT_TASKS: 'on', AUTO_UPDATE_AGENTS: '0', WAIT_WAKE_TICK_MS: '100', WAIT_WAKE_MS: '600000', AWEN_PATROL_MS: '400', AWEN_PATROL_STOPPED_MS: '300', AWEN_MINUTE_MS: '60', AWEN_PATROL_FRESH_MS: '300', AWEN_RETRY_MS: '100', AWEN_REWAKE_MS: '1200', AWEN_FALLBACK_MS: '3500', AWEN_FOLLOW_TICK_MS: '200',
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
    'work_progress', 'manager', 'ruledoc', 'manager_claim', 'ship_direct', 'self_update', 'restart', 'restart_now', 'update_restart'];
  let agent = await connect('agent', 'agtok-123456');
  const hello = (bootAt, c) => agent.send({ t: 'hello', machine: { id: 'mac', name: 'Mac' }, running: [], bootAt,
    projects: [{ id: 'p', name: 'proj', path: data, isGit: true, errand: true }], features,
    version: { commit: c, originMain: c, fetchedAt: Date.now(), behind: 0, ahead: 0 } });
  hello(1000, 'd'.repeat(40));
  const login = await (await fetch('http://' + host + '/api/login', { method: 'POST',
    headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: 'admin', password: 'pw123456' }) })).json();
  const web = await connect('client', login.token);
  await web.take('state');
  const state = id => web.msgs.findLast(m => m.t === 'tasks')?.tasks.find(t => t.id === id);
  const ev = (sessionId, event) => agent.send({ t: 'event', sessionId, event });
  const turn = (sid, event) => { ev(sid, { kind: 'status', state: 'running' }); ev(sid, event); ev(sid, { kind: 'status', state: 'idle' }); };
  const sup = () => agent.take('sup_run', m => m.trigger === 'manager');
  const answer = (r, obj) => agent.send({ t: 'sup_done', roundId: r.roundId, ok: true, text: JSON.stringify(obj) });
  const call = (r, tool, args) => agent.request({ t: 'sup_call', roundId: r.roundId, tool, args });
  const supMsgs = () => web.msgs.filter(m => m.t === 'events').flatMap(m => m.events).filter(e => e.kind === 'sup_msg');
  const detailOf = r => JSON.parse(r.prompt).detail ?? '';
  await web.request({ t: 'mem_set', text: '# 通用\n- 先说结论\n\n# 项目：proj\n- 默认终点：上线\n' });

  const { task } = await web.request({ t: 'task_create', title: '改名成 Awen', text: '把秘书都改成 Awen，做完上线', projectId: 'mac/p', machineId: 'mac' });
  const sid = task.sessionIds[0];
  await agent.take('run', m => m.sessionId === sid);
  // 执行 AI：合进 main、部署了，还差 Awen 重启电脑端（没带 goal_done）
  turn(sid, { kind: 'report', status: 'done', text: '已合进 main 并部署，线上是 2c962e6；改到了电脑端，需要 Awen 重启电脑端' });
  // 叫她看下一步时她的电脑断了（254 那次是在自动更新）：这次判断没完成
  const w1 = await sup();
  agent.send({ t: 'sup_done', roundId: w1.roundId, ok: false, error: '断线' });
  const w2 = await sup();
  assert.match(detailOf(w2), /上次判断没完成/, '叫不醒的补叫 ' + detailOf(w2));
  const facts = JSON.parse(w2.prompt).facts ?? [];
  assert.ok(facts.some(f => /看板：等 Awen 看下一步.*现在只有你能让它动/.test(f)), '她看得到球在她手里 ' + JSON.stringify(facts));
  console.log('✔ 叫不醒（断线 / 在更新）不再静默：巡查补叫，她看得到“现在只有你能让它动”');

  answer(w2, { action: 'none', reason: '等等看' });
  await until(() => /^等 Awen 看下一步/.test(state(task.id)?.board?.text ?? '') && state(task.id)?.board?.on === 'awen', '看板写等 Awen');
  const w3 = await sup();
  assert.match(detailOf(w3), /你 \d\d:\d\d 看了没动（当时：等等看）/, '她回不动、球还在她手里：过一阵再叫 ' + detailOf(w3));
  console.log('✔ 看板写“等 Awen 看下一步”（不再是“等你接着说”）；她回“不动”又没定回看时间，过一阵再叫她');

  // 之后她一直回“不动”：到时间系统兜底，推送一次（不进聊天）
  let stop = false;
  const seen = new Set();
  const responder = (async () => {
    while (!stop) {
      for (const m of agent.msgs) {
        if (m.t !== 'sup_run' || m.trigger !== 'manager' || seen.has(m.roundId)) continue;
        seen.add(m.roundId);
        if (/你挂过回头看/.test(detailOf(m))) answer(m, { action: 'done', reason: '新进程 3000 启动，跑的是新提交' });
        else answer(m, { action: 'none' });
      }
      await sleep(30);
    }
  })();
  answer(w3, { action: 'none' });
  await until(() => /\[manager\] 兜底/.test(log), '兜底', 600);
  assert.ok(!supMsgs().some(e => /停着没人动/.test(e.title ?? '')), '兜底不进 Awen 聊天（常规状态播报，只推送）');
  await sleep(1500);
  assert.equal((log.match(/\[manager\] 兜底/g) ?? []).length, 1, '同一段停顿只兜底一次');
  console.log('✔ 停太久没人推进、也没跟你说：系统推送一次（不进聊天），只提一次');

  // Awen 在聊天里重启了电脑端，挂个回头看：新进程连上时叫她核对，她说到终点了就收尾
  web.send({ t: 'sup_send', text: '254 做完了为什么没跟我说' });
  const sec = await agent.take('sup_run', m => m.role === 'secretary' && m.trigger === 'user');
  const r = await call(sec, 'follow_up', { taskId: task.id, after: 'restart', note: '核对新进程跑的是不是新提交，对上就收尾' });
  assert.match(r.due, /电脑端「Mac」以新进程连上时/);
  agent.send({ t: 'sup_done', roundId: sec.roundId, ok: true });
  await sleep(500);
  assert.ok(!agent.msgs.some(m => m.t === 'sup_run' && /你挂过回头看/.test(detailOf(m))), '没重启不叫');
  agent.ws.close();
  agent = await connect('agent', 'agtok-123456');
  hello(3000, 'e'.repeat(40));
  await until(() => seen.size && [...agent.msgs].some(m => m.t === 'sup_run' && /你挂过回头看：核对新进程.*现在：电脑端「Mac」以新进程连上了/.test(detailOf(m))), '新进程连上叫她');
  await until(() => state(task.id)?.board?.on === 'close' || state(task.id)?.status === 'closed', '她说到终点后收尾');
  stop = true;
  await responder;
  console.log('✔ 聊天里挂的回头看：电脑端以新进程连上时叫她，她核对完就收尾');
} finally {
  relay.kill();
  fs.rmSync(data, { recursive: true, force: true });
}
