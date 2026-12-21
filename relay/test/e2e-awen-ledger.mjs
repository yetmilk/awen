// node relay/test/e2e-awen-ledger.mjs relay — Awen 共用账本：聊天里转过去的话要有回音，经理和秘书都看得到账：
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
const data = fs.mkdtempSync(path.join(os.tmpdir(), 'awen-ledger-'));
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

  const call = (r, tool, args) => agent.request({ t: 'sup_call', roundId: r.roundId, tool, args });
  const done = r => agent.send({ t: 'sup_done', roundId: r.roundId, ok: true });
  const supMsgs = () => web.msgs.filter(m => m.t === 'events').flatMap(m => m.events).filter(e => e.kind === 'sup_msg');
  const { task } = await web.request({ t: 'task_create', title: '查日志', text: '先聊聊日志怎么看', projectId: 'mac/p', machineId: 'mac' });
  const sid = task.sessionIds[0];
  await agent.take('run', m => m.sessionId === sid);
  turn(sid, { kind: 'report', status: 'done', text: '给了看法' });
  answer(await sup(), { action: 'none' });

  // 你在聊天里说，秘书转进事项：记账、欠你一个回音
  web.send({ t: 'sup_send', text: '日志那个事项，顺便看下昨晚的报错' });
  const sec = await agent.take('sup_run', m => m.role === 'secretary');
  await call(sec, 'relay_to_task', { taskId: task.id, text: '顺便看下昨晚的报错', relation: 'continue' });
  done(sec);
  await agent.take('run', m => m.sessionId === sid);
  // 事项这一轮有结果（没做完整件事）：聊天里回你一句
  turn(sid, { kind: 'report', status: 'done', text: '昨晚的报错是数据库连接超时' });
  const c = await sup();
  const input = JSON.parse(c.prompt);
  assert.ok(input.ledger?.some(l => /你在聊天里说：.*顺便看下昨晚的报错/.test(l)), '经理看得到你在聊天里说的话 ' + JSON.stringify([input.why, input.ledger]));
  answer(c, { action: 'none' });
  await until(() => supMsgs().some(e => /「查日志」回你：昨晚的报错是数据库连接超时/.test(e.text)), '聊天里回你一句');
  assert.ok(!supMsgs().some(e => /有结果了/.test(e.text)), '中间轮次不发“有结果了”');

  // 秘书看事项：账上有你说的话（已回）
  web.send({ t: 'sup_send', text: '日志那个怎么样了' });
  const sec2 = await agent.take('sup_run', m => m.role === 'secretary');
  const detail = await call(sec2, 'read_task', { taskId: task.id });
  done(sec2);
  assert.ok(detail.ledger.some(l => /顺便看下昨晚的报错（已回）/.test(l)), JSON.stringify(detail.ledger));
  console.log('✔ 聊天里转过去的话记账，事项这一轮有结果就在聊天里回你一句；经理和 Awen 都看得到账');

  // 转过去的话太久没回音（执行会话一直在干活）：巡查先在聊天里说一声在办，只说一次
  web.send({ t: 'sup_send', text: '再查查前天的' });
  const sec3 = await agent.take('sup_run', m => m.role === 'secretary');
  await call(sec3, 'relay_to_task', { taskId: task.id, text: '再查查前天的', relation: 'continue' });
  done(sec3);
  await agent.take('run', m => m.sessionId === sid);
  ev(sid, { kind: 'status', state: 'running' });
  await until(() => supMsgs().some(e => /「查日志」还在办/.test(e.text)), '说一声在办', 600);
  await sleep(1200);
  assert.equal(supMsgs().filter(e => /「查日志」还在办/.test(e.text)).length, 1, '只说一次');
  console.log('✔ 太久没回音：巡查先说一声在办，只说一次');
} finally {
  relay.kill();
  fs.rmSync(data, { recursive: true, force: true });
}
