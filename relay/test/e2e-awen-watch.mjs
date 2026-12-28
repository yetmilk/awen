// node relay/test/e2e-awen-watch.mjs relay — Awen 每轮都看（2026-12-17）：
// 开事项就由 Awen 看管（12-21 起不再区分接不接手），一轮结束就叫醒她看下一步；终点按项目规矩、你开事项时的原话；改了电脑端的上线后马上重启电脑端，以新进程连上才算到终点。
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
const data = fs.mkdtempSync(path.join(os.tmpdir(), 'awen-watch-'));
const versionFile = path.join(data, 'VERSION');
fs.writeFileSync(versionFile, JSON.stringify({ commit: 'b'.repeat(40) }));
const relay = spawn(process.execPath, ['--import', 'tsx', 'src/server.ts'], {
  cwd: process.argv[2] || 'relay', stdio: ['ignore', 'pipe', 'pipe'],
  env: { ...process.env, ERRAND_VERSION_FILE: versionFile, AWEN_DIRECT_TASKS: 'on', AUTO_UPDATE_AGENTS: '0', WAIT_WAKE_TICK_MS: '100', WAIT_WAKE_MS: '500',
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

  // 1. 开事项就由 Awen 看管：终点按项目规矩（上线），每轮结束叫醒她看下一步；她说先不动，照常交结果
  const { task: talk } = await web.request({ t: 'task_create', title: '想想登录方案', text: '先聊聊登录方案', projectId: 'mac/p', machineId: 'mac' });
  const ts = talk.sessionIds[0];
  await agent.take('run', m => m.sessionId === ts);
  await until(() => state(talk.id)?.handoff?.endpoint === 'deploy', '开事项就有终点');
  assert.equal(state(talk.id).handoff.by, 'awen');
  assert.ok((await notices(ts)).some(x => /^Awen 负责到终点：/.test(x)), '事项里一行终点');
  turn(ts, { kind: 'report', status: 'done', text: '给了两个方案' });
  const c1 = await sup();
  const in1 = JSON.parse(c1.prompt);
  assert.match(in1.why, /还没到终点/);
  assert.match(in1.rules, /默认终点：上线/);
  assert.ok(in1.endpoint, '她看得到终点');
  answer(c1, { action: 'none', reason: '还在讨论' });
  await until(() => state(talk.id)?.statusText === '给了两个方案', '照常交结果');
  console.log('✔ 开事项就由 Awen 看管：终点按项目规矩，每轮结束她看一眼，说不动就照常交结果');

  // 2. 你在事项里说定了：照常推进，到她验收；合并部署由执行 AI 照规矩做，系统不替做
  shipped = true; // 模拟的分支状态：干净
  web.send({ t: 'send', sessionId: ts, text: '就用方案二，做吧' });
  await agent.take('run', m => m.sessionId === ts);
  turn(ts, { kind: 'report', status: 'done', goalDone: true, text: '本地测试通过' });
  // 对照终点看：只是本地做完，让它照项目规矩合并、部署
  const c2 = await sup();
  const in2 = JSON.parse(c2.prompt);
  assert.match(in2.why, /验收/);
  assert.ok(in2.facts.some(f => /线上（服务器）版本/.test(f)) && in2.facts.some(f => /电脑「Mac」在线，电脑端进程/.test(f)), JSON.stringify(in2.facts));
  answer(c2, { action: 'continue', text: '照规矩合进 main、部署，核对线上后报做完', reason: '还没上线' });
  const go = await agent.take('run', m => m.sessionId === ts);
  assert.equal(go.source, 'secretary');
  assert.match(go.text, /合并、部署照这个项目的规矩做/);
  assert.equal(ships, 0, '系统不替它推送');
  assert.ok(!agent.msgs.some(m => m.t === 'run' && /deploy\/deploy.sh/.test(m.text ?? '')), '系统不发部署指令');
  console.log('✔ 说定了：Awen 照终点验收，让执行 AI 照规矩合并部署（系统不替做），她看得到线上版本和电脑端进程');

  // 3. 执行 AI 部署好了、这次改了电脑端：Awen 重启电脑端（马上，不等空闲），新进程连上再叫她，她对照事实验收收尾
  turn(ts, { kind: 'report', status: 'done', goalDone: true, text: '已合进 main 并部署，线上是 cccc，改了 agent/' });
  const c3 = await sup();
  answer(c3, { action: 'restart_agent', reason: '改了 agent/' });
  const upd = await agent.take('self_update');
  assert.equal(upd.now, true);
  assert.equal(upd.restart, true);
  await until(() => /正在重启电脑端/.test(state(talk.id)?.statusText ?? ''), '在等重启');
  assert.notEqual(state(talk.id).status, 'closed');
  agent.ws.close();
  agent = await connect('agent', 'agtok-123456');
  hello(Date.now(), 'e'.repeat(40));
  const c3b = await sup();
  const in3 = JSON.parse(c3b.prompt);
  assert.match(in3.detail, /电脑端「Mac」重启了：新进程 .* 启动，跑的是 eeeeeeeeeeee/);
  answer(c3b, { action: 'done', reason: '线上是 cccc，电脑端新进程跑的是 eeee' });
  await until(() => state(talk.id)?.status === 'closed', '新进程连上、Awen 验收后收尾');
  console.log('✔ 改了电脑端：Awen 重启电脑端，新进程连上再叫她，她对照事实验收收尾');

  // 4. 已经做完的事项里你追问：答完 Awen 说不用再告诉你，关上、不再报一遍做完了
  const resultsBefore = web.msgs.filter(m => m.t === 'events').flatMap(m => m.events).filter(e => e.kind === 'sup_msg').length;
  web.send({ t: 'send', sessionId: ts, text: '这个改动影响手机端吗？' });
  await agent.take('run', m => m.sessionId === ts);
  turn(ts, { kind: 'report', status: 'done', goalDone: true, text: '不影响，手机端走的是另一套' });
  answer(await sup(), { action: 'done', quiet: true, reason: '追问答完了' });
  await until(() => state(talk.id)?.status === 'closed', '答完关上');
  await sleep(200);
  assert.equal(web.msgs.filter(m => m.t === 'events').flatMap(m => m.events).filter(e => e.kind === 'sup_msg').length, resultsBefore, '不再报一遍做完了');
  console.log('✔ 做完的事项里追问：答完 Awen 说不用再告诉你，关上不再报');

  // 5. 执行 AI 停下来问：叫醒 Awen；她觉得要你选，问题照原样交给你
  const { task: q } = await web.request({ t: 'task_create', title: '选颜色', text: '按钮用什么颜色好', projectId: 'mac/p', machineId: 'mac' });
  const qs = q.sessionIds[0];
  await agent.take('run', m => m.sessionId === qs);
  turn(qs, { kind: 'report', status: 'needs_decision', text: '用深绿还是浅绿？', options: ['深绿', '浅绿'] });
  const c5 = await sup();
  assert.match(JSON.parse(c5.prompt).why, /停下来问/);
  answer(c5, { action: 'none', reason: '要用户选' });
  await web.take('session', m => m.session.id === qs && m.session.pending?.kind === 'decision');
  assert.equal(state(q.id).handoff?.endpoint, 'deploy');
  console.log('✔ 停下来问：Awen 看过、要你选的原样交给你');

  // 7. 你开事项时说了“先别上线”：终点按你的原话收窄到合进 main（比项目默认窄）
  shipped = live = false;
  const { task: nar } = await web.request({ t: 'task_create', title: '改文案', text: '改一下首页文案，先别上线', projectId: 'mac/p', machineId: 'mac' });
  const ns = nar.sessionIds[0];
  await agent.take('run', m => m.sessionId === ns);
  await until(() => state(nar.id)?.handoff, '终点');
  assert.equal(state(nar.id).handoff.endpoint, 'main');
  turn(ns, { kind: 'report', status: 'done', goalDone: true, text: '改好了' });
  answer(await sup(), { action: 'none' });
  console.log('✔ 终点按你开事项的原话：先别上线 → 只合进 main');

  // 8. 重启没成（电脑端说更新失败）：不卡在“正在重启”，叫 Awen 看，她找你
  const { task: rs } = await web.request({ t: 'task_create', title: '改电脑端', text: '改一下电脑端，做完上线', projectId: 'mac/p', machineId: 'mac' });
  const r1 = rs.sessionIds[0];
  await agent.take('run', m => m.sessionId === r1);
  turn(r1, { kind: 'report', status: 'done', goalDone: true, text: '改好了，已部署' });
  answer(await sup(), { action: 'restart_agent', reason: '改了电脑端' });
  await agent.take('self_update');
  await until(() => /正在重启/.test(state(rs.id)?.statusText ?? ''), '在等重启');
  agent.send({ t: 'update_status', phase: 'failed', text: '主目录有没提交的改动' });
  const c8 = await sup();
  assert.match(JSON.parse(c8.prompt).detail, /没能重启：主目录有没提交的改动/);
  answer(c8, { action: 'ask', question: '电脑端没能重启：主目录有没提交的改动，要你看一下', reason: '要人处理' });
  await web.take('session', m => m.session.id === r1 && /没能重启/.test(m.session.pending?.text ?? ''));
  console.log('✔ 重启没成：不卡在“正在重启”，Awen 看过找你');
} finally {
  relay.kill();
  fs.rmSync(data, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }); // relay 退出前还在写，多试几次，不然会盖住真正的结果
}
