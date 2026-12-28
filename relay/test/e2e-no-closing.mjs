// node relay/test/e2e-no-closing.mjs relay — 去掉“待关闭”（12-21）：真 relay，模拟电脑和网页，不连模型（Awen 的判断请求回空，走系统兜底）。
// 1) 你自己开的事项也由 Awen 看管（12-21）：执行 AI 报整件事做完、分支干净，但 Awen 这次没核对上（不连模型）：过一阵再请她核对，不找你验收（innerasks.ts），
//    事项上没有“待关闭”标记（Awen 核对过直接关的见 e2e-close-once）
// 2) 做完了但留着没合并的改动：不关，挂进“待你处理”（验收通过 / 要改）；回“验收通过”就关，交差里带 ⚠ 留着的改动
// 3) 你在事项里说“关闭事项”：马上关掉
// 4) 升级兼容：数据里还标着“做完了，待关闭”的开着的事项，重启后收尾关掉，聊天里说一条；只剩确认关闭卡标记的清掉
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
const data = fs.mkdtempSync(path.join(os.tmpdir(), 'noclosing-'));
const versionFile = path.join(data, 'VERSION');
fs.writeFileSync(versionFile, JSON.stringify({ commit: 'b'.repeat(40) }));
const start = () => spawn(process.execPath, ['--import', 'tsx', 'src/server.ts'], {
  cwd: process.argv[2] || 'relay', stdio: ['ignore', 'pipe', 'pipe'],
  env: { ...process.env, ERRAND_VERSION_FILE: versionFile, AWEN_DIRECT_TASKS: 'on', AUTO_UPDATE_AGENTS: '0', WAIT_WAKE_TICK_MS: '100', WAIT_WAKE_MS: '600000',
    PORT: String(port), DATA_DIR: data, RELAY_SECRET: 'x'.repeat(40), RELAY_PASSWORD: 'pw123456', RELAY_AGENT_TOKEN: 'agtok-123456', LEAD_BATCH_MS: '40', LEAD_BATCH_MAX_MS: '80' },
});
let log = '', n = 0;
let relay = start();
const pipe = () => { for (const stream of [relay.stdout, relay.stderr]) stream.on('data', chunk => log += chunk); };
pipe();
async function stop() {
  if (relay.exitCode != null || relay.signalCode) return;
  const exited = new Promise(resolve => relay.once('exit', resolve));
  relay.kill();
  await exited;
}
async function until(fn, name, attempts = 400) {
  for (let i = 0; i < attempts; i++) {
    const v = await fn();
    if (v) return v;
    await sleep(20);
  }
  throw Error('等不到' + name + '\n' + log.slice(-2000));
}
const host = '127.0.0.1:' + port;
// 模拟电脑上的 git：dirtyOf 给出每个会话的工作区状态（核对有没有没合并 / 没提交的改动）
const dirtyOf = new Map();
async function connect(role, token) {
  const ws = new WebSocket('ws://' + host + '/ws?role=' + role + '&token=' + token);
  const msgs = [];
  const send = msg => ws.send(JSON.stringify(msg));
  ws.onmessage = e => {
    const m = JSON.parse(e.data);
    msgs.push(m);
    if (role === 'agent' && m.reqId && m.t !== 'sup_reply') {
      if (m.t === 'git' && m.op === 'info') send({ t: 'reply', reqId: m.reqId, ok: true, data: { dirty: dirtyOf.get(m.sessionId) ?? 0, ahead: 0, remote: 'origin' } });
      else send({ t: 'reply', reqId: m.reqId, ok: true, data: {} });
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

/** 事项的账（不发给网页，看盘上的） */
const lead = (id) => { for (const f of fs.readdirSync(path.join(data, 'tasks'))) { const m = fs.readFileSync(path.join(data, 'tasks', f), 'utf8'); try { const j = JSON.parse(m); const t = (Array.isArray(j) ? j : j.tasks)?.find((x) => x.id === id); if (t) return t.workLog; } catch {} } };
let ok = 0;
const pass = (name) => { ok++; console.log('✔ ' + name); };

try {
  await until(() => fetch('http://' + host + '/api/version').catch(() => false), '启动');
  let agent = await connect('agent', 'agtok-123456');
  const hello = () => agent.send({ t: 'hello', machine: { id: 'mac', name: 'Mac' }, running: [],
    projects: [{ id: 'p', name: 'proj', path: data, isGit: true, errand: true }],
    features: ['providers', 'codex_worker', 'claim', 'ship', 'lead', 'secretary', 'supervisor', 'files', 'report_status', 'worktree', 'help', 'work_progress'] });
  hello();
  const login = await (await fetch('http://' + host + '/api/login', { method: 'POST',
    headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: 'admin', password: 'pw123456' }) })).json();
  let web = await connect('client', login.token);
  await web.take('state');
  const state = id => web.msgs.findLast(m => m.t === 'tasks')?.tasks.find(t => t.id === id);
  const ev = (sessionId, event) => agent.send({ t: 'event', sessionId, event });
  const status = (sid, s) => ev(sid, { kind: 'status', state: s });
  const supMsgs = () => web.msgs.filter(m => m.t === 'events').flatMap(m => m.events).filter(e => e.kind === 'sup_msg');
  async function open(title) {
    const { task } = await web.request({ t: 'task_create', title, text: title + '，做完上线', projectId: 'mac/p', machineId: 'mac', model: 'opus', effort: 'high' });
    const sid = task.sessionIds[0];
    await agent.take('run', m => m.sessionId === sid);
    return { id: task.id, sid };
  }
  async function finish(sid, text) {
    status(sid, 'running');
    ev(sid, { kind: 'text', text });
    ev(sid, { kind: 'report', status: 'done', goalDone: true, text });
    status(sid, 'idle');
  }

  // 1) 做完、分支干净，Awen 没核对上：挂进待你处理，验收通过就关，聊天里交差
  const a = await open('改按钮颜色');
  await finish(a.sid, '按钮改成深绿，已合并上线');
  await until(() => lead(a.id)?.heldClose?.n, 'Awen 没核对上：记着过一阵再请她核对');
  assert.equal(state(a.id).status, 'in_progress', 'Awen 没核对上不自己关');
  assert.ok(!web.msgs.some(m => m.t === 'session' && m.session.id === a.sid && m.session.pending), '不拿来让你验收');
  web.send({ t: 'send', sessionId: a.sid, text: '关闭事项' });
  await until(() => state(a.id)?.status === 'closed', '你说关就关');
  assert.ok(!state(a.id).done, '不再有“待关闭”标记');
  assert.ok(!supMsgs().some(e => /要关闭吗/.test(e.text ?? '')), '聊天里没有“要关闭吗”');
  pass('你自己开的事项做完、分支干净、Awen 没核对上：过一阵再请她核对，不找你验收；没有待关闭');

  // 2) 留着没合并的改动：挂进待你处理，验收通过才关
  const b = await open('登录页文案');
  dirtyOf.set(b.sid, 2);
  await finish(b.sid, '文案改好了');
  const pend = await web.take('session', m => m.session.id === b.sid && m.session.pending?.kind === 'decision');
  assert.deepEqual(pend.session.pending.options, ['验收通过', '要改，我来说']);
  assert.match(pend.session.pending.text, /收尾前请你看一眼：有未合并的改动/);
  await until(() => state(b.id)?.board?.on === 'user', '看板上是“等你”');
  assert.equal(state(b.id).status, 'in_progress');
  assert.ok(!state(b.id).done);
  assert.ok(!supMsgs().some(e => e.result === b.id), '还没关，不先发交差');
  pass('做完但留着没合并的改动：不关，挂进“待你处理”（验收通过 / 要改）');
  web.send({ t: 'send', sessionId: b.sid, text: '验收通过' });
  await until(() => state(b.id)?.status === 'closed', '验收通过后关闭');
  const rb = await until(() => supMsgs().find(e => e.result === b.id), '验收通过后的交差');
  assert.match(rb.text, /⚠ 留着没合并的改动/);
  pass('回“验收通过”：收尾关掉，交差里带着留着的改动');

  // 3) 说“关闭事项”：马上关
  const c = await open('查日志');
  status(c.sid, 'running');
  ev(c.sid, { kind: 'report', status: 'done', text: '日志看过了，没异常' });
  status(c.sid, 'idle');
  await until(() => state(c.id)?.statusText === '日志看过了，没异常', '一轮结束');
  assert.equal(state(c.id).status, 'in_progress', '只是一轮做完不关');
  web.send({ t: 'send', sessionId: c.sid, text: '关闭事项' });
  await until(() => state(c.id)?.status === 'closed', '说关闭事项就关');
  pass('一轮做完不关；你说“关闭事项”马上关');

  // 3b) 你的规矩里定了要亲自确认：做完不关，挂验收卡；验收通过才关
  await web.request({ t: 'mem_set', text: '通用：\n- 做完要等我确认再结束' });
  const v = await open('改首页标题');
  await finish(v.sid, '首页标题改好了');
  const vp = await web.take('session', m => m.session.id === v.sid && m.session.pending?.kind === 'decision');
  assert.deepEqual(vp.session.pending.options, ['验收通过', '要改，我来说']);
  assert.match(vp.session.pending.text, /等你验收/);
  await sleep(200);
  assert.equal(state(v.id).status, 'in_progress', '没验收不关');
  assert.ok(!state(v.id).done);
  web.send({ t: 'send', sessionId: v.sid, text: '验收通过' });
  await until(() => state(v.id)?.status === 'closed', '验收通过后关闭');
  await sleep(300);
  assert.ok(!supMsgs().some(e => e.result === v.id), '验收通过无额外交代默认静默收尾，不在主聊天重复发关闭消息');
  await web.request({ t: 'mem_set', text: '' });
  pass('规矩里要亲自确认的：做完挂进“待你处理”等验收，验收通过后静默收尾关闭');

  // 4) 升级兼容：旧数据里的待关闭
  const d = await open('旧的待关闭');
  const e = await open('旧的确认关闭卡');
  web.ws.close();
  agent.ws.close();
  await stop();
  const dir = path.join(data, 'tasks');
  const file = fs.readdirSync(dir).map(f => path.join(dir, f)).find(f => fs.readFileSync(f, 'utf8').includes(d.id));
  const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
  const list = Array.isArray(raw) ? raw : raw.tasks;
  const td = list.find(t => t.id === d.id), te = list.find(t => t.id === e.id);
  td.done = { id: 'old', text: '旧版做完的结论', since: 1, announcedAt: 2 };
  te.closeRequest = { id: 'cr' };
  fs.writeFileSync(file, JSON.stringify(raw));
  relay = start();
  pipe();
  await until(() => fetch('http://' + host + '/api/version').catch(() => false), '重启');
  web = await connect('client', login.token);
  const snap = await web.take('state');
  agent = await connect('agent', 'agtok-123456');
  hello();
  const st = await until(() => web.msgs.findLast(m => m.t === 'tasks')?.tasks ?? snap.tasks, '事项列表');
  const nd = st.find(t => t.id === d.id), ne = st.find(t => t.id === e.id);
  assert.equal(nd.status, 'closed', '旧的待关闭收尾关掉');
  assert.equal(nd.closedResult, '旧版做完的结论');
  assert.ok(!nd.done);
  assert.equal(ne.status, 'in_progress', '只有确认关闭卡的不关');
  assert.ok(!ne.closeRequest, '确认关闭卡标记清掉');
  assert.ok(snap.supervisor?.id, '有 Awen 聊天');
  const page = await web.request({ t: 'history', sessionId: snap.supervisor.id, beforeSeq: 1e9, limit: 100 });
  const note = page.events.find(x => x.kind === 'sup_msg' && /旧的待关闭/.test(x.text) && /收尾关掉/.test(x.text));
  assert.ok(note, '聊天里说了一条');
  assert.deepEqual(note.taskCards, [d.id]);
  assert.doesNotMatch(note.text, /工人|派活/);
  assert.match(log, /升级：.*收尾关掉 1 件做完待关闭的，清掉 1 件旧标记/);
  pass('升级兼容：旧的待关闭重启后收尾关掉，确认关闭卡标记清掉');

  console.log(`\n${ok} 项通过`);
} catch (err) {
  console.error(err);
  console.error(log.slice(-3000));
  process.exitCode = 1;
} finally {
  await stop();
  fs.rmSync(data, { recursive: true, force: true });
}
