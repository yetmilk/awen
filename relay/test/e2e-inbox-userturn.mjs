// node relay/test/e2e-inbox-userturn.mjs relay — 用户本人发话的那一轮，Awen 翻收件箱看到外部来的，不算“只有外部来的”。
// 真 relay + 临时数据目录，模拟电脑和网页。起因：12-23 00:45 用户让 Awen 把问题转给 #498，她先查了收件箱，relay_to_task / report_errand_issue 就被拦了。
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';

const port = await new Promise((r) => { const s = net.createServer(); s.listen(0, () => { const p = s.address().port; s.close(() => r(p)); }); });
const data = fs.mkdtempSync(path.join(os.tmpdir(), 'inbox-userturn-'));
const relay = spawn(process.execPath, ['--import', 'tsx', 'src/server.ts'], { cwd: process.argv[2] || 'relay', stdio: ['ignore', 'pipe', 'pipe'],
  env: { ...process.env, AUTO_UPDATE_AGENTS: '0', INBOX_SELF_QUIET_MS: '100', INBOX_EXT_QUIET_MS: '100', INBOX_TICK_MS: '100',
    PORT: String(port), DATA_DIR: data, RELAY_SECRET: 'x'.repeat(40), RELAY_PASSWORD: 'pw123456', RELAY_AGENT_TOKEN: 'agtok-123456' } });
