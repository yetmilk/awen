// 端到端：真 relay + 假 agent / 假网页（只验证流程，不跑模型）。持续改进：摩擦记录。
// - 还没有规则时执行会话的 run 不带 rules；record_lesson 已停用（用户的规矩是一份短文，见 ruledoc.ts）
// - 摩擦：你打断工人、秘书聊天里重复交代 / 说没转到；friction_query 按事项查、汇总
// 用法（在仓库根目录）：node relay/test/e2e-improve.mjs relay
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
const RELAY = process.argv[2];
const port = await new Promise((r) => { const s = net.createServer(); s.listen(0, () => { const p = s.address().port; s.close(() => r(p)); }); });
const data = fs.mkdtempSync(path.join(os.tmpdir(), 'e2e-data-'));
const env = { ...process.env, PORT: String(port), DATA_DIR: data, RELAY_SECRET: 'x'.repeat(40), RELAY_PASSWORD: 'pw123456', RELAY_AGENT_TOKEN: 'agtok-123456', SECRETARY_RELAY_DELAY_MS: '50', LEAD_BATCH_MS: '50', LEAD_BATCH_MAX_MS: '100', SUPERVISOR_AWAY_MS: '0', PUSH_WS_QUERY_TOKEN: '1', DONE_BATCH_MS: '300', DONE_CHECK_MS: '1500', FRICTION_SCAN_MS: '200', FRICTION_TASK_STALL_MS: '1500', FRICTION_WORKER_STALL_MS: '700' };
const relay = spawn('npx', ['tsx', 'src/server.ts'], { cwd: RELAY, env, stdio: ['ignore', 'pipe', 'pipe'] });
let log = '';
relay.stdout.on('data', (d) => (log += d));
relay.stderr.on('data', (d) => (log += d));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let ok = 0, bad = 0;
const check = (cond, name, extra) => { if (cond) { ok++; console.log('✔', name); } else { bad++; console.log('✘', name, extra ?? ''); } };
for (let i = 0; i < 100; i++) { try { await fetch(`http://127.0.0.1:${port}/api/version`); break; } catch { await sleep(200); } }

// 假 agent：git info 都干净；gitFail 里的操作回失败（模拟合并冲突）
const agentMsgs = [];
const gitFail = new Set();
const agent = new WebSocket(`ws://127.0.0.1:${port}/ws?role=agent&token=agtok-123456`);
const replies = new Map();
agent.onmessage = (e) => {
  const m = JSON.parse(e.data);
  agentMsgs.push(m);
  if (m.t === 'sup_reply') return replies.get(m.reqId)?.(m);
  if (m.t === 'git' && m.op === 'info') return agent.send(JSON.stringify({ t: 'reply', reqId: m.reqId, ok: true, data: { mode: 'worktree', dirty: 0, ahead: 0, gh: false } }));
  if (m.t === 'git' && gitFail.has(m.op)) return agent.send(JSON.stringify({ t: 'reply', reqId: m.reqId, ok: false, error: '合并冲突：src/a.ts' }));
  if (m.reqId && m.t !== 'sup_run') agent.send(JSON.stringify({ t: 'reply', reqId: m.reqId, ok: true, data: { text: '完成' } }));
};
await new Promise((r) => (agent.onopen = r));
agent.send(JSON.stringify({ t: 'hello', machine: { id: 'mac', name: '家里Mac' }, projects: [{ id: 'p1', name: 'proj', path: '/tmp/proj', isGit: true }], running: [], features: ['secretary', 'supervisor', 'sup_memory', 'files', 'report_status', 'worktree', 'lessons'] }));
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
const frictionOf = async (q) => (await creply({ t: 'friction_query', ...q })).data;

/** 网页建事项（新流程：直接开执行会话）；返回 [事项 id, 执行会话 id, 执行会话的第一条 run] */
const setup = async (title) => {
  const c = await creply({ t: 'task_create', title, text: title, projectId: 'mac/p1', machineId: 'mac' });
  const id = c.data?.task?.id ?? c.task?.id;
  const firstRun = await waitFor((m) => m.t === 'run', `${title} 的执行会话开始`);
  return [id, firstRun.sessionId, firstRun];
};
/** 秘书一轮：你说一句，秘书调工具 */
const secRound = async (text, fn) => {
  csend({ t: 'sup_send', text });
  const sr = await waitFor((m) => m.t === 'sup_run' && m.role === 'secretary' && m.trigger === 'user', `秘书轮（${text}）`);
  const out = fn ? await fn(sr) : undefined;
  done(sr.roundId);
  await sleep(100);
  return [sr, out];
};

