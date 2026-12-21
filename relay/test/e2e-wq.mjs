// 端到端：真 relay + 假 agent / 假网页。发给工人的消息排队（workqueue.ts）：
// 1. 工人这一轮做完时，排队的几条普通消息合成一条发出（带说明、编号、来源），时间线 user 记 via=queue、queuedAt、merged；
// 2. 工人空闲时直接发的记 via=direct；
// 3. 插话只发选中的一条；送达记 via=now；
// 4. 自动插话：秘书转来的消息排队超过阈值（测试里 WQ_AUTO_NOW_MS=600）、工人还在跑，自动插话一次；失败后不再重试；
// 5. 服务器日志有 [wq] enqueue / deliver / now-try / now-fail 行。
// 用法（在仓库根目录）：node relay/test/e2e-wq.mjs relay
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
const RELAY = process.argv[2];
const port = await new Promise((r) => { const s = net.createServer(); s.listen(0, () => { const p = s.address().port; s.close(() => r(p)); }); });
const data = fs.mkdtempSync(path.join(os.tmpdir(), 'e2e-data-'));
const env = { ...process.env, PORT: String(port), DATA_DIR: data, RELAY_SECRET: 'x'.repeat(40), RELAY_PASSWORD: 'pw123456', RELAY_AGENT_TOKEN: 'agtok-123456', SECRETARY_RELAY_DELAY_MS: '50', LEAD_BATCH_MS: '50', LEAD_BATCH_MAX_MS: '100', SUPERVISOR_AWAY_MS: '0', WQ_AUTO_NOW_MS: '600', WQ_TICK_MS: '100' };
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
const BASE = ['secretary', 'supervisor', 'files', 'report_status'];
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
  // ---------- 1. 直接发 / 排队合并 ----------
  const W = await running(agent, 'mac', '做登录页');
  const u0 = events(W).find((e) => e.kind === 'user');
  check(u0?.via === 'direct' && !u0.queuedAt, '空闲时直接发：via=direct', JSON.stringify(u0));
  csend({ t: 'send', sessionId: W, text: '按钮改成蓝色' });
  await until(() => queued(W).length === 1, '第一条排队');
  csend({ t: 'send', sessionId: W, text: '不对，按钮改成绿色' });
  await until(() => queued(W).length === 2, '第二条排队');
  agent.ev(W, { kind: 'status', state: 'idle' });
  const run = await agent.waitFor((m) => m.t === 'run' && m.sessionId === W, '这一轮做完发出');
  check(/以下是你忙的时候收到的 2 条消息，冲突时以后面的为准/.test(run.text) && run.text.indexOf('蓝色') < run.text.indexOf('绿色'), '两条合成一条发出，按先后', run.text);
  check(/【1】.* 来自用户：\n按钮改成蓝色/.test(run.text) && /【2】/.test(run.text), '每条带编号和来源', run.text);
  check(await agent.none((m) => m.t === 'run' && m.sessionId === W, 300), '只发一轮，不拆成两轮');
  await until(() => !queued(W).length, '排队清空');
  const u1 = events(W).filter((e) => e.kind === 'user').at(-1);
  check(u1?.via === 'queue' && u1.merged === 2 && typeof u1.queuedAt === 'number' && u1.queuedAt <= u1.ts, '时间线记 via=queue、merged、queuedAt', JSON.stringify(u1));
  agent.ev(W, { kind: 'status', state: 'running' });
  await until(() => sessNow(W)?.state === 'running', '又在跑');

  // ---------- 2. 插话：只发选中的一条 ----------
  csend({ t: 'send', sessionId: W, text: '先别提交' });
  await until(() => queued(W).length === 1, '插话前第一条');
  csend({ t: 'send', sessionId: W, text: '改用方案 B' });
  await until(() => queued(W).length === 2, '插话前第二条');
  csend({ t: 'queue', sessionId: W, id: queued(W)[1].id, action: 'now' });
  const inj = await agent.waitFor((m) => m.t === 'inject' && m.sessionId === W, 'inject');
  check(inj.text === '改用方案 B' && inj.id === queued(W)[1].id, '只插入选中消息', inj.text);
  await until(() => queued(W)[1].now && !queued(W)[0].now, '只有选中消息在发送');
  agent.ev(W, { kind: 'inject', id: inj.id, ok: true });
  await until(() => queued(W).length === 1 && queued(W)[0].text === '先别提交', '送达后保留另一条');
  const u2 = events(W).filter((e) => e.kind === 'user').at(-1);
  check(u2?.now === true && u2.via === 'now' && u2.text === inj.text, '时间线记 via=now', JSON.stringify(u2));

  // ---------- 3. 自动插话（秘书转给事项执行会话的消息排够阈值） ----------
  const c = await creply({ t: 'task_create', title: '新怪物', text: '做新怪物', projectId: 'mac/p1', machineId: 'mac' });
  const LW = c.data?.task?.sessionIds?.[0] ?? c.task?.sessionIds?.[0];
  const T = c.data?.task?.id ?? c.task?.id;
  await agent.waitFor((m) => m.t === 'run' && m.sessionId === LW, '执行会话开始');
  agent.ev(LW, { kind: 'status', state: 'running' });
  await until(() => sessNow(LW)?.state === 'running', '执行会话在跑');
  csend({ t: 'sup_send', text: '新怪物血量改成 200' });
  const r = await agent.waitFor((m) => m.t === 'sup_run' && m.role === 'secretary' && m.trigger === 'user', '秘书轮');
  const s1 = await agent.call(r.roundId, 'relay_to_task', { taskId: T, text: '血量改成 200', relation: 'supplement' });
  check(s1.ok && s1.data?.result === 'queued', '不带 now 先排队', JSON.stringify(s1));
  agent.done(r.roundId);
  check(await agent.none((m) => m.t === 'inject' && m.sessionId === LW, 300), '没到阈值不插');
  const ai = await agent.waitFor((m) => m.t === 'inject' && m.sessionId === LW, '排够阈值自动插话', 4000);
  check(/血量改成 200/.test(ai.text) && ai.source === 'secretary', '自动插话带原文和来源', JSON.stringify(ai));
  await until(() => queued(LW)[0]?.autoNow, '标记已自动试过');
  agent.ev(LW, { kind: 'inject', id: ai.id, ok: false, reason: '工人这一轮刚好结束了' });
  await until(() => queued(LW)[0]?.nowFail, '失败放回排队');
  check(await agent.none((m) => m.t === 'inject' && m.sessionId === LW, 1500), '失败后不再自动重试');
  agent.ev(LW, { kind: 'status', state: 'idle' });
  const lr = await agent.waitFor((m) => m.t === 'run' && m.sessionId === LW && /血量/.test(m.text), '这一轮做完照常发出');
  check(lr.source === 'secretary', '照常发出，来源 secretary');

  // ---------- 4. [wq] 日志 ----------
  check(/\[wq\] enqueue sid=\S+ src=user/.test(log), '[wq] enqueue 日志');
  check(/\[wq\] deliver sid=\S+ via=queue n=2/.test(log), '[wq] deliver via=queue n=2');
  check(/\[wq\] deliver sid=\S+ via=now n=1/.test(log), '[wq] deliver via=now n=1');
  check(/\[wq\] deliver sid=\S+ via=direct/.test(log), '[wq] deliver via=direct');
  check(/\[wq\] now-try sid=\S+ n=1 auto=1/.test(log), '[wq] now-try auto=1');
  check(/\[wq\] now-fail sid=\S+ stage=agent/.test(log), '[wq] now-fail stage=agent');
} catch (err) {
  bad++;
  console.log('✘ 出错', err.message);
}
console.log(`\n${ok} 通过，${bad} 失败`);
relay.kill();
process.exit(bad ? 1 : 0);