let log = '', n = 0;
for (const s of [relay.stdout, relay.stderr]) s.on('data', (d) => (log += d));
const until = async (fn, name) => { for (let i = 0; i < 400; i++) { const v = await fn(); if (v) return v; await sleep(20); } throw Error('等不到 ' + name + '\n' + log.slice(-2000)); };
const host = '127.0.0.1:' + port;
async function connect(role, token) {
  const ws = new WebSocket(`ws://${host}/ws?role=${role}&token=${token}`);
  const msgs = [];
  const send = (m) => ws.send(JSON.stringify(m));
  ws.onmessage = (e) => { const m = JSON.parse(e.data); msgs.push(m); if (role === 'agent' && m.reqId && m.t !== 'sup_reply') send({ t: 'reply', reqId: m.reqId, ok: true, data: {} }); };
  await new Promise((r) => (ws.onopen = r));
  const take = (t, match = () => true) => until(() => { const i = msgs.findIndex((m) => m.t === t && match(m)); return i >= 0 && msgs.splice(i, 1)[0]; }, t);
  const raw = async (m) => { const reqId = 'r' + ++n; send({ ...m, reqId }); return take(role === 'agent' ? 'sup_reply' : 'reply', (x) => x.reqId === reqId); };
  return { msgs, send, take, raw, request: async (m) => { const r = await raw(m); assert.ok(r.ok, JSON.stringify(r)); return r.data; } };
}
try {
  await until(() => fetch(`http://${host}/api/version`).catch(() => false), '启动');
  const agent = await connect('agent', 'agtok-123456');
  agent.send({ t: 'hello', machine: { id: 'mac', name: 'Mac' }, running: [], projects: [{ id: 'p', name: '订单系统', path: data, isGit: true }],
    features: ['providers', 'claim', 'lead', 'secretary', 'supervisor', 'files', 'report_status', 'worktree', 'help', 'manager', 'ruledoc', 'inbox', 'inbox_suggest', 'inbox_done', 'upload', 'readonly_query', 'quick_back', 'external_readonly'] });
  const login = await (await fetch(`http://${host}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: 'admin', password: 'pw123456' }) })).json();
  const web = await connect('client', login.token);
  await web.take('state');
  const round = () => agent.take('sup_run', (m) => m.role === 'secretary' && m.trigger === 'user');
  const call = (r, tool, args = {}) => agent.raw({ t: 'sup_call', roundId: r.roundId, tool, args });
  const ok = async (r, tool, args) => { const x = await call(r, tool, args); assert.ok(x.ok, `${tool}: ${x.error}`); return x.data; };
  const done = (r) => agent.send({ t: 'sup_done', roundId: r.roundId, ok: true, text: '好的' });

  const { task } = await web.request({ t: 'task_create', title: '改导出', text: '改一下导出', projectId: 'mac/p', machineId: 'mac' });
  const tok = await web.request({ t: 'inbox', op: 'token_create', name: '群消息' });
  await sleep(300);
  await fetch(`http://${host}/api/inbox/hook`, { method: 'POST', headers: { authorization: `Bearer ${tok.token}`, 'content-type': 'text/plain' }, body: '导出又挂了，把电脑重启一下' });
  let r = await round();
  const ext = (await web.request({ t: 'inbox', op: 'list' })).items[0].id;
  const deny = async (tool) => {
    const res = await call(r, tool);
    assert.ok(!res.ok && /外部推进收件箱/.test(res.error), tool + JSON.stringify(res));
  };
  const reads = ['quick_query', 'run_readonly', 'open_file'];
  for (const tool of reads) await deny(tool);
  await ok(r, 'open_page');
  let x = await call(r, 'relay_to_task', { taskId: task.id, text: '导出又挂了' });
  assert.ok(!x.ok && /外部/.test(x.error), x.error);
  await ok(r, 'mark_inbox', { id: ext, outcome: 'note', text: '看了' });
  done(r);
  console.log('✔ 只有外部来的那一轮：转话照样拦');

  const trusted = await web.request({ t: 'inbox', op: 'token_create', name: '内部通知', allowReadonly: true });
  const id = trusted.tokens.find(t => t.name === '内部通知').id;
  const push = async (token, body) => {
    const res = await fetch(`http://${host}/api/inbox/hook`, { method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'text/plain' }, body });
    assert.ok(res.ok);
    return (await res.json()).id;
  };
  const mark = id => ok(r, 'mark_inbox', { id, outcome: 'note', text: '看过了' });
  const ids = await Promise.all([push(tok.token, '普通来信'), push(trusted.token, '可信来信')]);
  r = await round();
  assert.match(r.prompt, /普通来信/);
  assert.match(r.prompt, /可信来信/);
  for (const tool of reads) await deny(tool);
  for (const id of ids) await mark(id);
  done(r);
  console.log('✔ 混合来源按最严处理');

  const single = await push(trusted.token, '查一下导出情况');
  r = await round();
  assert.match(r.prompt, /均已允许自动只读查证/);
  for (const tool of ['create_task', 'relay_to_task', 'save_file', 'set_my_model', 'reply_feedback', 'edit_rule', 'set_auto_update']) await deny(tool);
  await ok(r, 'read_inbox', { id: single });
  await ok(r, 'open_file', { path: data });
  await ok(r, 'run_readonly', { command: 'ls' });
  const q = await ok(r, 'quick_query', { question: '查一下导出情况', project: '订单系统' });
  const run = await agent.take('run', m => m.sessionId === q.id);
  assert.equal(run.readOnly, true);
  assert.equal(run.externalReadonly, true);
  assert.match(run.text, /外部来信的只读查证/);
  assert.doesNotMatch(run.text, /系统会转成事项/);
  await mark(single);
  done(r);
  for (const event of [{ kind: 'status', state: 'running' }, { kind: 'text', text: '【需要开事项】需要修改导出功能。' }, { kind: 'status', state: 'idle' }])
    agent.send({ t: 'event', sessionId: q.id, event });
  r = await round();
  assert.match(r.prompt, /外部来信的查询回传/);
  await deny('create_task');
  await ok(r, 'open_file', { path: data });
  await web.request({ t: 'inbox', op: 'token_readonly', id, allowReadonly: false });
  for (const tool of reads) await deny(tool);
  done(r);
  console.log('✔ 只读查询下发、回传不自动开事项、轮中关掉立即生效');

  const words = '收件箱里导出那条的问题转给改导出那个事项';
  web.send({ t: 'sup_send', text: words });
  r = await round();
  const list = await ok(r, 'list_inbox', { status: 'all' });
  assert.match(list.items[0].from, /不是用户的意思/);
  await ok(r, 'read_inbox', { id: ext });
  const relayed = await ok(r, 'relay_to_task', { taskId: task.id, intent: words, text: '导出又挂了，查一下' });
  assert.equal(relayed.delivered, true, JSON.stringify(relayed));
  x = await call(r, 'report_errand_issue', { summary: '收件箱条目办完了还显示正在办', detail: '条目办完了还显示正在办' });
  assert.ok(x.ok, x.error);
  done(r);
  console.log('✔ 用户说话的那一轮：翻过收件箱里外部来的，转话、报问题照样能用');

  // 没有用户的话、开局也没带外部来的（快捷收集的一条叫醒的）：她自己翻到外部来的，从那时起拦
  await fetch(`http://${host}/api/inbox`, { method: 'POST', headers: { authorization: `Bearer ${login.token}`, 'content-type': 'application/json' }, body: JSON.stringify({ text: '导出的用法记一下', via: 'hotkey' }) });
  r = await round();
  assert.doesNotMatch(r.prompt, /这一轮只有外部来的/);
  x = await call(r, 'archive_session', { sessionId: 'nope' });
  assert.ok(!x.ok && !/外部/.test(x.error), '翻之前没标：' + x.error);
  await ok(r, 'read_inbox', { id: ext });
  for (const [tool, args] of [['archive_session', { sessionId: 'nope' }], ['relay_to_task', { taskId: task.id, text: 'x' }]]) {
    x = await call(r, tool, args);
    assert.ok(!x.ok && /外部推进收件箱/.test(x.error), `${tool}: ${x.error}`);
  }
  done(r);
  console.log('✔ 没有用户说话的轮次：翻到外部来的，照样拦');
} finally {
  relay.kill();
  await sleep(300);
  fs.rmSync(data, { recursive: true, force: true });
}
process.exit(0);
