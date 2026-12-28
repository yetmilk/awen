// node relay/test/e2e-awen-tell-merge.mjs relay — Awen 验收通过时顺带“告诉你”几句：并进这次的结果消息，Awen 聊天里只出现一条，
// 不再先来一条“告诉你”、紧接着又一条“做完了”把同一件事说两遍（事项 252 的情况）。Awen 的判断由测试代替模型回答。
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
const data = fs.mkdtempSync(path.join(os.tmpdir(), 'awen-tell-'));
const versionFile = path.join(data, 'VERSION');
fs.writeFileSync(versionFile, JSON.stringify({ commit: 'b'.repeat(40) }));
const relay = spawn(process.execPath, ['--import', 'tsx', 'src/server.ts'], {
  cwd: process.argv[2] || 'relay', stdio: ['ignore', 'pipe', 'pipe'],
  env: { ...process.env, ERRAND_VERSION_FILE: versionFile, AWEN_DIRECT_TASKS: 'on', AUTO_UPDATE_AGENTS: '0', WAIT_WAKE_MS: '600000', AWEN_PATROL_MS: '600000',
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
    if (role !== 'agent' || !m.reqId || m.t === 'sup_reply') return;
    send({ t: 'reply', reqId: m.reqId, ok: true, data: m.t === 'git' ? { dirty: 0, ahead: 0, remote: 'origin' } : {} });
  };
  await new Promise(resolve => ws.onopen = resolve);
  const take = (t, match = () => true) => until(() => {
    const i = msgs.findIndex(m => m.t === t && match(m));
    return i >= 0 && msgs.splice(i, 1)[0];
  }, t);
  return { ws, msgs, send, take, async request(msg) {
    const reqId = 'r' + ++n;
    send({ ...msg, reqId });
    const r = await take('reply', m => m.reqId === reqId);
    assert.ok(r.ok, JSON.stringify(r));
    return r.data;
  } };
}

let failed = false;
try {
  await until(() => fetch('http://' + host + '/api/version').catch(() => false), '启动');
  const agent = await connect('agent', 'agtok-123456');
  agent.send({ t: 'hello', machine: { id: 'mac', name: 'Mac' }, running: [], bootAt: 1000,
    projects: [{ id: 'p', name: 'proj', path: data, isGit: true }],
    features: ['providers', 'codex_worker', 'claim', 'ship', 'lead', 'secretary', 'supervisor', 'files', 'report_status', 'worktree', 'help',
      'work_progress', 'manager', 'ruledoc', 'manager_claim', 'ship_direct'] });
  const login = await (await fetch('http://' + host + '/api/login', { method: 'POST',
    headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: 'admin', password: 'pw123456' }) })).json();
  const web = await connect('client', login.token);
  await web.take('state');
  const state = id => web.msgs.findLast(m => m.t === 'tasks')?.tasks.find(t => t.id === id);
  const ev = (sid, event) => agent.send({ t: 'event', sessionId: sid, event });
  const turn = (sid, event) => { ev(sid, { kind: 'status', state: 'running' }); ev(sid, event); ev(sid, { kind: 'status', state: 'idle' }); };
  const sup = () => agent.take('sup_run', m => m.trigger === 'manager');
  const answer = (r, obj) => agent.send({ t: 'sup_done', roundId: r.roundId, ok: true, text: JSON.stringify(obj) });
  // Awen 聊天里提到这个事项的消息
  const chat = id => web.msgs.filter(m => m.t === 'events').flatMap(m => m.events).filter(e => e.kind === 'sup_msg' && e.taskCards?.includes(id));
  await web.request({ t: 'mem_set', text: '# 通用\n- 先说结论\n\n# 项目：proj\n- 默认终点：合进主分支\n' });

  const { task } = await web.request({ t: 'task_create', title: '把 README 改成新定位', text: '改 README 并合进 main', projectId: 'mac/p', machineId: 'mac' });
  const sid = task.sessionIds[0];
  await agent.take('run', m => m.sessionId === sid);
  turn(sid, { kind: 'report', status: 'done', text: '改了一半' });
  await until(() => state(task.id)?.handoff?.endpoint === 'main', 'Awen 接手');
  await sleep(300);
  // 接手后她可能又被叫醒看一眼这一轮：答“先不动”
  for (const r of agent.msgs.filter(m => m.t === 'sup_run' && m.trigger === 'manager').splice(0)) { agent.msgs.splice(agent.msgs.indexOf(r), 1); answer(r, { action: 'none', reason: '等它做完' }); }
  await sleep(200);
  const before = chat(task.id).length;

  // 执行 AI 说整件事做完了；Awen 验收通过，顺带要告诉你两点
  turn(sid, { kind: 'report', status: 'done', goalDone: true, text: '已合进 main（e07f889），git log origin/main..HEAD 为空' });
  const tell = 'README 已经改成新定位，合进 main 了（e07f889）。有两点要你知道：一是线上下载页要等同步到公开仓库才会变；二是三张卡片里还在用“工人”这个说法，这次没改。';
  answer(await sup(), { action: 'done', reason: '核对过已在 main 上', tell });
  await until(() => state(task.id)?.status === 'closed', 'Awen 收尾关闭').catch(e => { console.log(JSON.stringify(state(task.id), null, 1).slice(0, 2500)); console.log(agent.msgs.filter(m => m.t === 'sup_run').map(m => m.trigger + ' ' + (m.text ?? m.prompt ?? '').slice(0, 300))); throw e; });
  await sleep(800);
  const after = chat(task.id).slice(before);
  assert.equal(after.length, 1, 'Awen 聊天里只发一条：' + JSON.stringify(after.map(e => e.text)));
  assert.equal(after[0].result, task.id, '这一条就是结果消息（带事项卡片、算这次的结果）');
  assert.match(after[0].text, /做完了/);
  assert.ok(after[0].text.includes('有两点要你知道'), '她要告诉你的话完整在这一条里');
  console.log('✔ Awen 验收通过时要告诉你的话并进结果，一条说完');

  // 她只是告诉你、事项没做完（不是 done）：只写进事项页（12-23）
  const { task: t2 } = await web.request({ t: 'task_create', title: '想想登录方案', text: '先聊聊登录方案', projectId: 'mac/p', machineId: 'mac' });
  const s2 = t2.sessionIds[0];
  await agent.take('run', m => m.sessionId === s2);
  turn(s2, { kind: 'report', status: 'done', text: '改了一半' });
  await until(() => state(t2.id)?.handoff, '接手');
  await sleep(300);
  for (const r of agent.msgs.filter(m => m.t === 'sup_run' && m.trigger === 'manager').splice(0)) { agent.msgs.splice(agent.msgs.indexOf(r), 1); answer(r, { action: 'none', reason: '等它做完' }); }
  await sleep(200);
  turn(s2, { kind: 'report', status: 'done', text: '又改了一点，在等 CI' });
  answer(await sup(), { action: 'none', reason: '在等构建', tell: '「想想登录方案」在等 CI' });
  await until(() => fs.readFileSync(path.join(data, 'events', s2 + '.jsonl'), 'utf8').includes('Awen：「想想登录方案」在等 CI'), '写进事项页');
  assert.ok(!chat(t2.id).some(e => /在等 CI/.test(e.text)), '中途进度不进聊天');
  console.log('✔ 没做完时的“告诉你”只写进事项页');
} catch (err) {
  failed = true;
  console.error('✘', err);
} finally {
  relay.kill();
  fs.rmSync(data, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
process.exit(failed ? 1 : 0);
