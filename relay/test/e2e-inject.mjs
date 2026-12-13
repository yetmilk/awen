// 端到端：真 relay + 假 agent / 假网页（只验证流程，不跑模型）。排队消息“立即发送”（插话）/ 编辑 / 撤回：
// 工人在跑时发的消息排队；点立即发送 → relay 发 inject 给电脑端、排队里标“插话中”（这时不能撤回 / 编辑）；
// 电脑端回送达 → 从排队拿掉、时间线记 user（now）；回失败 → 放回排队写明原因，这一轮做完照常发出（不丢）；
// 编辑改文字；旧电脑端不支持时不发 inject、写明原因；结果没回来这一轮就结束了也照常发出；负责 AI 的 send_to_worker 带 now 也插话。
// 用法（在仓库根目录）：node relay/test/e2e-inject.mjs relay
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
const RELAY = process.argv[2];
const port = await new Promise((r) => { const s = net.createServer(); s.listen(0, () => { const p = s.address().port; s.close(() => r(p)); }); });
const data = fs.mkdtempSync(path.join(os.tmpdir(), 'e2e-data-'));
const env = { ...process.env, PORT: String(port), DATA_DIR: data, RELAY_SECRET: 'x'.repeat(40), RELAY_PASSWORD: 'pw123456', RELAY_AGENT_TOKEN: 'agtok-123456', SECRETARY_RELAY_DELAY_MS: '50', LEAD_BATCH_MS: '50', LEAD_BATCH_MAX_MS: '100', SUPERVISOR_AWAY_MS: '0' };
const relay = spawn('npx', ['tsx', 'src/server.ts'], { cwd: RELAY, env, stdio: ['ignore', 'pipe', 'pipe'] });
let log = '';
relay.stdout.on('data', (d) => (log += d));
relay.stderr.on('data', (d) => (log += d));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let ok = 0, bad = 0;
const check = (cond, name, extra) => { if (cond) { ok++; console.log('✔', name); } else { bad++; console.log('✘', name, extra ?? ''); } };
for (let i = 0; i < 100; i++) { try { await fetch(`http://127.0.0.1:${port}/api/version`); break; } catch { await sleep(200); } }

let rq = 0;
async function connectAgent(id, name, features) {
  const a = { msgs: [], replies: new Map() };
  a.ws = new WebSocket(`ws://127.0.0.1:${port}/ws?role=agent&token=agtok-123456`);
  a.ws.onmessage = (e) => {
    const m = JSON.parse(e.data);
    a.msgs.push(m);
    if (m.t === 'sup_reply') return a.replies.get(m.reqId)?.(m);
    if (m.reqId && m.t !== 'sup_run') a.ws.send(JSON.stringify({ t: 'reply', reqId: m.reqId, ok: true, data: {} }));
  };
  await new Promise((r) => (a.ws.onopen = r));
  a.ws.send(JSON.stringify({ t: 'hello', machine: { id, name }, projects: [{ id: 'p1', name: 'proj', path: '/tmp/proj', isGit: false }], running: [], features }));
  a.ev = (sid, event) => a.ws.send(JSON.stringify({ t: 'event', sessionId: sid, event }));
  a.call = (roundId, tool, args) => new Promise((r) => { const reqId = `c${++rq}`; a.replies.set(reqId, r); a.ws.send(JSON.stringify({ t: 'sup_call', reqId, roundId, tool, args })); });
  a.done = (roundId) => a.ws.send(JSON.stringify({ t: 'sup_done', roundId, ok: true, text: '' }));
  a.waitFor = async (pred, what, ms = 5000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { const m = a.msgs.find(pred); if (m) { a.msgs.splice(a.msgs.indexOf(m), 1); return m; } await sleep(30); } throw new Error('等不到 ' + what + '\n' + log.slice(-2000)); };
  a.none = async (pred, ms = 400) => { await sleep(ms); return !a.msgs.some(pred); };
  return a;
}
const BASE = ['lead', 'secretary', 'supervisor', 'files', 'report_status'];
const agent = await connectAgent('mac', '家里Mac', [...BASE, 'inject_now']);
const old = await connectAgent('old', '旧电脑', BASE);
await sleep(200);

