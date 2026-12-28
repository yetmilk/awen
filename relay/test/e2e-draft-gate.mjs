// node relay/test/e2e-draft-gate.mjs relay — 交互稿等你定稿（2026-12-20，#311 之后）：
// 出稿那一轮要停下等你看时，挂的是定稿（【按这版实现】【要改，我来说】），不是收尾用的【验收通过】；
// 点了按这版实现 = 把这一版交给执行 AI 做正式版（终点开事项时就是项目默认终点，12-21；以前定得更窄的放宽到默认），事项不进“做完待关闭”。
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
const data = fs.mkdtempSync(path.join(os.tmpdir(), 'awen-draft-'));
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
let shipped = false, live = false, ships = 0, shipBlocked = '', agentChanged = false;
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
  const pendingOf = sid => web.msgs.filter(m => m.t === 'session' && m.session.id === sid).at(-1)?.session.pending;
  await web.request({ t: 'mem_set', text: '# 通用\n- 先说结论\n\n# 项目：proj\n- 默认终点：上线\n- 交互稿出好了验收要我亲自看，我确认了再做正式版\n' });
  const html = (t) => `<!doctype html><html><head><title>${t}</title></head><body><h1>${t}</h1></body></html>`;
  const deliver = (sid, ...titles) => ev(sid, { kind: 'deliver', items: titles.map(t => ({ kind: 'html', name: `out/${t}.html`, title: t, html: html(t + Math.random()) })) });

  // 1. 出稿那一轮（终点是项目默认的上线，这一轮没提交），一份稿：停下等你定稿，不是验收通过，也不进做完待关闭
  const { task: t1 } = await web.request({ t: 'task_create', title: '宣传页改版交互稿', text: '出宣传页改版的交互稿给我看，我挑定了再改正式版', projectId: 'mac/p', machineId: 'mac' });
  const s1 = t1.sessionIds[0];
  await agent.take('run', m => m.sessionId === s1);
  ev(s1, { kind: 'status', state: 'running' });
  deliver(s1, '宣传页改版');
  ev(s1, { kind: 'report', status: 'done', goalDone: true, text: '交互稿出好了' });
  ev(s1, { kind: 'status', state: 'idle' });
  answer(await sup(), { action: 'done', reason: '稿子出好了，等用户定稿' });
  const p1 = await until(() => pendingOf(s1)?.options?.length && pendingOf(s1), '等你定稿');
  assert.equal(p1.kind, 'decision');
  assert.deepEqual(p1.options, ['按这版实现', '要改，我来说'], '定稿的按钮，不是验收通过');
  assert.match(p1.text, /等你定稿/);
  assert.ok(!/验收通过/.test(p1.text));
  await sleep(200);
  assert.notEqual(state(t1.id).status, 'closed');
  assert.ok(!state(t1.id).done, '不进“做完待关闭”');
  assert.match(state(t1.id).statusText, /^等你定稿/);
  assert.equal(state(t1.id).handoff.endpoint, 'deploy', '终点开事项时就按项目默认');
  console.log('✔ 出稿那一轮：挂定稿【按这版实现】【要改】，不挂验收通过、不进做完待关闭');

  // 2. 点【按这版实现】：这一版的整段话交给执行 AI，终点照旧是项目默认（上线），事项接着办
  web.send({ t: 'send', sessionId: s1, text: '按这版实现' });
  const r1 = await agent.take('run', m => m.sessionId === s1 && /请按交互稿「宣传页改版」v1 实现/.test(m.text));
  assert.ok(!/工人/.test(r1.text), '交给执行 AI 的话里没有旧词');
  await until(() => !pendingOf(s1) && state(t1.id)?.handoff?.endpoint === 'deploy', '定稿后终点是上线');
  assert.notEqual(state(t1.id).status, 'closed');
  assert.ok(!state(t1.id).done);
  console.log('✔ 点了按这版实现：交给执行 AI 做正式版，终点是上线');

  // 3. 几份稿并排：每份一个按钮；回“验收通过”不收尾（原话交给执行 AI），选了哪份就按哪份实现
  const { task: t2 } = await web.request({ t: 'task_create', title: '首页三套方案', text: '首页出两套方案的交互稿给我挑', projectId: 'mac/p', machineId: 'mac' });
  const s2 = t2.sessionIds[0];
  await agent.take('run', m => m.sessionId === s2);
  const round = async () => {
    ev(s2, { kind: 'status', state: 'running' });
    deliver(s2, '方案A', '方案B');
    ev(s2, { kind: 'report', status: 'done', goalDone: true, text: '两套方案出好了' });
    ev(s2, { kind: 'status', state: 'idle' });
  };
  await round();
  answer(await sup(), { action: 'none', reason: '还在出方案' });
  await until(() => pendingOf(s2)?.options?.length === 3, '两份稿的定稿');
  assert.deepEqual(pendingOf(s2).options, ['按「方案A」实现', '按「方案B」实现', '要改，我来说']);
  web.send({ t: 'send', sessionId: s2, text: '验收通过' });
  await agent.take('run', m => m.sessionId === s2 && m.text.split('\n\n（终点：')[0] === '验收通过');
  await sleep(200);
  assert.notEqual(state(t2.id).status, 'closed', '几份稿时回验收通过不收尾');
  await round();
  answer(await sup(), { action: 'none', reason: '等用户挑' });
  await until(() => pendingOf(s2)?.options?.length === 3, '又一次定稿');
  web.send({ t: 'send', sessionId: s2, text: '按「方案B」实现' });
  await agent.take('run', m => m.sessionId === s2 && /请按交互稿「方案B」v2 实现/.test(m.text));
  await until(() => state(t2.id)?.handoff?.endpoint === 'deploy', '按这版实现：终点是项目默认');
  console.log('✔ 几份稿：每份一个按钮，回“验收通过”不收尾，选了 B 就按 B 实现');

  // 4. 预览器里的“按这版实现”（接口拼好话、网页按 lead_send 发）：同样交给执行 AI
  const { task: t3 } = await web.request({ t: 'task_create', title: '设置页交互稿', text: '出设置页交互稿', projectId: 'mac/p', machineId: 'mac' });
  const s3 = t3.sessionIds[0];
  await agent.take('run', m => m.sessionId === s3);
  ev(s3, { kind: 'status', state: 'running' });
  deliver(s3, '设置页');
  ev(s3, { kind: 'report', status: 'done', text: '稿子出好了' });
  ev(s3, { kind: 'status', state: 'idle' });
  answer(await sup(), { action: 'none', reason: '等用户看' });
  const art = await until(async () => (await (await fetch(`http://${host}/api/artifacts?task=${t3.id}`, { headers: { authorization: 'Bearer ' + login.token } })).json()).artifacts?.[0], '稿子');
  const impl = await (await fetch(`http://${host}/api/artifacts/${art.id}/implement`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer ' + login.token }, body: JSON.stringify({ v: 1 }) })).json();
  web.send({ t: 'lead_send', taskId: t3.id, text: impl.text });
  await agent.take('run', m => m.sessionId === s3 && /请按交互稿「设置页」v1 实现/.test(m.text));
  await until(() => state(t3.id)?.handoff?.endpoint === 'deploy', '预览器按这版实现：终点是上线');
  console.log('✔ 预览器里的按这版实现：同样交给执行 AI，终点是上线');
} finally {
  relay.kill();
  fs.rmSync(data, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }); // relay 退出前还在写，多试几次，不然会盖住真正的结果
}
