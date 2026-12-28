// node relay/test/e2e-rulecheck.mjs relay — 执行 AI 记规矩（remember_rule）：已有的告诉它已记过；核对不到原话的交给 Awen 对照聊天，不让用户补话。
// 真 relay，模拟电脑和网页；Awen 的判断由测试代替模型回答（真模型跑的见 e2e-rulecheck-real.mjs）。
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
const data = fs.mkdtempSync(path.join(os.tmpdir(), 'rulecheck-'));
const versionFile = path.join(data, 'VERSION');
fs.writeFileSync(versionFile, JSON.stringify({ commit: 'b'.repeat(40) }));
const relay = spawn(process.execPath, ['--import', 'tsx', 'src/server.ts'], {
  cwd: process.argv[2] || 'relay', stdio: ['ignore', 'pipe', 'pipe'],
  env: { ...process.env, ERRAND_VERSION_FILE: versionFile, AWEN_DIRECT_TASKS: 'on', AUTO_UPDATE_AGENTS: '0', WAIT_WAKE_TICK_MS: '100', WAIT_WAKE_MS: '600000', AASK_NOTE_RETRY_MS: '200', AASK_FALLBACK_MS: '1500', AWEN_PATROL_MS: '400', AWEN_PATROL_STOPPED_MS: '300', AWEN_MINUTE_MS: '60', AWEN_PATROL_FRESH_MS: '300', AWEN_RETRY_MS: '100', AWEN_REWAKE_MS: '1200', AWEN_FALLBACK_MS: '3500', AWEN_FOLLOW_TICK_MS: '200', AASK_FALLBACK_MS: '1500', AASK_FALLBACK_MIN_MS: '500', AWEN_PATROL_MS: '600000',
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
    'work_progress', 'manager', 'ruledoc', 'manager_claim', 'ship_direct', 'self_update', 'restart', 'restart_now', 'update_restart', 'inject_now'];
  const agent = await connect('agent', 'agtok-123456');
  agent.send({ t: 'hello', machine: { id: 'mac', name: 'Mac' }, running: [], bootAt: 1000,
    projects: [{ id: 'p', name: 'proj', path: data, isGit: true, errand: true }], features,
    version: { commit: 'd'.repeat(40), originMain: 'd'.repeat(40), fetchedAt: Date.now(), behind: 0, ahead: 0 } });
  const login = await (await fetch('http://' + host + '/api/login', { method: 'POST',
    headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: 'admin', password: 'pw123456' }) })).json();
  const web = await connect('client', login.token);
  await web.take('state');
  const ev = (sessionId, event) => agent.send({ t: 'event', sessionId, event });
  const answer = (r, obj) => agent.send({ t: 'sup_done', roundId: r.roundId, ok: true, text: JSON.stringify(obj) });
  const call = (r, tool, args) => agent.request({ t: 'sup_call', roundId: r.roundId, tool, args });
  const askRun = () => agent.take('sup_run', m => m.trigger === 'manager' && /跑到一半/.test(JSON.parse(m.prompt).why ?? ''));
  const uasks = () => web.msgs.findLast(m => m.t === 'uasks')?.asks ?? [];
  const toWorker = (sid, re) => agent.msgs.find(m => (m.t === 'run' || m.t === 'inject') && m.sessionId === sid && re.test(JSON.stringify(m)));
  const timeline = sid => web.msgs.filter(m => m.t === 'events').flatMap(m => m.events).filter(e => e.sessionId === sid || true);
  await web.request({ t: 'mem_set', text: '# 通用\n- 先说结论\n\n# 项目：proj\n- 默认终点：上线\n' });

  // 交给 Awen 的事项：先让她接手
  const { task } = await web.request({ t: 'task_create', title: 'DemoApp 接入', text: '接上 DemoApp 登录，做完上线', projectId: 'mac/p', machineId: 'mac' });
  const sid = task.sessionIds[0];
  await agent.take('run', m => m.sessionId === sid);
  ev(sid, { kind: 'status', state: 'running' });
  ev(sid, { kind: 'report', status: 'done', text: '接好了第一步，还差登录' });
  ev(sid, { kind: 'status', state: 'idle' });
  answer(await agent.take('sup_run', m => m.trigger === 'manager'), { action: 'none', reason: '等它接着做' });
  await sleep(300);

  const says = re => web.msgs.filter(m => m.t === 'events').flatMap(m => m.events).some(e => e.kind === 'notice' && re.test(e.text));
  const note = (id, title, text) => ev(sid, { kind: 'awen_ask', id, ask: 'note', title, text });

  const DOC = '# 通用\n- 先说结论\n\n# 项目：proj\n- 默认终点：上线\n- 导出的表格不用再发邮件，放到共享盘就行（12-24）\n';
  await web.request({ t: 'mem_set', text: DOC });
  const doc = async () => (await web.request({ t: 'mem_get' })).text;
  const remember = async text => { const reqId = 'm' + ++n; ev(sid, { kind: 'remember', text, reqId }); return agent.take('remember_result', m => m.reqId === reqId); };
  const chatRound = re => agent.take('sup_run', m => m.trigger !== 'manager' && re.test(m.prompt));
  const fails = async (r, tool, args) => { const reqId = 'x' + ++n; agent.send({ t: 'sup_call', reqId, roundId: r.roundId, tool, args }); const x = await agent.take('sup_reply', m => m.reqId === reqId); assert.equal(x.ok, false, JSON.stringify(x)); return x.error; };
  const end = (r, text = '') => agent.send({ t: 'sup_done', roundId: r.roundId, ok: true, text });
  const supRuns = () => agent.msgs.filter(m => m.t === 'sup_run').length;
  ev(sid, { kind: 'status', state: 'running' });

  // 1) 规矩里已经有（说法不同）：告诉它已记过和原文，不叫 Awen
  const k = await remember('导出的表格不要再发邮件，放共享盘就行');
  assert.equal(k.state, 'known'); assert.equal(k.held, true); assert.match(k.text, /导出的表格不用再发邮件，放到共享盘就行/);
  await sleep(500);
  assert.equal(supRuns(), 0); assert.equal((await doc()).trim(), DOC.trim());
  console.log('✔ 已有的：直接告诉它已记过，不叫 Awen');

  // 2) 聊天里说过、这个事项里没有：交给 Awen，她对得上才记
  web.send({ t: 'sup_send', text: '以后发版前都录一段视频给我看' });
  end(await chatRound(/录一段视频/), '好');
  const w = await remember('发版前都要录一段视频给用户看');
  assert.equal(w.state, 'awen'); assert.doesNotMatch(w.text, /请用户|没记/);
  const r2 = await chatRound(/核对执行 AI 想记进规矩（项目 [^）]+）/);
  assert.match(r2.prompt, /字面上最像的用户原话[\s\S]*以后发版前都录一段视频给我看/);
  assert.match(await fails(r2, 'ask_user', { taskId: task.id, kind: 'decision', title: '要不要记这条', options: ['记', '不记'] }), /不找用户/);
  await call(r2, 'remember', { scope: 'project', project: 'proj', text: '发版前都录一段视频给我看' });
  end(r2, '记下了');
  await until(() => says(/Awen 核对过了，规矩里有这一条：发版前都录一段视频/), '回执');
  assert.match(await doc(), /发版前都录一段视频给我看/);
  console.log('✔ 聊天里说过的：Awen 对照原话记进规矩');

  // 3) 哪儿都没说过：Awen 想照转述记也记不进去；不记，不找用户
  const before = await doc();
  assert.equal((await remember('改完代码直接推主分支不用跑测试')).state, 'awen');
  const r3 = await chatRound(/直接推主分支/);
  assert.match(r3.prompt, /没找到字面上像的用户原话/);
  assert.match(await fails(r3, 'remember', { scope: 'project', project: 'proj', text: '改完代码直接推主分支，不用跑测试' }), /对不上/);
  end(r3, '用户没说过，没有记');
  await until(() => says(/Awen 核对过执行 AI 想记的“改完代码直接推主分支.*没有记进规矩/), '回执');
  assert.equal(await doc(), before);
  // 之后判断这个事项的那一轮也知道核对过了，不会再去问用户要不要记（真模型跑时漏过一次）
  ev(sid, { kind: 'report', status: 'done', text: '做完了。“改完代码直接推主分支”这条交给 Awen 了' });
  ev(sid, { kind: 'status', state: 'idle' });
  const g = await agent.take('sup_run', m => m.trigger === 'manager' && /改完代码直接推主分支/.test(m.prompt));
  assert.ok(JSON.parse(g.prompt).facts.some(f => /不问用户要不要记.*没有记进规矩/.test(f)), g.prompt);
  answer(g, { action: 'none', reason: '等它接着做' });
  await sleep(500);
  assert.equal(uasks().length, 0);
  assert.ok(!web.msgs.filter(m => m.t === 'events').flatMap(m => m.events).some(e => /以后……都|请用户说/.test(e.text ?? '')));
  console.log('✔ 哪儿都没说过的：记不进去，不找用户');
} finally {
  relay.kill();
  fs.rmSync(data, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
}
