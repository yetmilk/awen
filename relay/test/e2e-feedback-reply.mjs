// 端到端（真 relay + 假电脑端）：Awen 的 reply_feedback。反馈转成事项 → 事项上挂回告卡 → 点「发出去」→ 系统把点头交给聊天里带工具的 Awen → 按编号回告到反馈人。
// 用法（仓库根目录）：node relay/test/e2e-feedback-reply.mjs relay
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';

const port = await new Promise((r) => { const s = net.createServer(); s.listen(0, () => { const p = s.address().port; s.close(() => r(p)); }); });
const data = fs.mkdtempSync(path.join(os.tmpdir(), 'e2e-fbreply-'));
const base = `http://127.0.0.1:${port}`;
const relay = spawn(process.execPath, ['--import', 'tsx', 'src/server.ts'], { cwd: process.argv[2] || 'relay', stdio: ['ignore', 'pipe', 'pipe'],
  env: { ...process.env, PORT: String(port), DATA_DIR: data, RELAY_SECRET: 'x'.repeat(40), RELAY_PASSWORD: 'pw123456', RELAY_AGENT_TOKEN: 'agtok-123456', LEAD_BATCH_MS: '40', LEAD_BATCH_MAX_MS: '80', AUTO_UPDATE_AGENTS: '0' } });
let log = '', n = 0;
for (const s of [relay.stdout, relay.stderr]) s.on('data', (d) => (log += d));
const until = async (fn, name) => { for (let i = 0; i < 400; i++) { const v = await fn(); if (v) return v; await sleep(20); } throw Error('等不到 ' + name + '\n' + log.slice(-2000)); };
async function connect(role, token) {
  const ws = new WebSocket(`ws://127.0.0.1:${port}/ws?role=${role}&token=${token}`), msgs = [];
  const send = (m) => ws.send(JSON.stringify(m));
  ws.onmessage = (e) => { const m = JSON.parse(e.data); msgs.push(m); if (role === 'agent' && m.reqId && m.t !== 'sup_reply') send({ t: 'reply', reqId: m.reqId, ok: true, data: {} }); };
  await new Promise((r) => (ws.onopen = r));
  const take = (t, f = () => true) => until(() => { const i = msgs.findIndex((m) => m.t === t && f(m)); return i >= 0 && msgs.splice(i, 1)[0]; }, t);
  const req = (m) => { const reqId = 'r' + ++n; send({ ...m, reqId }); return take(role === 'agent' ? 'sup_reply' : 'reply', (x) => x.reqId === reqId); };
  return { msgs, send, take, req };
}
const post = async (tok, p, body) => (await fetch(base + p, { method: 'POST', headers: { 'content-type': 'application/json', ...(tok ? { authorization: `Bearer ${tok}` } : {}) }, body: JSON.stringify(body) })).json();
const get = async (tok, p) => (await fetch(base + p, { headers: { authorization: `Bearer ${tok}` } })).json();

