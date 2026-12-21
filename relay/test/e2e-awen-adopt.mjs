// node relay/test/e2e-awen-adopt.mjs relay — 所有事项默认由 Awen 看管（12-21，不再区分接不接手）：
//  A. 以前“没接手”的旧事项（数据里没有终点）：电脑连上就补上项目默认终点，你说话后一轮做完，Awen 验收收尾
//  B. 旧事项还在讨论方案：补上终点但照旧讨论，Awen 不推；看板写“讨论中，等你接着说”；点开始实施后照常推进
//  C. 普通对话里的事项：不补终点（照旧不归 Awen 推进）
//  D. 旧事项停着没人动：补上终点后巡查叫醒 Awen 看一眼
// 真 relay（中途重启，读改过的旧数据），模拟电脑和网页；Awen 的判断由测试代替模型回答。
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
const data = fs.mkdtempSync(path.join(os.tmpdir(), 'awen-adopt-'));
const versionFile = path.join(data, 'VERSION');
fs.writeFileSync(versionFile, JSON.stringify({ commit: 'b'.repeat(40) }));
const start = () => spawn(process.execPath, ['--import', 'tsx', 'src/server.ts'], {
  cwd: process.argv[2] || 'relay', stdio: ['ignore', 'pipe', 'pipe'],
  env: { ...process.env, ERRAND_VERSION_FILE: versionFile, AWEN_DIRECT_TASKS: 'on', AUTO_UPDATE_AGENTS: '0', WAIT_WAKE_TICK_MS: '100', WAIT_WAKE_MS: '500',
    AWEN_PATROL_MS: '400', AWEN_PATROL_FRESH_MS: '100', AWEN_PATROL_STOPPED_MS: '100',
    PORT: String(port), DATA_DIR: data, RELAY_SECRET: 'x'.repeat(40), RELAY_PASSWORD: 'pw123456', RELAY_AGENT_TOKEN: 'agtok-123456' },
});
let relay = start();
let log = '', n = 0;
const listen = () => { for (const stream of [relay.stdout, relay.stderr]) stream.on('data', chunk => log += chunk); };
listen();
async function stop() {
  if (relay.exitCode != null || relay.signalCode) return;
  const exited = new Promise(resolve => relay.once('exit', resolve));
  relay.kill();
  await exited;
}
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
    if (m.t === 'git') send({ t: 'reply', reqId: m.reqId, ok: true, data: m.op === 'info' ? { dirty: 0, ahead: 0, remote: 'origin' } : { commit } });
    else if (m.t === 'verify_commit') send({ t: 'reply', reqId: m.reqId, ok: true, data: { commit, exists: true, onMain: true, upstream: 'origin/main', deployed: true } });
    else send({ t: 'reply', reqId: m.reqId, ok: true, data: {} });
  };
  await new Promise(resolve => ws.onopen = resolve);
  const take = (t, match = () => true, attempts) => until(() => {
    const i = msgs.findIndex(m => m.t === t && match(m));
    return i >= 0 && msgs.splice(i, 1)[0];
  }, t, attempts);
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
  // 新版电脑端不再报 manager_claim：补看不靠它
  const features = ['providers', 'codex_worker', 'claim', 'ship', 'lead', 'secretary', 'supervisor', 'files', 'report_status', 'worktree', 'help',
    'work_progress', 'manager', 'ruledoc', 'ship_direct', 'self_update', 'restart', 'restart_now', 'update_restart'];
  let agent = await connect('agent', 'agtok-123456');
  const hello = () => agent.send({ t: 'hello', machine: { id: 'mac', name: 'Mac' }, running: [], bootAt: 1000,
    projects: [{ id: 'p', name: 'proj', path: data, isGit: true, errand: true }, { id: 'chat', name: '普通对话', path: data, chat: true }], features,
    version: { commit: 'd'.repeat(40), originMain: 'd'.repeat(40), fetchedAt: Date.now(), behind: 0, ahead: 0 } });
  hello();
  const login = await (await fetch('http://' + host + '/api/login', { method: 'POST',
    headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: 'admin', password: 'pw123456' }) })).json();
  let web = await connect('client', login.token);
  await web.take('state');
  const state = id => web.msgs.findLast(m => m.t === 'tasks')?.tasks.find(t => t.id === id);
  const ev = (sessionId, event) => agent.send({ t: 'event', sessionId, event });
  const turn = (sid, event) => { ev(sid, { kind: 'status', state: 'running' }); ev(sid, event); ev(sid, { kind: 'status', state: 'idle' }); };
  // 她的判断轮按事项标题认（巡查可能同时叫她看别的事项）
  const sup = (title, attempts) => agent.take('sup_run', m => m.trigger === 'manager' && JSON.parse(m.prompt).title === title, attempts);
  const answer = (r, obj) => agent.send({ t: 'sup_done', roundId: r.roundId, ok: true, text: JSON.stringify(obj) });
  const notices = async sid => ((await web.request({ t: 'history', sessionId: sid })).events ?? []).filter(e => e.kind === 'notice').map(e => e.text);
  await web.request({ t: 'mem_set', text: '# 通用\n- 先说结论\n\n# 项目：proj\n- 默认终点：上线\n' });

  // 先开几个事项，各跑一轮
  const open = async (title, text, projectId = 'mac/p') => {
    const { task } = await web.request({ t: 'task_create', title, text, projectId, machineId: 'mac' });
    const sid = task.sessionIds[0];
    await agent.take('run', m => m.sessionId === sid);
    return { id: task.id, sid };
  };
  const A = await open('旧事项改按钮', '把按钮改绿');
  const B = await open('旧事项聊方案', '想想登录怎么做');
  const C = await open('随便问问', '今天周几', 'mac/chat');
  const D = await open('旧事项停着', '查一下日志');
  assert.ok(state(A.id).handoff && state(B.id).handoff && state(D.id).handoff, '新开的事项都由 Awen 看管');
  assert.ok(!state(C.id).handoff, '普通对话里的不记终点');
  for (const [x, title, text] of [[A, '旧事项改按钮', '看了代码'], [B, '旧事项聊方案', '看了现状'], [D, '旧事项停着', '查了一半']]) {
    turn(x.sid, { kind: 'report', status: 'done', text });
    answer(await sup(title), { action: 'none', reason: '先不动' });
  }
  turn(C.sid, { kind: 'report', status: 'done', text: '周一' });
  await sleep(300);

  // 改成上线前的旧数据：A、B、D 没有终点（以前没接手），B 还在讨论方案；然后重启 relay
  await stop();
  const dir = path.join(data, 'tasks');
  for (const f of fs.readdirSync(dir).filter(f => f.endsWith('.json'))) {
    const list = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8'));
    for (const t of list) {
      if (![A.id, B.id, D.id].includes(t.id)) continue;
      delete t.handoff;
      if (t.workLog) delete t.workLog.manager;
      if (t.id === B.id) t.workLog = { ...(t.workLog ?? {}), delivery: { phase: 'plan' } };
    }
    fs.writeFileSync(path.join(dir, f), JSON.stringify(list, null, 1));
  }
  relay = start();
  listen();
  await until(() => fetch('http://' + host + '/api/version').catch(() => false), '重启');
  web = await connect('client', login.token);
  const snap = await web.take('state');
  assert.ok(!snap.tasks.find(t => t.id === A.id).handoff, '（读进来的是没有终点的旧数据）');
  agent = await connect('agent', 'agtok-123456');
  hello();

  // A：电脑连上就补上项目默认终点，事项里一行，账上记一笔
  await until(() => state(A.id)?.handoff?.endpoint === 'deploy', 'A 补上终点');
  assert.equal(state(A.id).handoff.by, 'awen');
  assert.ok((await notices(A.sid)).some(x => /^Awen 负责到终点：/.test(x)), 'A 事项里一行终点');
  // B：补上终点但照旧在讨论
  await until(() => state(B.id)?.handoff?.endpoint === 'deploy', 'B 补上终点');
  assert.equal(state(B.id).discussing, true, 'B 照旧在讨论方案');
  // C：普通对话不补
  await sleep(300);
  assert.ok(!state(C.id).handoff, '普通对话里的事项不补终点');
  console.log('✔ 电脑连上：没有终点的旧事项补上项目默认终点（讨论中的照旧讨论），普通对话不补');

  // D：停着没人动的旧事项，巡查叫醒她看一眼
  // 巡查一件件过：别的事项先回不动
  let d1;
  while (true) {
    const r = await agent.take('sup_run', m => m.trigger === 'manager', 600);
    if (JSON.parse(r.prompt).title === '旧事项停着') { d1 = r; break; }
    answer(r, { action: 'none', reason: '等用户' });
  }
  assert.match(JSON.parse(d1.prompt).detail ?? '', /巡查/);
  assert.ok(JSON.parse(d1.prompt).endpoint, '她看得到补上的终点');
  answer(d1, { action: 'continue', text: '接着把日志查完', reason: '还没查完' });
  await agent.take('run', m => m.sessionId === D.sid && /接着把日志查完/.test(m.text));
  console.log('✔ 停着的旧事项：补上终点后巡查叫醒 Awen，她接着推');

  // A：你说话、执行 AI 做完整件事：Awen 验收，收尾关掉，聊天里交差
  web.send({ t: 'send', sessionId: A.sid, text: '改吧' });
  await agent.take('run', m => m.sessionId === A.sid);
  turn(A.sid, { kind: 'report', status: 'done', goalDone: true, commit, text: '按钮改绿了，已合进 main 并上线' });
  let a1;
  while (true) { a1 = await sup('旧事项改按钮', 600); if (/整件事做完/.test(JSON.parse(a1.prompt).why)) break; answer(a1, { action: 'none' }); }
  answer(a1, { action: 'done', reason: '线上核对过' });
  await until(() => state(A.id)?.status === 'closed', 'A 验收后收尾关掉');
  await until(() => web.msgs.filter(m => m.t === 'events').flatMap(m => m.events).some(e => e.kind === 'sup_msg' && e.result === A.id), 'A 聊天里交差');
  console.log('✔ 补上终点的旧事项：做完后 Awen 验收、收尾关掉、聊天里交差');

  // B：讨论中一轮结束、停下来问，Awen 都不推；看板写讨论中
  const before = agent.msgs.filter(m => m.t === 'sup_run' && m.trigger === 'manager' && JSON.parse(m.prompt).title === '旧事项聊方案').length;
  web.send({ t: 'send', sessionId: B.sid, text: '先讨论方案，先别动代码。登录用短信还是扫码' });
  await agent.take('run', m => m.sessionId === B.sid);
  turn(B.sid, { kind: 'report', status: 'needs_decision', text: '短信还是扫码？', options: ['短信', '扫码'] });
  await web.take('session', m => m.session.id === B.sid && m.session.pending?.kind === 'decision');
  web.send({ t: 'send', sessionId: B.sid, text: '扫码吧，再说说细节' });
  await agent.take('run', m => m.sessionId === B.sid);
  turn(B.sid, { kind: 'report', status: 'done', text: '扫码方案的细节写好了' });
  await sleep(1200);
  assert.equal(agent.msgs.filter(m => m.t === 'sup_run' && m.trigger === 'manager' && JSON.parse(m.prompt).title === '旧事项聊方案').length, before, '讨论期间不叫醒 Awen 推进');
  assert.match(state(B.id).board?.text ?? '', /讨论中，等你接着说/);
  // 开始实施：照常推进，到终点她验收收尾
  web.send({ t: 'send', sessionId: B.sid, text: '按这个方案开始实施' });
  await agent.take('run', m => m.sessionId === B.sid && /终点：/.test(m.text));
  assert.ok(!state(B.id).discussing);
  turn(B.sid, { kind: 'report', status: 'done', goalDone: true, commit, text: '扫码登录做完了，已上线' });
  let b1;
  while (true) { b1 = await sup('旧事项聊方案', 600); if (/整件事做完/.test(JSON.parse(b1.prompt).why)) break; answer(b1, { action: 'none' }); }
  answer(b1, { action: 'done', reason: '线上核对过' });
  await until(() => state(B.id)?.status === 'closed', 'B 验收后收尾关掉');
  console.log('✔ 讨论中的：Awen 不推、看板写讨论中；开始实施后照常推进，做完验收收尾');
} finally {
  await stop();
  fs.rmSync(data, { recursive: true, force: true });
}
