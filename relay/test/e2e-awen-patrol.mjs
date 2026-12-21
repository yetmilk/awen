// node relay/test/e2e-awen-patrol.mjs relay — Awen 巡查：定时把她负责的在办事项过一遍，已停的叫她处理，同一状态只看一次：
// 没人接手的事项一轮结束就叫醒 Awen，按项目规矩定终点接手；发布卡住先交给 Awen；改了电脑端的上线后马上重启电脑端，以新进程连上才算到终点。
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
const data = fs.mkdtempSync(path.join(os.tmpdir(), 'awen-patrol-'));
const versionFile = path.join(data, 'VERSION');
fs.writeFileSync(versionFile, JSON.stringify({ commit: 'b'.repeat(40) }));
const relay = spawn(process.execPath, ['--import', 'tsx', 'src/server.ts'], {
  cwd: process.argv[2] || 'relay', stdio: ['ignore', 'pipe', 'pipe'],
  env: { ...process.env, ERRAND_VERSION_FILE: versionFile, AWEN_DIRECT_TASKS: 'on', AUTO_UPDATE_AGENTS: '0', WAIT_WAKE_TICK_MS: '100', WAIT_WAKE_MS: '600000', AWEN_PATROL_MS: '400', AWEN_PATROL_STOPPED_MS: '300', AWEN_MINUTE_MS: '60', AWEN_PATROL_FRESH_MS: '300',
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
  const notices = async sid => ((await web.request({ t: 'history', sessionId: sid })).events ?? []).filter(e => e.kind === 'notice').map(e => e.text);
  await web.request({ t: 'mem_set', text: '# 通用\n- 先说结论\n\n# 项目：proj\n- 默认终点：上线\n' });

  const { task } = await web.request({ t: 'task_create', title: '想想登录方案', text: '先聊聊登录方案', projectId: 'mac/p', machineId: 'mac' });
  const sid = task.sessionIds[0];
  await agent.take('run', m => m.sessionId === sid);
  turn(sid, { kind: 'report', status: 'done', text: '改了一半' });
  // 执行会话说在等外部条件，然后就没动静了
  web.send({ t: 'send', sessionId: sid, text: '就这样做' });
  await agent.take('run', m => m.sessionId === sid);
  turn(sid, { kind: 'report', status: 'waiting', waitingFor: '等 CI 构建 23 跑完', text: '等 CI 构建 23 跑完' });
  // 这一轮停在等外部条件：她看过、说先不动、没说多久回头看 → 同一个状态不再叫她
  const p1 = await sup();
  assert.match(JSON.parse(p1.prompt).why, /这一轮结束/);
  answer(p1, { action: 'none', reason: '在等构建' });
  await sleep(1500);
  const wakes = () => agent.msgs.filter(m => m.t === 'sup_run' && m.trigger === 'manager').length;
  const n0 = wakes();
  await sleep(1000);
  assert.equal(wakes(), n0, '看过的状态巡查不再叫她');
  console.log('✔ 巡查：她看过的状态（说先不动、没说多久再看）不再重复叫她');

  // 她自己定多久回头看，顺带在事项里说一句、来聊天里告诉你
  web.send({ t: 'send', sessionId: sid, text: '构建好了吗' });
  await agent.take('run', m => m.sessionId === sid);
  turn(sid, { kind: 'report', status: 'waiting', waitingFor: '等 CI 构建 24 跑完', text: '等 CI 构建 24 跑完' });
  let w2 = await sup();
  while (!/构建 24/.test(JSON.stringify(JSON.parse(w2.prompt).history.at(-1) ?? ''))) { answer(w2, { action: 'none' }); w2 = await sup(); }
  answer(w2, { action: 'none', reason: '在等构建', say: '构建在排队，先不催，过会儿回来看', tell: '「想想登录方案」在等 CI，排队比较久', look_again_min: 10 });
  await until(async () => (await notices(sid)).some(x => x === 'Awen：构建在排队，先不催，过会儿回来看'), '在事项里说一句');
  await until(() => web.msgs.some(m => m.t === 'events' && m.events?.some(e => e.kind === 'sup_msg' && e.text === '「想想登录方案」在等 CI，排队比较久')), '来聊天里告诉你');
  const back = await sup();
  assert.match(JSON.parse(back.prompt).detail, /你说过到这个时候回头看一眼。现在：.*等 CI 构建 24/);
  answer(back, { action: 'none' });
  await sleep(1200);
  assert.ok(!agent.msgs.some(m => m.t === 'sup_run' && m.trigger === 'manager' && m !== back && /回头看一眼/.test(JSON.parse(m.prompt).detail ?? '') && m.roundId !== back.roundId), '到点只看一次');
  console.log('✔ Awen 自己定多久回头看（到点叫她一次），顺带在事项里说、来聊天里告诉你');
} finally {
  relay.kill();
  fs.rmSync(data, { recursive: true, force: true });
}
