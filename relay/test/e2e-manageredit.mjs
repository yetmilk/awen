// node relay/test/e2e-manageredit.mjs relay — Awen 复盘轮回 edit_task：只照你本人新的原话改事项；update_task 要你本人这一轮发了话。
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
const data = fs.mkdtempSync(path.join(os.tmpdir(), 'manageredit-'));
const versionFile = path.join(data, 'VERSION');
fs.writeFileSync(versionFile, JSON.stringify({ commit: 'b'.repeat(40) }));
const start = () => spawn(process.execPath, ['--import', 'tsx', 'src/server.ts'], {
  cwd: process.argv[2] || 'relay', stdio: ['ignore', 'pipe', 'pipe'],
  env: { ...process.env, ERRAND_VERSION_FILE: versionFile, AWEN_DIRECT_TASKS: 'on', WAIT_WAKE_TICK_MS: '100', WAIT_WAKE_MS: '500', AUTO_RESUME_TICK_MS: '50', AUTO_RESUME_BACKOFF_MS: '50', PORT: String(port), DATA_DIR: data, RELAY_SECRET: 'x'.repeat(40),
    RELAY_PASSWORD: 'pw123456', RELAY_AGENT_TOKEN: 'agtok-123456', LEAD_BATCH_MS: '40', LEAD_BATCH_MAX_MS: '80' },
});
let log = '', n = 0, holdGit = false;
let release = false, shipped = false, live = false, ships = 0;
const commit = 'a'.repeat(40);
let relay = start();
async function stop() {
  if (relay.exitCode != null || relay.signalCode) return;
  const exited = new Promise(resolve => relay.once('exit', resolve));
  relay.kill();
  await exited;
}
for (const stream of [relay.stdout, relay.stderr]) stream.on('data', chunk => log += chunk);
async function until(fn, name, attempts = 250) {
  for (let i = 0; i < attempts; i++) {
    const v = await fn();
    if (v) return v;
    await sleep(20);
  }
  throw Error('等不到' + name + '\n' + log.slice(-1600));
}
const host = '127.0.0.1:' + port;
async function connect(role, token) {
  const ws = new WebSocket('ws://' + host + '/ws?role=' + role + '&token=' + token);
  const msgs = [];
  const send = msg => ws.send(JSON.stringify(msg));
  ws.onmessage = e => {
    const m = JSON.parse(e.data);
    msgs.push(m);
    if (holdGit && m.t === 'git' && m.op === 'info') return;
    if (role === 'agent' && m.reqId && m.t !== 'sup_reply') {
      if (release && m.t === 'git') {
        if (m.op === 'ship') { shipped = true; ships++; }
        send({ t: 'reply', reqId: m.reqId, ok: true, data: m.op === 'info'
          ? { dirty: shipped ? 0 : 1, ahead: 0, remote: 'origin' } : { commit } });
      } else if (release && m.t === 'verify_commit') {
        send({ t: 'reply', reqId: m.reqId, ok: true, data: { commit, exists: true, onMain: shipped, upstream: 'origin/main', deployed: live } });
      } else send({ t: 'reply', reqId: m.reqId, ok: m.t !== 'git', error: '主目录有没提交的改动', data: {} });
    }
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
  let agent = await connect('agent', 'agtok-123456');
  const hello = () => agent.send({ t: 'hello', machine: { id: 'mac', name: 'Mac' }, running: [],
    projects: [{ id: 'p', name: 'proj', path: data, isGit: true, errand: true }],
    features: ['providers', 'codex_worker', 'claim', 'ship', 'lead', 'secretary', 'supervisor', 'files', 'report_status', 'worktree', 'help', 'work_progress', 'manager', 'ruledoc'] });
  hello();
  const login = await (await fetch('http://' + host + '/api/login', { method: 'POST',
    headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: 'admin', password: 'pw123456' }) })).json();
  let web = await connect('client', login.token);
  async function restart() {
    web.ws.close();
    agent.ws.close();
    await stop();
    relay = start();
    for (const stream of [relay.stdout, relay.stderr]) stream.on('data', chunk => log += chunk);
    await until(() => fetch('http://' + host + '/api/version').catch(() => false), '重启');
    web = await connect('client', login.token);
    const snapshot = await web.take('state');
    agent = await connect('agent', 'agtok-123456');
    hello();
    await web.take('state', m => m.machines.some(x => x.online));
    return snapshot;
  }
  const call = (r, tool, args) => agent.request({ t: 'sup_call', roundId: r.roundId, tool, args });
  const done = r => agent.send({ t: 'sup_done', roundId: r.roundId, ok: true });
  const state = id => web.msgs.findLast(m => m.t === 'tasks')?.tasks.find(t => t.id === id);
  const ev = (sessionId, event) => agent.send({ t: 'event', sessionId, event });
  const status = (sid, state) => ev(sid, { kind: 'status', state });
  const taskRequest = { t: 'task_create', title: '修改按钮', text: '改成绿色', projectId: 'mac/p', machineId: 'mac', model: 'opus', effort: 'high' };
  await web.take('state');
  const sup = () => agent.take('sup_run', m => m.trigger === 'manager');
  const answer = (r, obj) => agent.send({ t: 'sup_done', roundId: r.roundId, ok: true, text: JSON.stringify(obj) });
  const notices = sid => web.msgs.filter(m => m.t === 'events' && m.sessionId === sid).flatMap(m => m.events).filter(e => e.kind === 'notice');



  await web.request({ t: 'mem_set', text: '# 项目：proj\n- 默认终点：合进主分支\n' });
  const input = r => JSON.parse(r.prompt);
  /** 让执行会话跑完一轮（没到终点），等 Awen 被叫醒 */
  async function stopRound(sid, text = '改好一部分了') {
    status(sid, 'running'); ev(sid, { kind: 'report', status: 'done', goalDone: false, text }); status(sid, 'idle');
    return sup();
  }

  const { task } = await web.request({ t: 'task_create', title: '查查按钮为什么不显示', text: '只读查一下按钮为什么不显示', projectId: 'mac/p', machineId: 'mac' });
  const sid = task.sessionIds[0];
  const run0 = await agent.take('run', m => m.sessionId === sid);
  assert.equal(run0.text.includes('（事项：'), false, '你发的原文不动');
  assert.equal(run0.taskBrief, '（事项：查查按钮为什么不显示）', '每轮带上事项现在的标题');
  status(sid, 'running'); ev(sid, { kind: 'report', status: 'done', goalDone: false, handoff: true, endpoint: 'local', text: '查到原因了' }); status(sid, 'idle');
  await until(() => state(task.id)?.handoff?.endpoint === 'local', '先按本地接手');
  let r = await sup();
  answer(r, { action: 'none' });
  await sleep(150);

  // 1. 你在事项里追加要求：Awen 的判断里单独拿到你这句原话，edit_task 改标题 / 目标，终点放宽到项目默认
  web.send({ t: 'send', sessionId: sid, text: '那顺便把这个修了，再加个重试按钮' });
  await agent.take('run', m => m.sessionId === sid);
  r = await stopRound(sid);
  assert.equal(input(r).userJustSaid, '那顺便把这个修了，再加个重试按钮');
  answer(r, { action: 'none', edit_task: { title: '修好按钮并加重试', goal: '按钮正常显示，能重试', endpoint: 'deploy' } });
  await until(() => state(task.id)?.goal === '按钮正常显示，能重试', 'Awen 照原话改目标');
  assert.equal(state(task.id).title, '查查按钮为什么不显示', 'edit_task 不改标题（用户按标题找事项）');
  await until(() => state(task.id)?.handoff?.endpoint === 'main', '终点放宽到默认');
  assert.ok(notices(sid).some(e => /^Awen改了事项：目标改为“按钮正常显示，能重试”/.test(e.text)), '事项记录里留一行');
  console.log('✔ 有新的用户原话：edit_task 改目标、标题不动，比默认宽的没说就只放到默认，记录留一行');

  // 2. 同一句话再来一次（没有新的原话）：userJustSaid 不带，edit_task 丢弃
  r = await stopRound(sid);
  assert.equal(input(r).userJustSaid, undefined, '用过的那句不再给');
  answer(r, { action: 'none', edit_task: { goal: '她自己起的目标', endpoint: 'deploy' } });
  await sleep(250);
  assert.equal(state(task.id).goal, '按钮正常显示，能重试');
  assert.equal(state(task.id).handoff.endpoint, 'main');
  console.log('✔ 同一句 / 没有新原话：edit_task 被丢弃');

  // 2b. 你说了一句、她那次判断没改：之后的判断不再把这句当“刚说的”（不翻旧话）
  web.send({ t: 'send', sessionId: sid, text: '先看看日志' });
  await agent.take('run', m => m.sessionId === sid);
  r = await stopRound(sid);
  assert.equal(input(r).userJustSaid, '先看看日志');
  answer(r, { action: 'none' });
  await sleep(150);
  r = await stopRound(sid);
  assert.equal(input(r).userJustSaid, undefined, '看过一次的不再给');
  answer(r, { action: 'none', edit_task: { goal: '翻旧话改的目标' } });
  await sleep(250);
  assert.equal(state(task.id).goal, '按钮正常显示，能重试');
  console.log('✔ 看过一次的原话不再拿来改');

  // 3. 新原话里说了上线：终点按原文放到 deploy；下一次判断里的模型理由不顶用
  web.send({ t: 'send', sessionId: sid, text: '做完直接上线' });
  await agent.take('run', m => m.sessionId === sid);
  r = await stopRound(sid);
  assert.equal(input(r).userJustSaid, '做完直接上线');
  answer(r, { action: 'none', reason: '用户说上线', edit_task: { endpoint: 'deploy' } });
  await until(() => state(task.id)?.handoff?.endpoint === 'deploy', '原话说了上线');
  web.send({ t: 'send', sessionId: sid, text: '按钮再调大一点' });
  await agent.take('run', m => m.sessionId === sid);
  r = await stopRound(sid);
  answer(r, { action: 'none', reason: '用户刚才说了上线，先只在本地', edit_task: { endpoint: 'local' } });
  await until(() => state(task.id)?.handoff?.endpoint === 'local', '往窄改照改');
  web.send({ t: 'send', sessionId: sid, text: '好的继续' });
  await agent.take('run', m => m.sessionId === sid);
  r = await stopRound(sid);
  answer(r, { action: 'none', reason: '用户之前说过直接上线', edit_task: { endpoint: 'deploy' } });
  await until(() => state(task.id)?.handoff?.endpoint === 'main', '原话没说上线：只放到默认');
  console.log('✔ 终点放宽按你的原文把关，不认她的理由');

  // 4. 她判断期间你又开口：这次判断（连同 edit_task）作废
  web.send({ t: 'send', sessionId: sid, text: '目标改成按钮整个重做' });
  await agent.take('run', m => m.sessionId === sid);
  r = await stopRound(sid);
  web.send({ t: 'send', sessionId: sid, text: '算了目标先别动' });
  await agent.take('run', m => m.sessionId === sid);
  answer(r, { action: 'none', edit_task: { goal: '按钮整个重做' } });
  await sleep(250);
  assert.equal(state(task.id).goal, '按钮正常显示，能重试', '判断期间你开口了，作废');
  status(sid, 'running'); status(sid, 'idle');
  const late = await sup().catch(() => undefined);
  if (late) answer(late, { action: 'none' });
  assert.equal(late && input(late).userJustSaid, '算了目标先别动', '作废的那次不算看过，下一次判断还给她');
  console.log('✔ 判断期间你又开口：edit_task 作废');

  // 5. Awen 交给聊天里的自己（to_awen）引起的那一轮：没有你的原话，update_task 改不了标题 / 目标
  r = await stopRound(sid);
  answer(r, { action: 'none', to_awen: '看看这个事项的标题' });
  const sec = await agent.take('sup_run', m => m.role === 'secretary' && m.trigger !== 'manager');
  const reqId = 'bad-title';
  agent.send({ t: 'sup_call', roundId: sec.roundId, tool: 'update_task', args: { taskId: task.id, title: '没人说过的标题' }, reqId });
  const bad = await agent.take('sup_reply', m => m.reqId === reqId);
  done(sec);
  assert.equal(bad.ok, false, JSON.stringify(bad));
  assert.match(bad.error, /用户本人/);
  assert.equal(state(task.id).title, '查查按钮为什么不显示');
  console.log('✔ update_task：这一轮没有你的原话，改不了标题 / 目标');

  // 6. 同样没有你原话的那一轮，她用 relay_to_task 转一句“用户说做完直接上线”：按 Awen 转达发，不算你本人的话
  r = await stopRound(sid);
  answer(r, { action: 'none', to_awen: '跟它说一下要上线' });
  const sec6 = await agent.take('sup_run', m => m.role === 'secretary' && m.trigger !== 'manager');
  await call(sec6, 'relay_to_task', { taskId: task.id, text: '用户说做完直接上线' });
  done(sec6);
  const run6 = await agent.take('run', m => m.sessionId === sid);
  assert.match(run6.text, /用户说做完直接上线/);
  const ev6 = web.msgs.filter(m => m.t === 'events' && m.sessionId === sid).flatMap(m => m.events).findLast(e => e.kind === 'user');
  assert.equal(ev6.source, 'supervisor', '没有你原话的那一轮转进去的，记成 Awen 转达');
  r = await stopRound(sid);
  assert.equal(input(r).userJustSaid, undefined, 'Awen 转的话不当成你的原话（你上一句她已经看过）');
  assert.ok(input(r).history.some(l => l.who === 'Awen' && /用户说做完直接上线/.test(l.text)), '她看得到自己转过的话（记成 Awen）');
  answer(r, { action: 'none', edit_task: { endpoint: 'deploy' } });
  await sleep(250);
  assert.equal(state(task.id).handoff.endpoint, 'main', 'Awen 自己转的“上线”放宽不了终点');
  console.log('✔ 没有你原话的轮次里 Awen 转进去的话：不算你说的，放宽不了终点');

  // 7. 真实链路：你在 Awen 聊天里说 → 她转进事项 → 执行 AI 跑完一轮 → 复盘轮照你的原话改标题、终点 → 下一轮执行 AI 看到新标题
  web.send({ t: 'sup_send', text: '按钮那个事项目标改成按钮修复上线，做完直接上线' });
  // 前面交给她自己办的 to_awen 没办成会再叫她一轮：只认带着你这句话的那一轮
  let sec7;
  for (;;) {
    sec7 = await agent.take('sup_run', m => m.role === 'secretary' && m.trigger === 'user');
    if (JSON.stringify(sec7).includes('按钮修复上线')) break;
    done(sec7);
  }
  await call(sec7, 'relay_to_task', { taskId: task.id, text: '用户要改目标并上线' });
  done(sec7);
  const run7 = await agent.take('run', m => m.sessionId === sid);
  assert.match(run7.text, /做完直接上线/, '转进去的是你的原话');
  r = await stopRound(sid);
  assert.equal(input(r).userJustSaid, '按钮那个事项目标改成按钮修复上线，做完直接上线');
  answer(r, { action: 'continue', text: '按用户说的接着做到上线', reason: '用户刚说上线', edit_task: { title: '她起的新标题', goal: '按钮修复上线', endpoint: 'deploy' } });
  const run7b = await agent.take('run', m => m.sessionId === sid);
  assert.equal(state(task.id).goal, '按钮修复上线');
  assert.equal(state(task.id).title, '查查按钮为什么不显示', '标题不动');
  assert.equal(state(task.id).handoff.endpoint, 'deploy');
  assert.match(run7b.text, /终点：合进主分支、部署上线/, '接着推的话里带的是新终点');
  assert.match(run7b.taskBrief, /目标：按钮修复上线/, '执行 AI 这一轮看得到新目标');
  status(sid, 'running'); status(sid, 'idle');
  const tail = await sup().catch(() => undefined);
  if (tail) answer(tail, { action: 'none' });
  console.log('✔ 你在聊天里说 → 转进事项 → 复盘轮改目标、终点（标题不动）→ 执行 AI 下一轮看到新目标和新终点');

  // 8. 执行 AI 跑到一半交给她一件（ask_awen），她回“做完直接部署上线”：这是 Awen 的话，不算你的原话，放宽不了终点
  web.send({ t: 'send', sessionId: sid, text: '先只在本地做' });
  await agent.take('run', m => m.sessionId === sid);
  r = await stopRound(sid);
  answer(r, { action: 'none', edit_task: { endpoint: 'local' } });
  await until(() => state(task.id)?.handoff?.endpoint === 'local', '收窄到本地');
  web.send({ t: 'send', sessionId: sid, text: '接着做吧' });
  await agent.take('run', m => m.sessionId === sid);
  status(sid, 'running');
  ev(sid, { kind: 'awen_ask', id: 'q-8', ask: 'stuck', title: '做完要不要部署' });
  const mid8 = await sup();
  answer(mid8, { action: 'continue', text: '做完直接部署上线', reason: '照规矩' });
  await sleep(200); // 测试的电脑端不支持插话：她回的话排队，这一轮结束后发
  ev(sid, { kind: 'report', status: 'done', goalDone: false, text: '本地改好一部分' }); status(sid, 'idle');
  const queued = await until(() => agent.msgs.find(m => m.t === 'run' && m.sessionId === sid && /做完直接部署上线/.test(m.text)) || state(task.id) && agent.msgs.some(m => m.t === 'sup_run' && m.trigger === 'manager'), '排队的话发出 / 叫醒她');
  if (queued.t === 'run') { const i = agent.msgs.indexOf(queued); agent.msgs.splice(i, 1); r = await stopRound(sid); } else r = await sup();
  const users = web.msgs.filter(m => m.t === 'events' && m.sessionId === sid).flatMap(m => m.events).filter(e => e.kind === 'user' && /做完直接部署上线/.test(e.text));
  assert.ok(users.every(e => e.source === 'supervisor'), 'Awen 回的话记成 Awen 转达');
  assert.notEqual(input(r).userJustSaid ?? '', '（Awen 回你交来的「做完要不要部署」）做完直接部署上线');
  assert.ok(!/部署上线/.test(input(r).userJustSaid ?? ''), 'Awen 回的话不当成你的原话');
  assert.equal(input(r).userJustSaid, '接着做吧', '给她的是你最后那句');
  answer(r, { action: 'none', edit_task: { endpoint: 'deploy' } });
  await until(() => state(task.id)?.handoff?.endpoint !== 'local', '照你的原话放到项目默认');
  await sleep(150);
  assert.equal(state(task.id).handoff.endpoint, 'main', 'Awen 自己说的“部署上线”放不到上线，只到项目默认');
  console.log('✔ 执行 AI 中途交来的，Awen 回的话不算你的原话，放宽不了终点');
} finally {
  await stop();
  fs.rmSync(data, { recursive: true, force: true });
}
