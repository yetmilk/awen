// node relay/test/e2e-accept-judge.mjs relay — 要不要你亲自验收由 Awen 读规矩判断（2026-12-17 你定的“改成这样”）：
// 说法不限（关键词认不出的也行）；她说不用就照常收尾（关键词会误判的也不拦）；电脑端答不上来退回关键词。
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
const data = fs.mkdtempSync(path.join(os.tmpdir(), 'awen-judge-'));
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
let shipped = true, live = false, ships = 0, shipBlocked = '', agentChanged = false;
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
    'work_progress', 'manager', 'ruledoc', 'manager_claim', 'ship_direct', 'accept_judge', 'self_update', 'restart', 'restart_now', 'update_restart'];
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
  const pendingOf = sid => web.msgs.filter(m => m.t === 'session' && m.session.id === sid).at(-1)?.session.pending;
  const judge = () => agent.take('sup_run', m => m.trigger === 'accept');
  // 换个关键词认不出的说法；另一个项目里写着“截图给我看”，不该带给 Awen
  await web.request({ t: 'mem_set', text: '# 通用\n- 先说结论\n\n# 项目：proj\n- 默认终点：合进主分支\n- 做完发个录屏我瞧瞧再算完\n\n# 项目：other\n- 改完都要截图给我看\n' });

  // 1. 关键词认不出的说法：Awen 读规矩判断要看视频 → 停下等你验收
  const { task: t1 } = await web.request({ t: 'task_create', title: '修剑技', text: '修一下剑技，修完合进去', projectId: 'mac/p', machineId: 'mac' });
  const s1 = t1.sessionIds[0];
  await agent.take('run', m => m.sessionId === s1);
  turn(s1, { kind: 'report', status: 'done', goalDone: true, text: '修好了，录屏 `out/fix.mp4`' });
  answer(await sup(), { action: 'done', reason: '已合进主分支 aaaaaaaaaaaa，测试通过' });
  const j1 = await judge();
  const in1 = JSON.parse(j1.prompt);
  assert.match(in1.rules, /发个录屏我瞧瞧/);
  assert.doesNotMatch(in1.rules, /截图给我看/, '别的项目的规矩不给她');
  assert.equal(in1.project, 'proj');
  assert.ok(in1.said.some(x => x.includes('修完合进去')));
  answer(j1, { need: true, kind: 'video', basis: '做完发个录屏我瞧瞧再算完' });
  await until(() => pendingOf(s1)?.options?.includes('验收通过'), '等你验收');
  assert.notEqual(state(t1.id).status, 'closed');
  assert.ok((await notices(s1)).some(x => x.includes('做完发个录屏我瞧瞧再算完')));
  web.send({ t: 'send', sessionId: s1, text: '验收通过' });
  await until(() => state(t1.id)?.status === 'closed', '你验收通过后关闭');
  console.log('✔ 说法不限：Awen 读规矩判断要看录屏，等你验收通过才关');

  // 2. 规矩里有“截图”“确认”这类词，但 Awen 判断说的不是要你验收：照常收尾
  await web.request({ t: 'mem_set', text: '# 通用\n- 先说结论\n\n# 项目：proj\n- 默认终点：合进主分支\n- 改界面要 AI 自己截图核对，验收前确认测试都过了\n' });
  shipped = true; // 执行 AI 照规矩自己合进去了
  const { task: t2 } = await web.request({ t: 'task_create', title: '改按钮颜色', text: '按钮改成绿色，改完合进去', projectId: 'mac/p', machineId: 'mac' });
  const s2 = t2.sessionIds[0];
  await agent.take('run', m => m.sessionId === s2);
  turn(s2, { kind: 'report', status: 'done', goalDone: true, text: '改好了' });
  answer(await sup(), { action: 'done', reason: '已合进主分支 aaaaaaaaaaaa，测试通过' });
  answer(await judge(), { need: false, reason: '规矩是让 AI 自己截图核对，不是要用户看' });
  await until(() => state(t2.id)?.status === 'closed', 'Awen 说不用验收：照常收尾');
  console.log('✔ Awen 判断不用你验收：照常收尾（关键词会误判的也不拦）');

  // 3. Awen 答不上来（格式不对）：退回关键词判断
  await web.request({ t: 'mem_set', text: '# 通用\n- 先说结论\n\n# 项目：proj\n- 默认终点：合进主分支\n- 验收都要录视频给我看\n' });
  shipped = true; // 执行 AI 照规矩自己合进去了
  const { task: t3 } = await web.request({ t: 'task_create', title: '改字体', text: '字体调大，改完合进去', projectId: 'mac/p', machineId: 'mac' });
  const s3 = t3.sessionIds[0];
  await agent.take('run', m => m.sessionId === s3);
  turn(s3, { kind: 'report', status: 'done', goalDone: true, text: '改好了，录屏 `out/font.mp4`' });
  answer(await sup(), { action: 'done', reason: '已合进主分支 aaaaaaaaaaaa，测试通过' });
  answer(await judge(), { action: 'none' });
  await until(() => pendingOf(s3)?.options?.includes('验收通过'), '退回关键词：等你验收');
  console.log('✔ Awen 答不上来：退回关键词判断');
} finally {
  relay.kill();
  fs.rmSync(data, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }); // relay 退出前还在写，多试几次，不然会盖住真正的结果
}
