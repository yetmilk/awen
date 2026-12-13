// 端到端：真 relay + 假 agent / 假网页 / 假手机（只验证流程，不跑模型）。“观察中”：
// mark_done 带 watch 进入观察期（不发待关闭卡片）、工人出错算复发（回到进行中、推送、叫负责 AI）、复发次数接着算、
// 到期叫负责 AI 核对、watch_report 没复发自动关闭并推送结论、负责 AI 不回报过了宽限时间系统自己关、用户说又出现了。
// 用法（在仓库根目录）：node relay/test/e2e-watch.mjs relay
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
const RELAY = process.argv[2];
const port = await new Promise((r) => { const s = net.createServer(); s.listen(0, () => { const p = s.address().port; s.close(() => r(p)); }); });
const data = fs.mkdtempSync(path.join(os.tmpdir(), 'e2e-data-'));
const env = { ...process.env, PORT: String(port), DATA_DIR: data, RELAY_SECRET: 'x'.repeat(40), RELAY_PASSWORD: 'pw123456', RELAY_AGENT_TOKEN: 'agtok-123456', SECRETARY_RELAY_DELAY_MS: '50', LEAD_BATCH_MS: '50', LEAD_BATCH_MAX_MS: '100', SUPERVISOR_AWAY_MS: '0', PUSH_WS_QUERY_TOKEN: '1', DONE_BATCH_MS: '300', DONE_CHECK_MS: '1500', WATCH_DAY_MS: '1500', WATCH_TICK_MS: '150', WATCH_FINAL_GRACE_MS: '1200' };
const relay = spawn('npx', ['tsx', 'src/server.ts'], { cwd: RELAY, env, stdio: ['ignore', 'pipe', 'pipe'] });
let log = '';
relay.stdout.on('data', (d) => (log += d));
relay.stderr.on('data', (d) => (log += d));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let ok = 0, bad = 0;
const check = (cond, name, extra) => { if (cond) { ok++; console.log('✔', name); } else { bad++; console.log('✘', name, extra ?? ''); } };
for (let i = 0; i < 100; i++) { try { await fetch(`http://127.0.0.1:${port}/api/version`); break; } catch { await sleep(200); } }

// 假 agent：git info 按会话回（ahead / dirty），fail 里的会话回失败（当作核对不了）
const agentMsgs = [];
const gitInfo = new Map();
const gitFail = new Set();
// 系统执行的合并 / 推送（git 的非 info 操作）：hold 时先不回，release() 再回（模拟执行要一会儿）
let gitHold = false;
const held = [];
const release = () => { gitHold = false; for (const id of held.splice(0)) agent.send(JSON.stringify({ t: 'reply', reqId: id, ok: true, data: { text: '完成' } })); };
const agent = new WebSocket(`ws://127.0.0.1:${port}/ws?role=agent&token=agtok-123456`);
const replies = new Map();
agent.onmessage = (e) => {
  const m = JSON.parse(e.data);
  agentMsgs.push(m);
  if (m.t === 'sup_reply') return replies.get(m.reqId)?.(m);
  if (m.t === 'git' && m.op === 'info') {
    if (gitFail.has(m.sessionId)) return agent.send(JSON.stringify({ t: 'reply', reqId: m.reqId, ok: false, error: '查不了' }));
    return agent.send(JSON.stringify({ t: 'reply', reqId: m.reqId, ok: true, data: { mode: 'worktree', dirty: 0, ahead: 0, gh: false, ...(gitInfo.get(m.sessionId) ?? {}) } }));
  }
  if (m.t === 'git' && gitHold) return void held.push(m.reqId);
  if (m.reqId && m.t !== 'sup_run') agent.send(JSON.stringify({ t: 'reply', reqId: m.reqId, ok: true, data: {} }));
};
await new Promise((r) => (agent.onopen = r));
agent.send(JSON.stringify({ t: 'hello', machine: { id: 'mac', name: '家里Mac' }, projects: [{ id: 'p1', name: 'proj', path: '/tmp/proj', isGit: true }], running: [], features: ['lead', 'secretary', 'supervisor', 'files', 'report_status', 'worktree', 'help', 'done_mark', 'watch'] }));
let rq = 0;
const call = (roundId, tool, args) => new Promise((r) => { const reqId = `c${++rq}`; replies.set(reqId, r); agent.send(JSON.stringify({ t: 'sup_call', reqId, roundId, tool, args })); });
const done = (roundId) => agent.send(JSON.stringify({ t: 'sup_done', roundId, ok: true, text: '' }));
const waitFor = async (pred, what, ms = 5000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { const m = agentMsgs.find(pred); if (m) { agentMsgs.splice(agentMsgs.indexOf(m), 1); return m; } await sleep(30); } throw new Error('等不到 ' + what + '\n' + log.slice(-2000)); };
const ev = (sid, event) => agent.send(JSON.stringify({ t: 'event', sessionId: sid, event }));

