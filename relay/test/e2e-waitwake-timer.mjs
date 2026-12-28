// 端到端：真 relay + 假 agent。事项上挂着没到点的定时，执行 AI 说在等它：不因“没人叫醒”空叫；到点照常叫醒 Awen（waitwake.ts 的 timerPending）。
// 1. 对照：同样说在等、没挂定时 → 照旧叫醒；2. 用 set_wake 挂上定时（带 taskId）→ 不叫；3. 到点 → Awen 被叫来看，执行 AI 没人接再兜底叫一次。
// 用法（在仓库根目录）：node relay/test/e2e-waitwake-timer.mjs relay（要等到整分钟，约 1–2 分钟）
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
const RELAY = process.argv[2] ?? 'relay';
const port = await new Promise((r) => { const s = net.createServer(); s.listen(0, () => { const p = s.address().port; s.close(() => r(p)); }); });
const data = fs.mkdtempSync(path.join(os.tmpdir(), 'e2e-followup-'));
const env = { ...process.env, PORT: String(port), WAIT_WAKE_TICK_MS: '200', WAIT_WAKE_MS: '1500', WAIT_WAKE_MAX: '1', TODO_TICK_MS: '300', DATA_DIR: data, RELAY_SECRET: 'x'.repeat(40), RELAY_PASSWORD: 'pw123456', RELAY_AGENT_TOKEN: 'agtok-123456', SECRETARY_RELAY_DELAY_MS: '300', LEAD_BATCH_MS: '50', LEAD_BATCH_MAX_MS: '100' };
const relay = spawn('npx', ['tsx', 'src/server.ts'], { cwd: RELAY, env, stdio: ['ignore', 'pipe', 'pipe'] });
let log = '';
relay.stdout.on('data', (d) => (log += d));
relay.stderr.on('data', (d) => (log += d));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let ok = 0, bad = 0;
const check = (cond, name, extra) => { if (cond) { ok++; console.log('✔', name); } else { bad++; console.log('✘', name, extra ?? ''); } };
for (let i = 0; i < 100; i++) { try { await fetch(`http://127.0.0.1:${port}/api/version`); break; } catch { await sleep(200); } }

const FEATURES = ['projects', 'report_status', 'worktree', 'files', 'supervisor', 'sup_memory', 'orchestration', 'sup_chat', 'secretary', 'ship', 'manager'];
const msgs = [];
const replies = new Map();
const ws = new WebSocket(`ws://127.0.0.1:${port}/ws?role=agent&token=agtok-123456`);
ws.onmessage = (e) => {
  const m = JSON.parse(e.data);
  if (m.t === 'sup_reply') return replies.get(m.reqId)?.(m);
  // 事项都由 Awen 看管（12-21）：她的判断轮代答——执行 AI 说整件事做完了就验收通过，其他不动
  if (m.t === 'sup_run' && m.trigger === 'manager') {
    const claimed = /整件事做完/.test(JSON.parse(m.prompt).why ?? '');
    return ws.send(JSON.stringify({ t: 'sup_done', roundId: m.roundId, ok: true, text: JSON.stringify(claimed ? { action: 'done', reason: '核对过' } : { action: 'none' }) }));
  }
  msgs.push(m);
  if (m.t === 'git' && m.op === 'info') return ws.send(JSON.stringify({ t: 'reply', reqId: m.reqId, ok: true, data: { mode: 'worktree', dirty: 0, ahead: 0, gh: false } }));
  if (m.reqId && m.t !== 'sup_run') ws.send(JSON.stringify({ t: 'reply', reqId: m.reqId, ok: true, data: {} }));
};
await new Promise((r) => (ws.onopen = r));
ws.send(JSON.stringify({ t: 'hello', machine: { id: 'mac', name: '家里Mac' }, projects: [{ id: 'p1', name: 'proj', path: '/tmp/proj', isGit: true }], running: [], features: FEATURES }));
let rq = 0;
const call = (roundId, tool, args) => new Promise((r) => { const reqId = `c${++rq}`; replies.set(reqId, r); ws.send(JSON.stringify({ t: 'sup_call', reqId, roundId, tool, args })); });
const done = (roundId) => ws.send(JSON.stringify({ t: 'sup_done', roundId, ok: true, text: '' }));
const waitFor = async (pred, what, ms = 6000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { const m = msgs.find(pred); if (m) { msgs.splice(msgs.indexOf(m), 1); return m; } await sleep(30); } throw new Error(`等不到 ${what}\n${log.slice(-2000)}`); };
await sleep(200);

