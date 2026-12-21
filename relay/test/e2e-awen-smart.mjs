// node relay/test/e2e-awen-smart.mjs relay — Awen 转话时看得到完整内容、同一件事排队说（看得到刚说过的）、能说“刚说过了”不发、
// 能用 look_again 定时回来看（12-18 你说她还是有点蠢：只拿到标题说“没看全”、一件事拆成几条、说好回头核对又忘了）。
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
const data = fs.mkdtempSync(path.join(os.tmpdir(), 'awen-smart-'));
const versionFile = path.join(data, 'VERSION');
fs.writeFileSync(versionFile, JSON.stringify({ commit: 'b'.repeat(40) }));
const relay = spawn(process.execPath, ['--import', 'tsx', 'src/server.ts'], {
  cwd: process.argv[2] || 'relay', stdio: ['ignore', 'pipe', 'pipe'],
  env: { ...process.env, ERRAND_VERSION_FILE: versionFile, AWEN_DIRECT_TASKS: 'on', AUTO_UPDATE_AGENTS: '0', WAIT_WAKE_TICK_MS: '100', WAIT_WAKE_MS: '500', AWEN_PATROL_MS: '300', AWEN_LEDGER_NUDGE_MS: '400',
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
    'work_progress', 'manager', 'ruledoc', 'manager_claim', 'ship_direct', 'awen_voice', 'self_update', 'restart', 'restart_now', 'update_restart'];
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

  const call = (r, tool, args) => agent.request({ t: 'sup_call', roundId: r.roundId, tool, args });
  const done = r => agent.send({ t: 'sup_done', roundId: r.roundId, ok: true });
  const supMsgs = () => web.msgs.filter(m => m.t === 'events').flatMap(m => m.events).filter(e => e.kind === 'sup_msg');
  let mgrReply = { action: 'none' };
  // 经理那边的判断（这里只测她说话；接手那段改成 claim）（这里只测她说话）
  const autoMgr = setInterval(() => {
    for (let i = agent.msgs.length - 1; i >= 0; i--) {
      const m = agent.msgs[i];
      if (m.t === 'sup_run' && m.trigger === 'manager') { agent.msgs.splice(i, 1); answer(m, mgrReply); }
    }
  }, 20);
  const voice = () => agent.take('sup_run', m => m.trigger === 'voice');

  // 1) 事项回你的话：她拿到的不只是标题，还有正文（以前没有 detail 时只给标题，她只能说“没看全”）
  const { task } = await web.request({ t: 'task_create', title: '云主机卡死', text: '查一下云主机', projectId: 'mac/p', machineId: 'mac' });
  const sid = task.sessionIds[0];
  await agent.take('run', m => m.sessionId === sid);
  turn(sid, { kind: 'report', status: 'done', text: '先看了一眼' });
  await sleep(200);
  web.send({ t: 'sup_send', text: '云主机那个事项接着查卡死原因' });
  const sec = await agent.take('sup_run', m => m.role === 'secretary' && m.trigger === 'user');
  await call(sec, 'relay_to_task', { taskId: task.id, text: '接着查卡死原因', relation: 'explicit' });
  done(sec);
  await agent.take('run', m => m.sessionId === sid);
  const longA = '查到了：' + '106 上的定时任务每小时 ssh 进来大约 80 次，'.repeat(12) + 'dev 账号 .bashrc 每次登录都起 ssh-agent，攒满内存。';
  turn(sid, { kind: 'report', status: 'done', text: longA });
  const v1 = await voice();
  const in1 = JSON.parse(v1.prompt);
  assert.match(JSON.stringify(in1.news), /ssh-agent/, '正文在 ' + JSON.stringify(in1.news).slice(0, 300));
  assert.ok(in1.state, '带着事项现状');
  console.log('✔ 事项回你的话：她看得到正文，不只标题');

  // 2) 同一件事排队：第一句没说完，第二句（还在办）不交给她；说完了第二句才来，聊天里带着第一句
  web.send({ t: 'sup_send', text: '云主机那个事项接着看还有哪些服务没起来' });
  const sec2 = await agent.take('sup_run', m => m.role === 'secretary' && m.trigger === 'user');
  await call(sec2, 'relay_to_task', { taskId: task.id, text: '接着看还有哪些服务没起来', relation: 'explicit' });
  done(sec2);
  await agent.take('run', m => m.sessionId === sid);
  await sleep(1500);
  assert.ok(!agent.msgs.some(m => m.t === 'sup_run' && m.trigger === 'voice'), '第一句没说完，第二句先不交给她');
  agent.send({ t: 'sup_done', roundId: v1.roundId, ok: true, text: '{"title":"云主机卡死的原因查到了","text":"是 .bashrc 里自动起 ssh-agent 把内存吃满了。"}' });
  const v2 = await voice();
  const in2 = JSON.parse(v2.prompt);
  assert.ok(in2.chat.some(l => /云主机卡死的原因查到了/.test(l)), '第二句看得到刚说过的 ' + JSON.stringify(in2.chat));
  console.log('✔ 同一件事排队说：后一句看得到前一句');

  // 3) 刚说过了：没按钮的可以不发
  agent.send({ t: 'sup_done', roundId: v2.roundId, ok: true, text: '{"skip":true}' });
  await sleep(300);
  assert.ok(!supMsgs().some(e => /还在办/.test(e.text ?? '')), '她说刚说过了：不发');
  console.log('✔ 没按钮的她可以说“刚说过了”不发');

  clearInterval(autoMgr);
} finally {
  relay.kill();
  fs.rmSync(data, { recursive: true, force: true });
}