try {
  csend({ t: 'sup_presence', present: true });
  await sleep(100);

  // ---------- 1. 还没有规则：执行会话的 run 不带 rules ----------
  const [A, WA, firstA] = await setup('短信登录');
  check(!firstA.rules, '还没有规则时执行会话的 run 不带 rules', firstA.rules);
  ev(WA, { kind: 'status', state: 'running' });
  ev(WA, { kind: 'status', state: 'idle' });

  // ---------- 2. record_lesson 已停用 ----------
  let r;
  await secRound('记一下：合并前先同步 main', async (sr) => {
    r = await call(sr.roundId, 'record_lesson', { problem: '合并时和 main 冲突', rule: '合并前先把 origin/main 合进工人分支并跑测试', project: 'proj' });
    check(!r.ok, 'record_lesson 已停用', JSON.stringify(r));
  });
  check(!(await creply({ t: 'lessons_get' })).data.scopes.length, '没有记下规则');

  // ---------- 5. 秘书聊天：重复交代、说没转到 ----------
  csend({ t: 'sup_send', text: '把首页的按钮改成蓝色，告诉登录事项' });
  let sr = await waitFor((m) => m.t === 'sup_run' && m.role === 'secretary' && m.trigger === 'user', '秘书一轮 2');
  done(sr.roundId);
  await sleep(100);
  csend({ t: 'sup_send', text: '把首页按钮改成蓝色，告诉登录事项一下' });
  sr = await waitFor((m) => m.t === 'sup_run' && m.role === 'secretary' && m.trigger === 'user', 'Awen 一轮 3');
  done(sr.roundId);
  await sleep(100);
  csend({ t: 'sup_send', text: '我不是让你告诉登录事项了吗' });
  sr = await waitFor((m) => m.t === 'sup_run' && m.role === 'secretary' && m.trigger === 'user', 'Awen 一轮 4');
  done(sr.roundId);
  await sleep(150);
  let f = await frictionOf({ sources: ['secretary'] });
  check(f.entries.some((e) => e.kind === 'user_repeat'), 'Awen 聊天里重复交代：记 user_repeat', JSON.stringify(f.entries));
  check(f.entries.some((e) => e.kind === 'secretary_miss'), '用户说秘书没转到：记 secretary_miss', JSON.stringify(f.entries));

  // ---------- 6. 你打断正在干活的工人 ----------
  const [C, WC] = await setup('改推送');
  ev(WC, { kind: 'status', state: 'running' });
  await sleep(100);
  csend({ t: 'stop', sessionId: WC });
  await waitFor((m) => m.t === 'stop' && m.sessionId === WC, '发给电脑的停止');
  f = await frictionOf({ taskId: C, kinds: ['user_interrupt'] });
  check(f.entries.length === 1 && f.entries[0].source === 'worker' && f.entries[0].sessionId === WC, '停止正在干活的工人：记 user_interrupt', JSON.stringify(f.entries));
  ev(WC, { kind: 'status', state: 'stopped' });

  // ---------- 7. 汇总（第 2 块复盘用的接口） ----------
  const sum = (await frictionOf({ summary: true })).summary;
  check(sum.total >= 3 && sum.byKind.user_interrupt === 1 && sum.bySource.secretary >= 2 && sum.byTask.some((x) => x.taskId === C) && sum.byProject.some((x) => x.project === 'proj'), '汇总：按种类 / 来源 / 事项 / 项目', JSON.stringify(sum));
  const page = await frictionOf({ limit: 2 });
  check(page.entries.length === 2 && !('key' in page.entries[0]), 'limit 生效，不返回内部的 key');
  void A;
} catch (err) {
  bad++;
  console.log('✘', err.message);
}
console.log(`\n${ok} 通过，${bad} 失败`);
relay.kill();
await sleep(300);
try {
  fs.rmSync(data, { recursive: true, force: true });
} catch {}
process.exit(bad ? 1 : 0);