try {
  await until(() => fetch(base + '/api/version').catch(() => false), 'relay 启动');
  const agent = await connect('agent', 'agtok-123456');
  agent.send({ t: 'hello', machine: { id: 'mac', name: '示例电脑' }, running: [], projects: [{ id: 'p', name: 'errand', path: data, isGit: true, errand: true }],
    features: ['secretary', 'supervisor', 'files', 'report_status', 'worktree', 'manager', 'ruledoc', 'work_progress', 'reply_feedback'] });
  await sleep(250);
  const admin = (await post('', '/api/login', { username: 'admin', password: 'pw123456' })).token;
  const inv = await post(admin, '/api/admin/invites', {});
  const user = (await post('', '/api/signup', { invite: inv.token, username: 'xiaolin', password: 'pw123456' })).token;
  const web = await connect('client', admin);
  const uweb = await connect('client', user);
  const fb = async (summary) => post(user, '/api/feedback/send', { id: (await post(user, '/api/feedback/draft', { where: 'web', summary })).id });
  const pool = async (id) => (await get(admin, '/api/feedback/admin?status=all')).items.find((x) => x.id === id);
  const told = (s) => uweb.msgs.some((m) => m.t === 'events' && m.events.some((e) => e.kind === 'sup_msg' && e.text.includes(s)));
  const secRun = () => agent.take('sup_run', (m) => m.role === 'secretary' && m.trigger === 'user');
  const tool = (r, name, args) => agent.req({ t: 'sup_call', roundId: r.roundId, tool: name, args });
  const done = (r) => agent.send({ t: 'sup_done', roundId: r.roundId, ok: true, text: '' });

  // 1. 挂在事项上的回告卡：点了 → 后台叫醒 Awen，带着卡上的话 → 发给反馈人
  const f1 = await fb('交互稿上的意见丢了');
  const { task } = await post(admin, '/api/feedback/admin/triage', { id: f1.id });
  const run = await agent.take('run');
  agent.send({ t: 'event', sessionId: run.sessionId, event: { kind: 'status', state: 'running' } });
  web.send({ t: 'sup_send', text: '回告先备好给我看' });
  let r = await secRun();
  const reply = '意见丢失修好了，刷新网页就行';
  let x = await tool(r, 'ask_user', { id: 'fb1', taskId: task.id, kind: 'decision', title: `回告 ${f1.code} 的反馈人`, text: `话术：${reply}`, options: ['发出去', '先不发'] });
  assert.ok(x.ok, JSON.stringify(x));
  done(r); await sleep(200);
  const c = await web.req({ t: 'uask', id: 'fb1', sid: run.sessionId, act: 'choice', choice: '发出去' });
  assert.ok(c.ok, JSON.stringify(c));
  r = await secRun();
  assert.match(r.prompt, new RegExp(`按编号回告反馈人：${f1.code}`));
  assert.ok(r.prompt.includes(reply), '卡上的话交给了 Awen');
  assert.ok((await pool(f1.id)).poolStatus !== 'resolved');
  x = await tool(r, 'reply_feedback', { code: f1.code, reply });
  assert.ok(x.ok && x.data.ok, JSON.stringify(x));
  await until(() => told(reply), '反馈人收到回告');
  assert.deepEqual([(await pool(f1.id)).poolStatus, (await pool(f1.id)).replyNote], ['resolved', reply]);
  const again = await tool(r, 'reply_feedback', { code: f1.code, reply: '第二遍' });
  assert.ok(again.data.already && !told('第二遍'));
  console.log('✔ 事项上的卡：点了发出去 → Awen 按编号回告，反馈池变已修好，不重发');

  // 2. 同一个后台轮里、没点过头的另一条：拦下
  const f2 = await fb('通知重复响');
  x = await tool(r, 'reply_feedback', { code: f2.code, reply: '修好了' });
  assert.ok(!x.ok && /没有发/.test(x.error), JSON.stringify(x));
  done(r); await sleep(200);
  console.log('✔ 用户没点头的不发');

  // 3. 不属于事项的卡：点了作为用户的话发给 Awen
  web.send({ t: 'sup_send', text: '那条通知的也备好' });
  r = await secRun();
  await tool(r, 'ask_user', { id: 'fb2', kind: 'decision', title: '回告反馈人', text: `${f2.code}：重复响修好了`, options: ['发出去', '先不发'] });
  done(r); await sleep(200);
  assert.ok((await web.req({ t: 'uask', id: 'fb2', sid: '', act: 'choice', choice: '发出去' })).ok);
  r = await secRun();
  assert.ok(r.prompt.includes('重复响修好了') && r.prompt.includes('用户点头要回告反馈'));
  x = await tool(r, 'reply_feedback', { code: f2.code, reply: '重复响修好了' });
  assert.ok(x.ok && x.data.ok, JSON.stringify(x));
  await until(() => told('重复响修好了'), '第二条送到');
  done(r);
  console.log('✔ 不属于事项的卡：同样能发');

  // 4. 反馈转成的事项关了：不用点头，系统交给 Awen 回告
  const f3 = await fb('导出按钮点不动');
  const t3 = (await post(admin, '/api/feedback/admin/triage', { id: f3.id })).task;
  assert.ok((await web.req({ t: 'task_status', taskId: t3.id, status: 'closed' })).ok);
  assert.ok((await pool(f3.id)).waitReply, '反馈池显示待回告');
  r = await secRun();
  assert.ok(r.prompt.includes(`反馈 ${f3.code} 转成的这个事项关了`));
  x = await tool(r, 'reply_feedback', { code: f3.code, reply: '导出按钮修好了' });
  assert.ok(x.ok && x.data.ok, JSON.stringify(x));
  await until(() => told('导出按钮修好了'), '第三条送到');
  assert.ok(!(await pool(f3.id)).waitReply && (await pool(f3.id)).poolStatus === 'resolved');
  done(r);
  console.log('✔ 事项关了：Awen 直接回告，反馈池 待回告 → 已回告');

  // 4b. 她在别的轮次里先发了：排着的那件不再叫醒她
  const f4 = await fb('列表加载慢');
  const t4 = (await post(admin, '/api/feedback/admin/triage', { id: f4.id })).task;
  web.send({ t: 'sup_send', text: '看看列表那条' });
  r = await secRun();
  await web.req({ t: 'task_status', taskId: t4.id, status: 'closed' });
  await sleep(100);
  x = await tool(r, 'reply_feedback', { code: f4.code, reply: '列表快了' });
  assert.ok(x.ok && x.data.ok, JSON.stringify(x));
  done(r); await sleep(1500);
  assert.ok(!agent.msgs.some((m) => m.t === 'sup_run' && m.role === 'secretary' && m.prompt.includes(`反馈 ${f4.code} 转成的这个事项关了`)), '不该再叫一遍');
  console.log('✔ 已经发过的不再叫醒 Awen');

  // 5. 普通成员的 Awen 用不了
  const m = await post(user, '/api/machines', { machineId: 'umac', machineName: '同事电脑' });
  const ua = await connect('agent', m.token);
  ua.send({ t: 'hello', machine: { id: 'umac', name: '同事电脑' }, running: [], projects: [{ id: 'u', name: 'demo', path: data, isGit: true }], features: ['secretary', 'supervisor', 'files', 'report_status', 'worktree'] });
  await sleep(200);
  uweb.send({ t: 'sup_send', text: '帮我回告' });
  const ur = await ua.take('sup_run', (q) => q.role === 'secretary');
  x = await ua.req({ t: 'sup_call', roundId: ur.roundId, tool: 'reply_feedback', args: { code: f2.code, reply: 'x' } });
  assert.ok(!x.ok && /管理员/.test(x.error), JSON.stringify(x));
  console.log('✔ 不是管理员的用不了');
  relay.kill(); process.exit(0);
} catch (e) { console.error('✘', e); relay.kill(); process.exit(1); }