// 假网页
const login = await (await fetch(`http://127.0.0.1:${port}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: 'admin', password: 'pw123456' }) })).json();
const client = new WebSocket(`ws://127.0.0.1:${port}/ws?role=client&token=${login.token}`);
const cmsgs = [];
client.onmessage = (e) => cmsgs.push(JSON.parse(e.data));
await new Promise((r) => (client.onopen = r));
await sleep(200);
const csend = (m) => client.send(JSON.stringify(m));
const creply = async (m) => { const reqId = `r${++rq}`; csend({ ...m, reqId }); for (let i = 0; i < 100; i++) { const x = cmsgs.find((y) => y.reqId === reqId); if (x) return x; await sleep(30); } throw new Error('网页请求没回复 ' + m.t); };
const sessNow = (id) => [...cmsgs].reverse().find((m) => m.t === 'session' && m.session.id === id)?.session;
const events = (id) => cmsgs.filter((m) => m.t === 'events' && m.sessionId === id).flatMap((m) => m.events);
const until = async (cond, what, ms = 4000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { const v = cond(); if (v) return v; await sleep(30); } throw new Error('等不到 ' + what + '\n' + log.slice(-1500)); };

/** 在某台电脑上开一个会话，让它处于“运行中” */
async function running(a, machine, text) {
  const r = await creply({ t: 'create_session', projectId: `${machine}/p1`, text });
  check(r.ok, `开会话（${machine}）`, r.error);
  const W = r.data.session.id;
  await a.waitFor((m) => m.t === 'run' && m.sessionId === W, '第一条 run');
  a.ev(W, { kind: 'status', state: 'running' });
  await until(() => sessNow(W)?.state === 'running', '运行中');
  return W;
}
const queued = (W) => sessNow(W)?.queued ?? [];

try {
  // ---------- 1. 排队 → 立即发送 → 送达 ----------
  const W = await running(agent, 'mac', '排查排队消息为什么没处理');
  csend({ t: 'send', sessionId: W, text: '别排查了，直接做方案 B' });
  await until(() => queued(W).length === 1, '进排队');
  check(!agent.msgs.some((m) => m.t === 'run' && m.sessionId === W), '运行中发的消息默认排队，不发给电脑');
  const q1 = queued(W)[0];
  csend({ t: 'queue', sessionId: W, id: q1.id, action: 'now' });
  const inj = await agent.waitFor((m) => m.t === 'inject' && m.sessionId === W, 'inject');
  check(inj.id === q1.id && inj.text === '别排查了，直接做方案 B', 'inject 带排队消息的 id 和原文', JSON.stringify(inj));
  await until(() => queued(W)[0]?.now, '标插话中');
  // 插话中不能撤回 / 编辑
  csend({ t: 'queue', sessionId: W, id: q1.id, action: 'cancel' });
  csend({ t: 'queue', sessionId: W, id: q1.id, action: 'edit', text: '改了' });
  await sleep(300);
  check(queued(W).length === 1 && queued(W)[0].text === '别排查了，直接做方案 B', '插话中不能撤回、不能编辑');
  agent.ev(W, { kind: 'inject', id: q1.id, ok: true });
  agent.ev(W, { kind: 'text', text: '收到，改做方案 B' });
  await until(() => !queued(W).length, '送达后从排队拿掉');
  const users = events(W).filter((e) => e.kind === 'user');
  check(users.at(-1)?.text === '别排查了，直接做方案 B' && users.at(-1)?.now === true, '时间线记 user（now）', JSON.stringify(users));
  check(!events(W).some((e) => e.kind === 'inject'), 'inject 结果不进时间线');
  const order = events(W).map((e) => e.kind);
  check(order.lastIndexOf('user') < order.lastIndexOf('text'), '插话消息在工人回复前面');

  // ---------- 2. 编辑；立即发送失败 → 放回排队，这一轮做完照常发出 ----------
  csend({ t: 'send', sessionId: W, text: '顺便更新文档' });
  await until(() => queued(W).length === 1, '第二条排队');
  const q2 = queued(W)[0];
  csend({ t: 'queue', sessionId: W, id: q2.id, action: 'edit', text: '  顺便更新 docs/queue.md  ' });
  await until(() => queued(W)[0]?.text === '顺便更新 docs/queue.md', '编辑生效');
  csend({ t: 'queue', sessionId: W, id: q2.id, action: 'edit', text: '   ' });
  await sleep(200);
  check(queued(W)[0]?.text === '顺便更新 docs/queue.md', '空内容不改');
  csend({ t: 'queue', sessionId: W, id: q2.id, action: 'now' });
  await agent.waitFor((m) => m.t === 'inject' && m.id === q2.id, 'inject 2');
  agent.ev(W, { kind: 'inject', id: q2.id, ok: false, reason: '换了模型，要等这一轮做完再发' });
  await until(() => queued(W)[0]?.nowFail, '失败写明原因');
  check(!queued(W)[0].now && /换了模型/.test(queued(W)[0].nowFail), '失败：去掉插话中、写原因、仍在排队', JSON.stringify(queued(W)));
  check(events(W).some((e) => e.kind === 'notice' && /立即发送没送进去/.test(e.text)), '时间线提示没送进去');
  agent.ev(W, { kind: 'status', state: 'idle' });
  const run2 = await agent.waitFor((m) => m.t === 'run' && m.sessionId === W, '这一轮做完照常发出');
  check(run2.text === '顺便更新 docs/queue.md', '照常发出的是编辑后的文字', run2.text);
  agent.ev(W, { kind: 'status', state: 'running' });
  await until(() => sessNow(W)?.state === 'running', '又在跑');

  // ---------- 3. 插话结果没回来这一轮就结束了：照常发出 ----------
  csend({ t: 'send', sessionId: W, text: '第三条' });
  await until(() => queued(W).length === 1, '第三条排队');
  csend({ t: 'queue', sessionId: W, id: queued(W)[0].id, action: 'now' });
  await agent.waitFor((m) => m.t === 'inject', 'inject 3');
  agent.ev(W, { kind: 'status', state: 'idle' });
  const run3 = await agent.waitFor((m) => m.t === 'run' && m.sessionId === W, '结果没回来也照常发出');
  check(run3.text === '第三条', '第三条照常发出');
  agent.ev(W, { kind: 'status', state: 'running' });
  await until(() => sessNow(W)?.state === 'running', '又在跑 2');

  // ---------- 4. 撤回 ----------
  csend({ t: 'send', sessionId: W, text: '不要了' });
  await until(() => queued(W).length === 1, '第四条排队');
  csend({ t: 'queue', sessionId: W, id: queued(W)[0].id, action: 'cancel' });
  await until(() => !queued(W).length, '撤回');
  agent.ev(W, { kind: 'status', state: 'idle' });
  check(await agent.none((m) => m.t === 'run' && m.sessionId === W), '撤回的不再发出');

  // ---------- 5. 旧电脑端：不发 inject，写明原因，照常排队 ----------
  const O = await running(old, 'old', '旧电脑上的活');
  csend({ t: 'send', sessionId: O, text: '急事' });
  await until(() => queued(O).length === 1, '旧电脑排队');
  csend({ t: 'queue', sessionId: O, id: queued(O)[0].id, action: 'now' });
  await until(() => queued(O)[0]?.nowFail, '旧电脑写明原因');
  check(/版本旧/.test(queued(O)[0].nowFail) && !queued(O)[0].now, '旧电脑端：写明版本旧', JSON.stringify(queued(O)));
  check(await old.none((m) => m.t === 'inject'), '旧电脑端不发 inject');
  old.ev(O, { kind: 'status', state: 'idle' });
  const runO = await old.waitFor((m) => m.t === 'run' && m.sessionId === O, '旧电脑这一轮做完照常发出');
  check(runO.text === '急事', '旧电脑照常发出');

  // ---------- 6. 负责 AI 的 send_to_worker 带 now：工人在跑就插话；不带 now 照常排队 ----------
  const c = await creply({ t: 'task_create', title: '新怪物', lead: true, text: '做新怪物' });
  const T = c.data?.task?.id ?? c.task?.id;
  let r = await agent.waitFor((m) => m.t === 'sup_run' && m.role === 'lead' && m.taskId === T, '负责 AI 第一轮');
  const cw = await agent.call(r.roundId, 'create_worker', { project: 'proj', text: '做新怪物' });
  const LW = cw.data?.sessionId;
  await agent.waitFor((m) => m.t === 'run' && m.sessionId === LW, '工人开始');
  agent.ev(LW, { kind: 'status', state: 'running' });
  await until(() => sessNow(LW)?.state === 'running', '工人在跑');
  const s1 = await agent.call(r.roundId, 'send_to_worker', { sessionId: LW, text: '先停下，改做 B 方案', now: true });
  check(s1.ok && /立即插话/.test(s1.data?.result ?? ''), 'send_to_worker now：回“已立即插话”', JSON.stringify(s1));
  const li = await agent.waitFor((m) => m.t === 'inject' && m.sessionId === LW, '负责 AI 的插话');
  check(li.source === 'lead' && /改做 B 方案/.test(li.text), 'inject 带来源 lead', JSON.stringify(li));
  const s2 = await agent.call(r.roundId, 'send_to_worker', { sessionId: LW, text: '做完记得跑测试' });
  check(s2.ok && /已排队/.test(s2.data?.result ?? ''), '不带 now 照常排队', JSON.stringify(s2));
  check(await agent.none((m) => m.t === 'inject' && m.sessionId === LW), '不带 now 不插话');
  agent.ev(LW, { kind: 'inject', id: li.id, ok: true });
  await until(() => events(LW).some((e) => e.kind === 'user' && e.now && e.source === 'lead'), '负责 AI 的插话记进时间线');
  check(queued(LW).length === 1 && queued(LW)[0].text === '做完记得跑测试', '排队里只剩没插话的那条');
  agent.done(r.roundId);
} catch (err) {
  bad++;
  console.log('✘ 出错', err.message);
}
console.log(`\n${ok} 通过，${bad} 失败`);
relay.kill();
process.exit(bad ? 1 : 0);
