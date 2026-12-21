// node relay/test/e2e-awen-chat.mjs relay — Awen 翻以前的聊天（read_chat）：按关键词找前情（命中的带前一句）、没关键词按时间往前翻页。
// 真 relay，模拟电脑和网页；Awen 的工具调用由测试代替模型发。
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
const data = fs.mkdtempSync(path.join(os.tmpdir(), 'awen-chat-'));
const versionFile = path.join(data, 'VERSION');
fs.writeFileSync(versionFile, JSON.stringify({ commit: 'b'.repeat(40) }));
const relay = spawn(process.execPath, ['--import', 'tsx', 'src/server.ts'], {
  cwd: process.argv[2] || 'relay', stdio: ['ignore', 'pipe', 'pipe'],
  env: { ...process.env, ERRAND_VERSION_FILE: versionFile, AWEN_DIRECT_TASKS: 'on', AUTO_UPDATE_AGENTS: '0', WAIT_WAKE_TICK_MS: '100', WAIT_WAKE_MS: '500', AWEN_PATROL_MS: '300', AWEN_LEDGER_NUDGE_MS: '400',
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
  const call = (r, tool, args) => agent.request({ t: 'sup_call', roundId: r.roundId, tool, args });
  const done = r => agent.send({ t: 'sup_done', roundId: r.roundId, ok: true });
  const said = ['我在想要不要给 Awen 加个语音输入', '今天好累，先不说这个了', '语音输入还是用系统自带的吧'];
  for (const text of said) {
    web.send({ t: 'sup_send', text });
    const sec = await agent.take('sup_run', m => m.role === 'secretary');
    await call(sec, 'post_message', { title: '好' });
    done(sec);
    await sleep(200);
  }
  web.send({ t: 'sup_send', text: '就按之前聊的语音输入开个事项吧' });
  const sec = await agent.take('sup_run', m => m.role === 'secretary');
  const found = await call(sec, 'read_chat', { query: '语音 输入' });
  const hits = found.lines.filter(l => l.hit).map(l => l.text);
  assert.ok(hits.some(t => /要不要给 Awen 加个语音输入/.test(t)), JSON.stringify(found));
  assert.ok(hits.some(t => /系统自带/.test(t)), JSON.stringify(found));
  assert.ok(found.lines.every(l => l.from === '你' || l.from === 'Awen'));
  console.log('✔ 按关键词找到以前聊过的前情（命中的带上前一句）');
  const page = await call(sec, 'read_chat', { limit: 2 });
  assert.equal(page.lines.length, 2);
  assert.ok(page.next_before > 0);
  const older = await call(sec, 'read_chat', { limit: 50, before: page.next_before });
  assert.ok(older.lines.some(l => /今天好累/.test(l.text)) && older.lines.every(l => l.seq < page.next_before));
  console.log('✔ 没写关键词按时间往前翻页，next_before 接着翻');
  done(sec);
} finally {
  relay.kill();
}