const login = await (await fetch(`http://127.0.0.1:${port}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: 'admin', password: 'pw123456' }) })).json();
const client = new WebSocket(`ws://127.0.0.1:${port}/ws?role=client&token=${login.token}`);
const cmsgs = [];
client.onmessage = (e) => cmsgs.push(JSON.parse(e.data));
await new Promise((r) => (client.onopen = r));
const csend = (m) => client.send(JSON.stringify(m));
const creply = async (m) => { const reqId = `r${++rq}`; csend({ ...m, reqId }); for (let i = 0; i < 100; i++) { const x = cmsgs.find((y) => y.reqId === reqId); if (x) return x; await sleep(30); } throw new Error('网页请求没回复 ' + m.t); };
const taskNow = (id) => [...cmsgs].reverse().find((m) => m.t === 'tasks')?.tasks.find((t) => t.id === id);
const allEvents = () => cmsgs.filter((m) => m.t === 'events').flatMap((m) => m.events);
const secUser = (m) => m.t === 'sup_run' && m.role === 'secretary' && m.trigger === 'user';
const ev = (sessionId, event) => ws.send(JSON.stringify({ t: 'event', sessionId, event }));
const runOf = (sid) => (m) => m.t === 'run' && m.sessionId === sid;
const isWake = (sid) => (m) => m.t === 'run' && m.sessionId === sid && /^系统：/.test(m.text);
const none = async (pred, ms) => { await sleep(ms); return !msgs.some(pred); };
// 账号默认时区是北京时间
const at = (() => { const d = new Date(Math.ceil((Date.now() + 25_000) / 60_000) * 60_000); return { ts: d.getTime(), s: new Date(d.getTime() + 8 * 3600_000).toISOString().slice(0, 16).replace('T', ' ') }; })();

/** 开一个事项（timer：同一轮里给它挂定时），执行 AI 说在等、结束这一轮 */
const taskOf = {};
async function openWaiting(title, reason, timer) {
  csend({ t: 'sup_send', text: `帮我${title}` });
  const sec = await waitFor(secUser, `Awen 轮（${title}）`);
  const ct = await call(sec.roundId, 'create_task', { title, text: title, project: 'proj' });
  if (!ct.ok) throw new Error('开事项失败 ' + ct.error);
  if (timer) {
    const w = await call(sec.roundId, 'set_wake', { at: at.s, taskId: ct.data.taskId, kind: 'watch', note: '核对结单' });
    check(w.ok, `Awen 给「${title}」挂上定时 ${at.s}`, w.error);
  }
  done(sec.roundId);
  const run = await waitFor((m) => m.t === 'run', `${title} 第一轮`);
  taskOf[run.sessionId] = ct.data.taskId;
  endWaiting(run.sessionId, reason);
  return run.sessionId;
}
function endWaiting(sid, reason) {
  ev(sid, { kind: 'status', state: 'running' });
  ev(sid, { kind: 'report', status: 'waiting', text: reason, waitingFor: reason });
  ev(sid, { kind: 'result', ok: true, summary: reason });
  ev(sid, { kind: 'status', state: 'idle' });
}

try {
  csend({ t: 'sup_presence', present: true });
  await sleep(100);
  const S1 = await openWaiting('做单自循环', '定时回头看，这之前不用叫醒', true);
  const S2 = await openWaiting('等别人答复', '等小林答复', false);
  check(!!(await waitFor(isWake(S2), '没挂定时的被叫醒')), '没挂定时：照旧叫醒');
  // S2 已经叫满（WAIT_WAKE_MAX=1）又说在等，这时才挂上定时（#517 就是这样）：到点后兜底要能重新叫
  endWaiting(S2, '等小林答复');
  csend({ t: 'sup_send', text: '那件到点再看' });
  const sec2 = await waitFor(secUser, '补挂定时的 Awen 轮');
  const w2 = await call(sec2.roundId, 'set_wake', { at: at.s, taskId: taskOf[S2], kind: 'watch', note: '核对结单' });
  check(w2.ok, '叫满之后才挂定时', w2.error);
  done(sec2.roundId);
  const left = at.ts - Date.now();
  check(left > 6000 && (await none(isWake(S1), Math.min(left - 2000, 12_000))), '挂着没到点的定时：过了 WAIT_WAKE_MS 也不叫', `离到点 ${left}ms`);
  const r = await waitFor((m) => m.t === 'sup_run' && m.role === 'secretary' && /核对结单/.test(JSON.stringify(m)), '到点叫醒 Awen', 90_000);
  check(Date.now() >= at.ts, '到点照常叫醒 Awen');
  check(await none(isWake(S1), 2500), 'Awen 正在看：不同时叫执行 AI');
  done(r.roundId);
  check(!!(await waitFor(isWake(S1), '兜底叫醒')), 'Awen 看完没人接：兜底叫醒执行 AI');
  check(!!(await waitFor(isWake(S2), '叫满过的也兜底叫醒')), '挂定时前叫满过的：到点后照样兜底叫');
} catch (err) {
  bad++;
  console.log('✘ 出错', err.message);
}
console.log(`\n${ok} 通过，${bad} 失败`);
relay.kill();
process.exit(bad ? 1 : 0);