// 假网页
const login = await (await fetch(`http://127.0.0.1:${port}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: 'admin', password: 'pw123456' }) })).json();
const client = new WebSocket(`ws://127.0.0.1:${port}/ws?role=client&token=${login.token}`);
const cmsgs = [];
client.onmessage = (e) => cmsgs.push(JSON.parse(e.data));
await new Promise((r) => (client.onopen = r));
await sleep(200);
const csend = (m) => client.send(JSON.stringify(m));
const creply = async (m) => { const reqId = `r${++rq}`; csend({ ...m, reqId }); for (let i = 0; i < 100; i++) { const x = cmsgs.find((y) => y.reqId === reqId); if (x) return x; await sleep(30); } throw new Error('网页请求没回复 ' + m.t); };
const taskNow = (id) => [...cmsgs].reverse().find((m) => m.t === 'tasks')?.tasks.find((t) => t.id === id);
const sessNow = (id) => [...cmsgs].reverse().find((m) => m.t === 'session' && m.session.id === id)?.session;

// 假手机：收推送帧
const dev = await (await fetch(`http://127.0.0.1:${port}/api/push/devices`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${login.token}` }, body: JSON.stringify({ deviceId: 'test-phone-1', platform: 'android' }) })).json();
const pushes = [];
const pws = new WebSocket(`ws://127.0.0.1:${port}/push-ws?token=${dev.token}`);
pws.onmessage = (e) => { const m = JSON.parse(e.data); if (m.t === 'push' || m.t === 'clear') { if (m.t === 'push') pushes.push(m); pws.send(JSON.stringify({ t: 'ack', id: m.id })); } };
await new Promise((r) => (pws.onopen = r));
pws.send(JSON.stringify({ t: 'hello', deviceId: 'test-phone-1', platform: 'android', appVersion: 'test', features: ['clear'] }));
const supEvents = () => cmsgs.filter((m) => m.t === 'events').flatMap((m) => m.events).filter((e) => e.kind === 'sup_msg');
const doneMsgs = () => supEvents().filter((e) => e.doneCards?.length);
const waitEv = async (pred, what, ms = 4500) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { const e = supEvents().find(pred); if (e) return e; await sleep(30); } throw new Error('等不到 ' + what + '\n' + log.slice(-2000)); };

/** 建事项，负责 AI 开一个 worktree 工人，工人跑完一轮；返回 [事项 id, 工人 id, 工人结果那一轮] */
const setup = async (title) => {
  const c = await creply({ t: 'task_create', title, lead: true, text: title });
  const id = c.data?.task?.id ?? c.task?.id;
  const r = await waitFor((m) => m.t === 'sup_run' && m.role === 'lead' && m.taskId === id, `${title} 第一轮`);
  const cw = await call(r.roundId, 'create_worker', { project: 'proj', text: title });
  const W = cw.data?.sessionId;
  await waitFor((m) => m.t === 'run' && m.sessionId === W, `${title} 的工人开始`);
  done(r.roundId);
  ev(W, { kind: 'workspace', mode: 'worktree', path: `/tmp/wt-${W}`, branch: `errand/${W.slice(0, 6)}`, base: 'main', created: true });
  ev(W, { kind: 'status', state: 'running' });
  ev(W, { kind: 'status', state: 'idle' });
  const run = await waitFor((m) => m.t === 'sup_run' && m.role === 'lead' && m.taskId === id && m.trigger === 'worker', `${title} 工人结果轮`);
  return [id, W, run];
};

const chat = (id) => cmsgs.filter((m) => m.t === 'events').flatMap((m) => m.events).filter((e) => e.kind === 'lead_msg').map((e) => e.text);
const waitTask = async (id, pred, what, ms = 5000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { const t = taskNow(id); if (t && pred(t)) return t; await sleep(30); } throw new Error('等不到 ' + what + ' ' + JSON.stringify(taskNow(id)) + '\n' + log.slice(-2000)); };

try {
  csend({ t: 'sup_presence', present: true });
  await sleep(100);

  // ---------- 1. mark_done 带 watch：进入观察中，不发待关闭卡片 ----------
  let [A, WA, run] = await setup('修掉线');
  let r = await call(run.roundId, 'mark_done', { result: '掉线修好了', watch: { days: 1, signals: '还会不会掉线', kinds: ['worker_error', 'cpu'] } });
  check(!r.ok && /不认得：cpu/.test(r.error), '不认得的信号类型被退回', r.error);
  r = await call(run.roundId, 'mark_done', { result: '掉线修好了', watch: { days: 1, signals: '还会不会掉线', kinds: ['worker_error'] } });
  check(r.ok && /观察中/.test(r.data?.note), 'mark_done 带 watch', r.error);
  done(run.roundId);
  let tA = await waitTask(A, (t) => t.watch, 'A 观察中');
  check(!tA.done && tA.status === 'in_progress' && tA.watch.relapses === 0 && tA.watch.until - tA.watch.since === 1500 && tA.watch.signals === '还会不会掉线', '事项观察中（没有待关闭），记了开始 / 到期 / 说明', JSON.stringify(tA));
  check(chat().some((t) => /先观察 1 天/.test(t) && /不用你点关闭/.test(t)), '事项聊天里说了观察期');
  await sleep(500);
  check(!doneMsgs().some((e) => e.doneCards.includes(A)), '不发“待关闭”卡片');

  // ---------- 2. 工人出错：复发 → 回到进行中、推送、叫负责 AI ----------
  ev(WA, { kind: 'status', state: 'running' });
  ev(WA, { kind: 'status', state: 'error' });
  tA = await waitTask(A, (t) => t.watch?.endedAt, 'A 复发');
  check(tA.watch.relapses === 1 && /工人出错/.test(tA.watch.endReason), '工人出错算复发，复发次数 +1', JSON.stringify(tA.watch));
  run = await waitFor((m) => m.t === 'sup_run' && m.role === 'lead' && m.taskId === A && m.trigger === 'watch', 'A 复发后的一轮');
  check(/又出现了/.test(run.prompt) && /重新处理/.test(run.prompt), '负责 AI 的输入里说复发了、要重新处理');
  await sleep(100);
  check(pushes.some((p) => /「修掉线」又出现了/.test(p.title)), '复发推送了', JSON.stringify(pushes.map((p) => p.title)));
  check(chat().some((t) => /事项回到进行中（第 1 次复发）/.test(t)), '聊天里告知复发');
  // 修好了再观察：复发次数接着算
  r = await call(run.roundId, 'mark_done', { result: '又修了一遍', watch: { days: 1 } });
  check(r.ok, '再次进入观察期', r.error);
  done(run.roundId);
  tA = await waitTask(A, (t) => t.watch && !t.watch.endedAt, 'A 再观察');
  check(tA.watch.relapses === 1, '复发次数接着算', JSON.stringify(tA.watch));

  // ---------- 3. 到期：叫负责 AI 核对，没复发就自动关闭、推送结论 ----------
  run = await waitFor((m) => m.t === 'sup_run' && m.role === 'lead' && m.taskId === A && m.trigger === 'watch', 'A 到期核对', 4000);
  check(/最终核对/.test(run.prompt) && /事项在观察中/.test(run.prompt), '到期时负责 AI 开一轮最终核对');
  r = await call(run.roundId, 'watch_report', { relapsed: false, text: '这期间没再掉线' });
  check(r.ok && /自动关闭/.test(r.data?.note), 'watch_report 没复发', r.error);
  done(run.roundId);
  tA = await waitTask(A, (t) => t.status === 'closed', 'A 自动关闭');
  check(true, '到期没复发：自动关闭（不用点关闭）');
  await sleep(100);
  check(pushes.some((p) => /「修掉线」已确认完成/.test(p.title) && /观察1天没再出现，已确认完成并关闭：这期间没再掉线/.test(p.body)), '推送了结论', JSON.stringify(pushes.map((p) => p.body)));
  check(!!sessNow(WA)?.archivedAt, '停着的工人一起归档');

  // ---------- 4. 负责 AI 不回报：过了宽限时间系统自己关 ----------
  const [B, , rb] = await setup('内存泄漏');
  r = await call(rb.roundId, 'mark_done', { result: '泄漏修了', watch: { days: 0.5 } });
  check(r.ok, 'B 观察半天', r.error);
  done(rb.roundId);
  run = await waitFor((m) => m.t === 'sup_run' && m.role === 'lead' && m.taskId === B && m.trigger === 'watch', 'B 到期核对', 4000);
  done(run.roundId); // 没回报
  await waitTask(B, (t) => t.status === 'closed', 'B 宽限后自动关闭', 4000);
  check(true, '负责 AI 没回报：过了宽限时间系统自己关');

  // ---------- 5. 用户说又出现了：负责 AI watch_report 复发 ----------
  const [C, , rc] = await setup('偶发白屏');
  r = await call(rc.roundId, 'mark_done', { result: '白屏修了', watch: { days: 20 } });
  done(rc.roundId);
  await waitTask(C, (t) => t.watch, 'C 观察中');
  csend({ t: 'lead_send', taskId: C, text: '又白屏了' });
  run = await waitFor((m) => m.t === 'sup_run' && m.role === 'lead' && m.taskId === C && m.trigger === 'user', 'C 用户轮');
  check(/事项在观察中（观察中 · 还剩20天 · 复发0次）/.test(run.prompt) && !/最终核对/.test(run.prompt), '负责 AI 的输入里有观察中（还剩几天）', run.prompt.match(/## 事项在观察中.*/)?.[0]);
  r = await call(run.roundId, 'watch_report', { relapsed: true, text: '用户说又白屏了' });
  check(r.ok, 'watch_report 复发', r.error);
  done(run.roundId);
  const tC = await waitTask(C, (t) => t.watch?.endedAt, 'C 复发');
  check(tC.status === 'in_progress' && tC.watch.relapses === 1, '回到进行中、复发 1 次');
  await sleep(300);
  check(!agentMsgs.some((m) => m.t === 'sup_run' && m.taskId === C && m.trigger === 'watch'), '负责 AI 自己报的复发不再多叫一轮');
} catch (err) {
  bad++;
  console.log('✘', err.message);
}
console.log(`\n${ok} 通过，${bad} 失败`);
relay.kill();
fs.rmSync(data, { recursive: true, force: true });
process.exit(bad ? 1 : 0);
