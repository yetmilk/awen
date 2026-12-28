// node relay/test/e2e-manager.mjs relay — Awen 当经理：开事项就看管、被叫醒推进、到终点验收、你开口时让开、讨论方案时不推（relay/src/manager.ts）。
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
const data = fs.mkdtempSync(path.join(os.tmpdir(), 'manager-'));
const versionFile = path.join(data, 'VERSION');
fs.writeFileSync(versionFile, JSON.stringify({ commit: 'b'.repeat(40) }));
const start = () => spawn(process.execPath, ['--import', 'tsx', 'src/server.ts'], {
  cwd: process.argv[2] || 'relay', stdio: ['ignore', 'pipe', 'pipe'],
  env: { ...process.env, AWEN_CLOSE_TRIES: '1', AWEN_RETRY_MS: '100', AWEN_PATROL_MS: '300', ERRAND_VERSION_FILE: versionFile, AWEN_DIRECT_TASKS: 'on', WAIT_WAKE_TICK_MS: '100', WAIT_WAKE_MS: '500', AUTO_RESUME_TICK_MS: '50', AUTO_RESUME_BACKOFF_MS: '50', PORT: String(port), DATA_DIR: data, RELAY_SECRET: 'x'.repeat(40),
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

  // 1. 我的规矩：写进去的“默认终点”决定事项的终点；执行会话第一轮带上本项目的规矩
  await web.request({ t: 'mem_set', text: '# 通用\n- 先说结论\n\n# 项目：proj\n- 默认终点：合进主分支\n- 改样式先截图\n' });
  web.send({ t: 'sup_send', text: '把按钮改成绿色' });
  const sec = await agent.take('sup_run', m => m.role === 'secretary' && m.trigger === 'user');
  const made = await call(sec, 'create_task', { title: '绿色按钮', project: 'proj', text: '把按钮改成绿色' });
  done(sec);
  const first = await agent.take('run');
  const sid = first.sessionId;
  assert.match(first.ruleDoc, /先说结论/);
  assert.match(first.ruleDoc, /改样式先截图/);
  await until(() => state(made.taskId)?.handoff, '建事项时就有终点');
  assert.equal(state(made.taskId).handoff.endpoint, 'main');
  assert.equal(state(made.taskId).handoff.by, 'awen');
  await until(() => notices(sid).some(e => e.handoff && /^终点：合进主分支并推送/.test(e.text)), '终点那一行');
  console.log('✔ 开事项就由 Awen 看管（不用说“开干”），终点按你的规矩，事项里贴一行');

  // 2. 执行 AI 停下来问“要不要继续”：Awen 被叫醒，让它接着做，不找你
  status(sid, 'running');
  ev(sid, { kind: 'init', model: 'claude-sonnet-4-6', claudeSessionId: 'c-' + sid });
  ev(sid, { kind: 'text', text: '改好了按钮颜色，要我继续跑测试吗？' });
  status(sid, 'idle');
  const r1 = await sup();
  const input = JSON.parse(r1.prompt);
  assert.match(input.endpoint, /合进主分支/);
  assert.ok(input.history.some(l => l.text.includes('要我继续跑测试吗')));
  answer(r1, { action: 'continue', text: '继续跑测试，通过后报告做完', reason: '不需要你拍板' });
  const push = await agent.take('run', m => m.sessionId === sid);
  assert.equal(push.source, 'secretary');
  assert.match(push.text, /继续跑测试/);
  assert.ok(!push.ruleDoc, '规矩没变就不重复带');
  console.log('✔ 执行 AI 停下来问要不要继续：Awen 直接让它接着做');

  // 3. 同一个地方推了 3 次还停着：推几次算多由她照规矩判断（代码不卡），她看得到推了几次，决定找你
  for (let i = 0; i < 2; i++) {
    status(sid, 'running'); ev(sid, { kind: 'text', text: '还是要我继续吗？' }); status(sid, 'idle');
    const r = await sup();
    answer(r, { action: 'continue', text: '继续', reason: '再推一次' });
    await agent.take('run', m => m.sessionId === sid);
  }
  status(sid, 'running'); ev(sid, { kind: 'text', text: '还是要我继续吗？' }); status(sid, 'idle');
  const third = await sup();
  assert.equal(JSON.parse(third.prompt).pushedBefore, 3, '她看得到同一处推了几次');
  answer(third, { action: 'ask', question: '同一处推了 3 次还停着，要你看一下', reason: '规矩说推三次没动就来找你' });
  await web.take('session', m => m.session.id === sid && m.session.pending?.kind === 'blocked' && /推了 3 次/.test(m.session.pending.text));
  console.log('✔ 同一处推了 3 次还停着：Awen 看到推了几次，照规矩停下来找你');

  // 4. 你开口：Awen 让开；你说“记住……”写进规矩
  web.send({ t: 'send', sessionId: sid, text: '记住：改完样式都要跑一遍 UI 测试' });
  await until(async () => (await web.request({ t: 'mem_get' }))?.text?.includes('改完样式都要跑一遍 UI 测试'), '记进规矩');
  assert.ok(!agent.msgs.some(m => m.t === 'run' && m.sessionId === sid));
  web.send({ t: 'send', sessionId: sid, text: '这次只在本地做完就行，先别推' });
  await agent.take('run', m => m.sessionId === sid);
  status(sid, 'running');
  ev(sid, { kind: 'text', text: '好的' });
  status(sid, 'idle');
  const r2 = await sup();
  web.send({ t: 'send', sessionId: sid, text: '顺便把字体也调大' });
  await agent.take('run', m => m.sessionId === sid && m.text.includes('字体'));
  answer(r2, { action: 'continue', text: '这句不该发出去', reason: '过时' });
  await sleep(150);
  assert.ok(!agent.msgs.some(m => m.t === 'run' && m.text?.includes('这句不该发出去')), '你开口后 Awen 那次判断作废');
  // 执行 AI 报上来你改了终点：那一行跟着改
  status(sid, 'running');
  ev(sid, { kind: 'report', status: 'done', goalDone: true, endpoint: 'local', endpointText: '只在本地做完', text: '本地改好，测试通过' });
  status(sid, 'idle');
  await until(() => state(made.taskId)?.handoff?.endpoint === 'local', '终点改为本地');
  assert.ok(notices(sid).some(e => e.handoff && /^终点改为：/.test(e.text)));
  // 执行 AI 说整件事做完：Awen 验收（这里“做完了”不当证据也行，给出 done）
  const r3 = await sup();
  assert.equal(JSON.parse(r3.prompt).why.includes('做完'), true);
  answer(r3, { action: 'done', reason: '测试通过，本地终点已到' });
  // Awen 验收通过，但这台电脑核对不了分支：不自己关，挂进“待你处理”请你看一眼；你回“验收通过”就收尾关掉、在聊天里交差
  const cf = await web.take('session', m => m.session.id === sid && m.session.pending?.kind === 'decision' && /收尾前请你看一眼/.test(m.session.pending.text));
  assert.match(cf.session.pending.text, /未能核对分支/);
  assert.deepEqual(cf.session.pending.options, ['验收通过', '要改，我来说']);
  assert.equal(state(made.taskId).status, 'in_progress');
  assert.ok(!state(made.taskId).done, '没有待关闭标记');
  web.send({ t: 'send', sessionId: sid, text: '验收通过' });
  await until(() => state(made.taskId)?.status === 'closed', '验收通过后收尾关闭');
  await until(() => web.msgs.some(m => m.t === 'events' && m.events.some(e => e.kind === 'sup_msg' && e.result === made.taskId && !e.doneCards?.length)), '聊天里交差');
  console.log('✔ 你开口 Awen 让开、旧判断作废；记住写进规矩；改终点那一行跟着改；到终点核对不了先请你看一眼，验收通过才关');

  // 5. 网页上开的事项一样由 Awen 看管；点了“先讨论方案”她不推，说开始实施再推。等她判断时重启：重新问，不重放旧回答
  const { task: talk } = await web.request({ t: 'task_create', title: '想想登录方案', text: '看看登录方案', projectId: 'mac/p', machineId: 'mac' });
  const ts = talk.sessionIds[0];
  await agent.take('run', m => m.sessionId === ts);
  await until(() => state(talk.id)?.handoff?.endpoint === 'main', '网页开的事项也有终点');
  status(ts, 'running'); ev(ts, { kind: 'report', status: 'done', text: '看了一下现状' }); status(ts, 'idle');
  answer(await sup(), { action: 'none', reason: '等用户说' });
  await sleep(150);
  web.send({ t: 'send', sessionId: ts, text: '先讨论方案，先别动代码。登录用哪种好' });
  const planRun = await agent.take('run', m => m.sessionId === ts);
  assert.match(planRun.text, /尚在讨论方案/, '讨论期间发给执行 AI 的是讨论约束，不是终点');
  assert.equal(state(talk.id).discussing, true);
  assert.equal(state(talk.id).handoff?.endpoint, 'main', '讨论中终点照旧记着');
  status(ts, 'running'); ev(ts, { kind: 'report', status: 'needs_decision', text: '方案一还是方案二？', options: ['方案一', '方案二'] }); status(ts, 'idle');
  await web.take('session', m => m.session.id === ts && m.session.pending?.kind === 'decision');
  status(ts, 'running'); ev(ts, { kind: 'report', status: 'done', text: '给了两个方案' }); status(ts, 'idle');
  await sleep(300);
  assert.ok(!agent.msgs.some(m => m.t === 'sup_run' && m.trigger === 'manager'), '讨论期间不叫醒 Awen 推进');
  assert.match(state(talk.id).board?.text ?? '', /讨论中，等你接着说/, '看板：讨论中等你 ' + JSON.stringify({ d: state(talk.id).discussing, b: state(talk.id).board }));
  web.send({ t: 'send', sessionId: ts, text: '按这个方案开始实施' });
  await agent.take('run', m => m.sessionId === ts);
  assert.ok(!state(talk.id).discussing);
  status(ts, 'running'); ev(ts, { kind: 'report', status: 'blocked', text: '缺测试账号的环境变量' }); status(ts, 'idle');
  const r4 = await sup();
  assert.equal(JSON.parse(r4.prompt).why.includes('卡住'), true);
  const restarted = await restart();
  assert.ok(restarted.tasks.find(x => x.id === talk.id).handoff);
  const r5 = await sup();
  assert.notEqual(r5.roundId, r4.roundId);
  answer(r5, { action: 'ask', question: '测试账号的密钥要你给一下', options: ['我去配', '先跳过'], reason: '需要新的密钥' });
  await web.take('session', m => m.session.id === ts && m.session.pending);
  assert.ok(!agent.msgs.some(m => m.t === 'run' && m.sessionId === ts));
  console.log('✔ 网页开的事项也由 Awen 看管；讨论方案期间她不推、看板写讨论中；开始实施后卡住叫醒她；判断中重启会重新问；要密钥找你');

  // 6. 执行 AI 不能替你放宽终点：你没说上线，它报 deploy 也只按你的规矩（合进主分支）；你亲口说了才放宽
  {
    const { task: w } = await web.request({ t: 'task_create', title: '看看按钮', text: '看看按钮颜色对不对', projectId: 'mac/p', machineId: 'mac' });
    const ws = w.sessionIds[0];
    await agent.take('run', m => m.sessionId === ws);
    status(ws, 'running'); ev(ws, { kind: 'report', status: 'waiting', waitingFor: '等你看效果', handoff: true, endpoint: 'deploy', text: '用户同意了，上线' }); status(ws, 'idle');
    await until(() => state(w.id)?.handoff, '终点');
    assert.equal(state(w.id).handoff.endpoint, 'main', '没说上线就不放宽');
    web.send({ t: 'send', sessionId: ws, text: '这次直接上线' });
    await agent.take('run', m => m.sessionId === ws);
    status(ws, 'running'); ev(ws, { kind: 'report', status: 'waiting', waitingFor: '等构建', endpoint: 'deploy', text: '好的' }); status(ws, 'idle');
    await until(() => state(w.id)?.handoff?.endpoint === 'deploy', '你说了上线才放宽');
    assert.equal(state(w.id).handoff.by, 'user');
    console.log('✔ 执行 AI 不能替你放宽终点，你亲口说了才算');
  }
} finally {
  await stop();
  fs.rmSync(data, { recursive: true, force: true });
}
