// node relay/test/e2e-awen-habits.mjs relay — Awen 自己从相处里学你的习惯：攒够你的新话就回看一次，看出来的直接改进规矩（不问你），聊天里记一笔。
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
const data = fs.mkdtempSync(path.join(os.tmpdir(), 'awen-habits-'));
const versionFile = path.join(data, 'VERSION');
fs.writeFileSync(versionFile, JSON.stringify({ commit: 'b'.repeat(40) }));
const relay = spawn(process.execPath, ['--import', 'tsx', 'src/server.ts'], {
  cwd: process.argv[2] || 'relay', stdio: ['ignore', 'pipe', 'pipe'],
  env: { ...process.env, ERRAND_VERSION_FILE: versionFile, AWEN_DIRECT_TASKS: 'on', AUTO_UPDATE_AGENTS: '0', WAIT_WAKE_TICK_MS: '100', WAIT_WAKE_MS: '500', AWEN_PATROL_MS: '300', AWEN_LEDGER_NUDGE_MS: '400', AWEN_HABITS_MS: '0', AWEN_HABITS_CHECK_MS: '300', AWEN_HABITS_MIN: '2', AWEN_HABITS_RETRY_MS: '0',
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

let auto;
try {
  await until(() => fetch('http://' + host + '/api/version').catch(() => false), '启动');
  const features = ['providers', 'codex_worker', 'claim', 'ship', 'lead', 'secretary', 'supervisor', 'files', 'report_status', 'worktree', 'help',
    'work_progress', 'manager', 'ruledoc', 'manager_claim', 'ship_direct', 'awen_voice', 'awen_habits', 'self_update', 'restart', 'restart_now', 'update_restart'];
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

  const habits = () => agent.take('sup_run', m => m.trigger === 'habits');
  // 事项一轮结束会叫 Awen 看要不要接手：这里一律答不动（不占着判断的空位）
  auto = setInterval(() => { for (let i = agent.msgs.length - 1; i >= 0; i--) { const m = agent.msgs[i]; if (m.t === 'sup_run' && (m.trigger === 'manager' || m.trigger === 'voice')) { agent.msgs.splice(i, 1); m.trigger === 'voice' ? agent.send({ t: 'sup_done', roundId: m.roundId, ok: false }) : answer(m, { action: 'none' }); } } }, 50);
  const { task } = await web.request({ t: 'task_create', title: '改首页文案', text: '改一下首页文案', projectId: 'mac/p', machineId: 'mac' });
  const sid = task.sessionIds[0];
  await agent.take('run', m => m.sessionId === sid);
  turn(sid, { kind: 'report', status: 'done', text: '改好了，这是一大段很长的说明……' });
  const say = async text => {
    web.send({ t: 'send', sessionId: sid, text });
    await agent.take('run', m => m.sessionId === sid);
    turn(sid, { kind: 'report', status: 'done', text: '好的' });
    await sleep(100);
  };
  await say('太长了，结果说短一点');
  await say('以后改了界面都先截图给我看');
  const r = await habits();
  const input = JSON.parse(r.prompt);
  assert.match(input.rules, /先说结论/);
  assert.deepEqual(input.projects, ['proj']);
  assert.ok(input.said.some(x => x.user === '太长了，结果说短一点' && /很长的说明|好的/.test(x.before ?? '') && /改首页文案/.test(x.where)), JSON.stringify(input.said));
  answer(r, { edits: [{ section: '通用', line: '结果说短一点' }, { section: 'proj', line: '改了界面先截图给我看' }, { section: '通用', line: '先说结论' }] });
  await until(async () => /结果说短一点（\d{2}-\d{2}）/.test((await web.request({ t: 'mem_get' }))?.text ?? ''), '写进规矩');
  const doc = (await web.request({ t: 'mem_get' })).text;
  assert.ok(doc.indexOf('改了界面先截图给我看') > doc.indexOf('# 项目：proj'), doc);
  assert.equal(doc.match(/先说结论/g).length, 1, '意思已有的不重复');
  await until(() => web.msgs.some(m => m.t === 'events' && m.events?.some(e => e.kind === 'notice' && /Awen 从最近的相处里记下了：结果说短一点；改了界面先截图给我看/.test(e.text))), '聊天里记一笔');
  assert.ok(!web.msgs.some(m => m.t === 'events' && m.events?.some(e => e.kind === 'sup_msg' && e.options?.length && /记下/.test(e.text))), '不问你');
  console.log('✔ 你说过的话：Awen 自己回看，看出来的习惯直接写进规矩（对应项目那一节、带日期、不重复），聊天里记一笔，不问你');

  await sleep(1200);
  assert.ok(!agent.msgs.some(m => m.t === 'sup_run' && m.trigger === 'habits'), '没有你的新话就不再回看');
  await say('还是要详细一点，先结论后细节');
  await say('嗯');
  const r2 = await habits();
  assert.ok(!JSON.parse(r2.prompt).said.some(x => x.user === '太长了，结果说短一点'), '只看上次之后的新话');
  answer(r2, { edits: [{ section: '通用', line: '结果先给结论，再给细节', replaces: '结果说短一点' }] });
  await until(async () => /结果先给结论，再给细节/.test((await web.request({ t: 'mem_get' }))?.text ?? ''), '替换');
  assert.doesNotMatch((await web.request({ t: 'mem_get' })).text, /结果说短一点/);
  console.log('✔ 只看上次之后的新话；被你推翻的旧条目换成新的');

  // 涉及谁说了算的、她觉得重要的：出来问你，点了记下才写（写成你自己的条目，不带日期）
  await say('这种小改动直接上线就行，不用再问我');
  await say('好');
  const r3 = await habits();
  answer(r3, { edits: [{ section: 'proj', line: '小改动直接上线，不用再问我', ask: true, why: '你说这种小改动直接上线就行' }, { section: '通用', line: '回复用中文', ask: true, why: '你一直用中文' }] });
  const asked = () => web.msgs.filter(m => m.t === 'events').flatMap(m => m.events).filter(e => e.kind === 'sup_msg' && e.options?.some(o => o.habit));
  await until(() => asked().length === 2, '出来问你');
  assert.doesNotMatch((await web.request({ t: 'mem_get' })).text, /小改动直接上线/, '没点之前不写');
  const q = asked().find(e => /小改动直接上线/.test(e.text));
  assert.match(q.text, /你说这种小改动直接上线就行/);
  const kept = await web.request({ t: 'sup_option', seq: q.seq, index: 0 });
  assert.match(kept.note, /记下了/);
  const doc2 = (await web.request({ t: 'mem_get' })).text;
  assert.match(doc2, /^- 小改动直接上线，不用再问我$/m, '你点了记下：不带日期，算你的');
  assert.ok(doc2.indexOf('小改动直接上线') > doc2.indexOf('# 项目：proj'));
  const q2 = asked().find(e => /回复用中文/.test(e.text));
  await web.request({ t: 'sup_option', seq: q2.seq, index: 1 });
  assert.doesNotMatch((await web.request({ t: 'mem_get' })).text, /回复用中文/);
  console.log('✔ 涉及谁说了算的、她觉得重要的：出来问你，点了记下才写（算你的条目），点不用就不写');
} finally {
  clearInterval(auto);
  relay.kill();
  fs.rmSync(data, { recursive: true, force: true });
}
