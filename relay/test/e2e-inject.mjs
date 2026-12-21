// 端到端：真 relay + 假 agent / 假网页（只验证流程，不跑模型）。排队消息“立即发送”（插话）/ 编辑 / 撤回：
// 工人在跑时发的消息排队；点立即发送 → relay 发 inject 给电脑端、排队里标“插话中”（这时不能撤回 / 编辑）；
// 电脑端回送达 → 从排队拿掉、时间线记 user（now）；回失败 → 放回排队写明原因，这一轮做完照常发出（不丢）；
// 编辑改文字；旧电脑端不支持时不发 inject、写明原因；结果没回来这一轮就结束了也照常发出；秘书 relay_to_task 带 now 也插话。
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
  check(events(W).some((e) => e.kind === 'notice' && /本轮未送达/.test(e.text)), '时间线提示没送进去');
  agent.ev(W, { kind: 'status', state: 'idle' });
  const run2 = await agent.waitFor((m) => m.t === 'run' && m.sessionId === W, '这一轮做完照常发出');
  check(run2.text === '顺便更新 docs/queue.md', '照常发出的是编辑后的文字', run2.text);
  agent.ev(W, { kind: 'inject', id: q2.id, ok: true });
  check(await agent.none(m => m.t === 'run' && m.sessionId === W) &&
    events(W).filter(e => e.kind === 'user' && e.queuedAt === q2.ts && e.via === 'queue').length === 1 &&
    !events(W).some(e => e.kind === 'user' && e.queuedAt === q2.ts && e.now), '失败回队后只消费一次，迟到的成功回执不重复记账');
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

  // 停止已发出、状态还没回来时收到第一条回执，第二条必须保留，不能追进旧一轮。
  const burst = await running(agent, 'mac', '连续追问');
  for (const text of ['第一条', '第二条']) csend({ t: 'send', sessionId: burst, text, now: true });
  const head = await agent.waitFor(m => m.t === 'inject' && m.sessionId === burst, '收到第一条');
  await until(() => queued(burst)[1]?.afterReceipt, '第二条等回执');
  csend({ t: 'stop', sessionId: burst });
  await agent.waitFor(m => m.t === 'stop' && m.sessionId === burst, '收到停止');
  agent.ev(burst, { kind: 'inject', id: head.id, ok: true });
  agent.ev(burst, { kind: 'status', state: 'stopped' });
  await until(() => sessNow(burst)?.state === 'stopped' && queued(burst).length === 1, '停下保留第二条');
  check(sessNow(burst).queuePaused && queued(burst)[0].text === '第二条' && !queued(burst)[0].afterReceipt &&
    await agent.none(m => m.t === 'inject' && m.sessionId === burst), '停止途中收到回执不会继续发，保留后续草稿');
  csend({ t: 'queue', sessionId: burst, id: queued(burst)[0].id, action: 'run' });
  const resumedBurst = await agent.waitFor(m => m.t === 'run' && m.sessionId === burst, '恢复发送');
  check(resumedBurst.text === '第二条' && !queued(burst).length, '手动恢复只发送未送达的消息');
  agent.ev(burst, { kind: 'status', state: 'idle' });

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

  // ---------- 6. 秘书 relay_to_task 带 now：执行会话在跑就插话；不带 now 照常排队 ----------
  const c = await creply({ t: 'task_create', title: '新怪物', text: '做新怪物', projectId: 'mac/p1', machineId: 'mac' });
  const T = c.data?.task?.id ?? c.task?.id;
  const LW = c.data?.task?.sessionIds?.[0] ?? c.task?.sessionIds?.[0];
  await agent.waitFor((m) => m.t === 'run' && m.sessionId === LW, '执行会话开始');
  agent.ev(LW, { kind: 'status', state: 'running' });
  await until(() => sessNow(LW)?.state === 'running', '执行会话在跑');
  /** 你在秘书聊天里说一句，秘书把它转给事项 */
  const relayVia = async (said, text, now) => {
    csend({ t: 'sup_send', text: said });
    const r = await agent.waitFor((m) => m.t === 'sup_run' && m.role === 'secretary' && m.trigger === 'user', '秘书轮');
    const x = await agent.call(r.roundId, 'relay_to_task', { taskId: T, text, relation: 'supplement', ...(now ? { now: true } : {}) });
    agent.done(r.roundId);
    return x;
  };
  const s1 = await relayVia('新怪物先停下，改做 B 方案', '先停下，改做 B 方案', true);
  check(s1.ok && s1.data?.delivered, 'relay_to_task now：转出去了', JSON.stringify(s1));
  const li = await agent.waitFor((m) => m.t === 'inject' && m.sessionId === LW, '秘书的插话');
  check(li.source === 'secretary' && /改做 B 方案/.test(li.text), 'inject 带来源 secretary', JSON.stringify(li));
  const s2 = await relayVia('新怪物做完记得跑测试', '做完记得跑测试');
  check(s2.ok && s2.data?.result === 'queued', '不带 now 照常排队', JSON.stringify(s2));
  check(await agent.none((m) => m.t === 'inject' && m.sessionId === LW), '不带 now 不插话');
  agent.ev(LW, { kind: 'inject', id: li.id, ok: true });
  await until(() => events(LW).some((e) => e.kind === 'user' && e.now && e.source === 'secretary'), '秘书的插话记进时间线');
  check(queued(LW).length === 1 && /做完记得跑测试/.test(queued(LW)[0].text), '排队里只剩没插话的那条', JSON.stringify(queued(LW)));
  // 下一轮实际用 Codex，秘书和旧网页都不能插话。修改下一轮的模型不能改变本轮能力。
  agent.ev(LW, { kind: 'status', state: 'idle' });
  await agent.waitFor(m => m.t === 'run' && m.sessionId === LW, '执行会话第二轮');
  agent.ev(LW, { kind: 'status', state: 'running' });
  agent.ev(LW, { kind: 'init', model: 'gpt-6.3-astra', claudeSessionId: 'thread', claudeAccountId: 'codex' });
  await until(() => sessNow(LW)?.actualModel === 'gpt-6.3-astra', 'Codex 接手');
  const s3 = await relayVia('新怪物补充核对范围', '补充核对范围', true);
  check(s3.ok && s3.data?.result === 'queued', 'Codex 运行中向秘书明确回排队', JSON.stringify(s3));
  const q = await until(() => queued(LW)[0]?.nowFail && queued(LW)[0], 'Codex 消息留在队列');
  csend({ t: 'set_model', sessionId: LW, model: 'sonnet' });
  csend({ t: 'queue', sessionId: LW, id: q.id, action: 'now' });
  agent.ev(LW, { kind: 'text', text: '原轮仍在执行' });
  await until(() => sessNow(LW)?.model === 'sonnet' && events(LW).some(e => e.text === '原轮仍在执行'), '切换下一轮型号');
  check(queued(LW).length === 1 && queued(LW)[0].id === q.id && /Codex/.test(queued(LW)[0].nowFail) &&
    !queued(LW)[0].now && await agent.none(m => m.t === 'inject' && m.sessionId === LW), '旧网页重试保留同一条，不发无效插话');
  agent.ev(LW, { kind: 'status', state: 'idle' });
  const resumed = await agent.waitFor(m => m.t === 'run' && m.sessionId === LW, 'Codex 结束后消费');
  agent.ev(LW, { kind: 'status', state: 'running' });
  await until(() => sessNow(LW)?.state === 'running' && !queued(LW).length, '下一轮开始');
  check(resumed.text.startsWith(q.text) && resumed.source === 'secretary' && !sessNow(LW).injectBlocked &&
    events(LW).filter(e => e.kind === 'user' && e.text === q.text && e.via === 'queue' && e.queuedAt === q.ts).length === 1 &&
    await agent.none(m => m.t === 'run' && m.sessionId === LW), '下一轮只发一次，恢复 Claude 插话能力');
} catch (err) {
  bad++;
  console.log('✘ 出错', err.message);
}
console.log(`\n${ok} 通过，${bad} 失败`);
relay.kill();
process.exit(bad ? 1 : 0);
