// node relay/test/e2e-result-once.mjs relay — 事项 289：Awen 判断做完、结果发到聊天后，巡查每 5 分钟又叫醒她、她又说做完、又发一条；
// 而且结果正文是叫醒她的那句旧提示（“你上次看了没动（……）”）。现在：同一段做完待关闭只发一次，结果正文是执行 AI 交的。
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
const data = fs.mkdtempSync(path.join(os.tmpdir(), 'awen-once-'));
const versionFile = path.join(data, 'VERSION');
fs.writeFileSync(versionFile, JSON.stringify({ commit: 'b'.repeat(40) }));
const relay = spawn(process.execPath, ['--import', 'tsx', 'src/server.ts'], {
  cwd: process.argv[2] || 'relay', stdio: ['ignore', 'pipe', 'pipe'],
  env: { ...process.env, ERRAND_VERSION_FILE: versionFile, AWEN_DIRECT_TASKS: 'on', AUTO_UPDATE_AGENTS: '0', WAIT_WAKE_TICK_MS: '100', WAIT_WAKE_MS: '600000', AWEN_PATROL_MS: '400', AWEN_PATROL_STOPPED_MS: '300', AWEN_MINUTE_MS: '60', AWEN_PATROL_FRESH_MS: '300', AWEN_RETRY_MS: '100', AWEN_REWAKE_MS: '1200', AWEN_FALLBACK_MS: '600000', AWEN_FOLLOW_TICK_MS: '200',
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

  const { task } = await web.request({ t: 'task_create', title: 'Gemini 加上 Carbon 和 Neon 型号', text: '加上型号，做完上线', projectId: 'mac/p', machineId: 'mac' });
  const sid = task.sessionIds[0];
  await agent.take('run', m => m.sessionId === sid);
  // 执行 AI：合进 main、部署了，还差 Awen 重启电脑端（没带 goal_done）
  turn(sid, { kind: 'report', status: 'done', text: '已合进 main 并部署，线上是 0bae249；改到了电脑端，需要 Awen 重启电脑端' });
  // 她先说不动（当时电脑端还是旧进程）
  answer(await sup(), { action: 'none', reason: '电脑端还是 12:00:47 启动的旧进程' });
  // 过一阵再叫她（带着“看了没动”的旧提示）：这时她核对完说做完了，还要告诉你几句
  const w3 = await sup();
  assert.match(detailOf(w3), /看了没动（当时：电脑端还是 12:00:47 启动的旧进程）/, detailOf(w3));
  answer(w3, { action: 'done', reason: '线上 0bae249，电脑端 12:14 新进程', tell: 'Gemini 这件做完了，电脑端已经换成新版' });
  const results = () => supMsgs().filter(e => e.result === task.id);
  // 分支上还有没提交的改动：先交回她判断（leftover.ts），她没拿主意才挂给你
  answer(await sup(), { action: 'none' });
  // 没有“待关闭”了：她说做完了，但分支上还有没提交的改动，系统不自己关，挂进“待你处理”请你看一眼（还没关，不先发结果）
  const cf = await web.take('session', m => m.session.id === sid && m.session.pending?.kind === 'decision' && /收尾前请你看一眼/.test(m.session.pending.text));
  assert.match(cf.session.pending.text, /有未合并的改动/);
  assert.ok(!/看了没动/.test(cf.session.pending.text), '卡上的结果不是叫醒她的提示：' + cf.session.pending.text);
  assert.equal(results().length, 0, '还没关，不先发结果');
  assert.ok(!state(task.id)?.done, '没有待关闭标记');
  web.send({ t: 'send', sessionId: sid, text: '验收通过' });
  await until(() => state(task.id)?.status === 'closed', '验收通过后收尾关闭');
  const first = await until(() => results()[0], '结果消息');
  assert.ok(!/看了没动/.test(first.full ?? ''), '结果正文不是叫醒她的提示：' + first.full);
  console.log('✔ 结果正文不拿叫醒她的“你上次看了没动（……）”当结果');

  // 之后不管巡查跑几轮、她每次都说做完了：聊天里只有那一条
  let stop = false, woke = 0;
  const seen = new Set();
  const responder = (async () => {
    while (!stop) {
      for (const m of agent.msgs) {
        if (m.t !== 'sup_run' || m.trigger !== 'manager' || seen.has(m.roundId)) continue;
        seen.add(m.roundId);
        woke++;
        answer(m, { action: 'done', reason: '线上一致，再说一遍', tell: '再告诉你一次：做完了' });
      }
      await sleep(30);
    }
  })();
  await sleep(4000);
  stop = true;
  await responder;
  assert.equal(results().length, 1, '同一个结果只发一次：' + results().map(e => e.text).join(' | '));
  assert.ok(!supMsgs().some(e => /再告诉你一次/.test(e.text)), '重复的话也不发');
  assert.equal(woke, 0, `收尾关掉了，巡查不再叫她（叫了 ${woke} 次）`);
  assert.equal(state(task.id)?.status, 'closed', '事项保持关闭');
  assert.ok(!state(task.id)?.board, '关了的事项不在看板上');
  console.log('✔ 收尾关掉后：巡查不再叫醒 Awen，同一个结果不重复发到聊天');
  console.log('\n2 通过，0 失败');
} finally {
  relay.kill();
}
