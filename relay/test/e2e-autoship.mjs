// 端到端：负责 AI request_confirm 不再等用户同意，系统直接执行；ship 成功后（Awen 项目）自动安排部署；失败写回事项聊天，负责 AI 再跑一轮。
// 用法（在仓库根目录）：node relay/test/e2e-autoship.mjs relay
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
const RELAY = process.argv[2];
const port = await new Promise((r) => { const s = net.createServer(); s.listen(0, () => { const p = s.address().port; s.close(() => r(p)); }); });
const data = fs.mkdtempSync(path.join(os.tmpdir(), 'e2e-data-'));
const env = { ...process.env, PORT: String(port), DATA_DIR: data, RELAY_SECRET: 'x'.repeat(40), RELAY_PASSWORD: 'pw123456', RELAY_AGENT_TOKEN: 'agtok-123456', SECRETARY_RELAY_DELAY_MS: '50', LEAD_BATCH_MS: '50', LEAD_BATCH_MAX_MS: '100' };
const relay = spawn('npx', ['tsx', 'src/server.ts'], { cwd: RELAY, env, stdio: ['ignore', 'pipe', 'pipe'] });
let log = '';
relay.stdout.on('data', (d) => (log += d));
relay.stderr.on('data', (d) => (log += d));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let ok = 0, bad = 0;
const check = (cond, name, extra) => { if (cond) { ok++; console.log('✔', name); } else { bad++; console.log('✘', name, extra ?? ''); } };
for (let i = 0; i < 100; i++) { try { await fetch(`http://127.0.0.1:${port}/api/version`); break; } catch { await sleep(200); } }

// 假 agent：git 操作按 gitMode 回复（ok / fail），可以延迟
let gitMode = 'ok';
let gitDelay = 0;
let gitError = '把远端 origin/main 合进 errand/x 有冲突（relay/src/server.ts），已取消合并';
const agentMsgs = [];
const agent = new WebSocket(`ws://127.0.0.1:${port}/ws?role=agent&token=agtok-123456`);
const replies = new Map();
agent.onmessage = async (e) => {
  const m = JSON.parse(e.data);
  if (m.t === 'sup_reply') return replies.get(m.reqId)?.(m);
  agentMsgs.push(m);
  if (!m.reqId || m.t === 'sup_run') return;
  if (m.t === 'git') {
    if (gitDelay) await sleep(gitDelay);
    if (gitMode === 'fail') return agent.send(JSON.stringify({ t: 'reply', reqId: m.reqId, ok: false, error: gitError }));
    return agent.send(JSON.stringify({ t: 'reply', reqId: m.reqId, ok: true, data: { text: '已合并到 main 并推送（abc1234）', commit: 'abc1234' } }));
  }
  agent.send(JSON.stringify({ t: 'reply', reqId: m.reqId, ok: true, data: {} }));
};
await new Promise((r) => (agent.onopen = r));
agent.send(JSON.stringify({ t: 'hello', machine: { id: 'mac', name: '家里Mac' }, projects: [{ id: 'p1', name: 'errand', path: '/tmp/errand', isGit: true, errand: true }], running: [], features: ['lead', 'secretary', 'supervisor', 'files', 'report_status', 'worktree', 'help', 'ship'] }));
let rq = 0;
const call = (roundId, tool, args) => new Promise((r) => { const reqId = `c${++rq}`; replies.set(reqId, r); agent.send(JSON.stringify({ t: 'sup_call', reqId, roundId, tool, args })); });
const done = (roundId) => agent.send(JSON.stringify({ t: 'sup_done', roundId, ok: true, text: '' }));
const waitFor = async (pred, what, ms = 5000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { const m = agentMsgs.find(pred); if (m) { agentMsgs.splice(agentMsgs.indexOf(m), 1); return m; } await sleep(30); } throw new Error('等不到 ' + what + '\n' + log.slice(-2000)); };

const login = await (await fetch(`http://127.0.0.1:${port}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: 'admin', password: 'pw123456' }) })).json();
const client = new WebSocket(`ws://127.0.0.1:${port}/ws?role=client&token=${login.token}`);
const cmsgs = [];
client.onmessage = (e) => cmsgs.push(JSON.parse(e.data));
await new Promise((r) => (client.onopen = r));
await sleep(200);
const csend = (m) => client.send(JSON.stringify(m));
const creply = async (m) => { const reqId = `r${++rq}`; csend({ ...m, reqId }); for (let i = 0; i < 100; i++) { const x = cmsgs.find((y) => y.reqId === reqId); if (x) return x; await sleep(30); } throw new Error('网页请求没回复 ' + m.t); };
const leadEv = () => cmsgs.filter((m) => m.t === 'events').flatMap((m) => m.events);
const leadRun = (task, trigger) => (m) => m.t === 'sup_run' && m.role === 'lead' && m.taskId === task && (!trigger || m.trigger === trigger);

try {
  const ca = await creply({ t: 'task_create', title: '上线新功能', lead: true, text: '做完上线' });
  const A = ca.data?.task?.id ?? ca.task?.id;
  let run = await waitFor(leadRun(A, 'user'), '负责 AI 第一轮');
  const cw = await call(run.roundId, 'create_worker', { project: 'errand', text: '实现新功能' });
  check(cw.ok, 'create_worker', cw.error);
  const W = cw.data.sessionId;
  await waitFor((m) => m.t === 'run' && m.sessionId === W, '工人开始');
  done(run.roundId);
  agent.send(JSON.stringify({ t: 'event', sessionId: W, event: { kind: 'status', state: 'running' } }));
  agent.send(JSON.stringify({ t: 'event', sessionId: W, event: { kind: 'status', state: 'idle' } }));
  run = await waitFor(leadRun(A, 'worker'), '工人结果轮');

  // ---------- 1. ship：直接执行，成功后自动安排部署 ----------
  gitDelay = 400;
  const r1 = await call(run.roundId, 'request_confirm', { action: 'ship', sessionId: W, text: '合并新功能', brief: '新功能' });
  check(r1.ok && /自动执行/.test(r1.data?.note ?? ''), 'request_confirm ship 直接执行', r1.error);
  // 上一个还在执行：再来一个被退回
  const r1b = await call(run.roundId, 'request_confirm', { action: 'push', sessionId: W, text: '再推一次' });
  check(!r1b.ok && /还在执行/.test(r1b.error), '同一事项一次只执行一个', r1b.error);
  const g = await waitFor((m) => m.t === 'git' && m.op === 'ship', '电脑收到 ship（不等用户）');
  check(!!g && /上线新功能：合并新功能/.test(g.message ?? ''), 'ship 带提交说明', g.message);
  const dep = await waitFor((m) => m.t === 'run' && m.sessionId === W, '工人收到自动部署消息');
  check(dep.source === 'user-confirmed' && /deploy\/deploy\.sh/.test(dep.text) && /自动安排部署/.test(dep.text) && /needs_decision/.test(dep.text), '自动部署消息：系统授权、只能用 deploy.sh、出问题停下', dep.text);
  check(!leadEv().some((e) => e.kind === 'lead_msg' && (e.confirm || e.awaitUser)), '全程没有请用户确认');
  done(run.roundId);
  run = await waitFor(leadRun(A, 'worker'), '执行完负责 AI 再跑一轮');
  check(/一键提交、合并、推送完成/.test(run.prompt) && /已自动安排工人/.test(run.prompt) && /check_commit/.test(run.prompt), '负责 AI 看到执行结果和自动部署', run.prompt.slice(-1500));
  check(!/等用户确认的操作/.test(run.prompt), '没有挂着的确认');

  // ---------- 2. 合并冲突：不问用户，系统自动让工人在自己分支上解冲突；负责 AI 再跑一轮看到在等工人；不部署 ----------
  gitDelay = 0;
  gitMode = 'fail';
  agent.send(JSON.stringify({ t: 'event', sessionId: W, event: { kind: 'status', state: 'idle' } }));
  await sleep(100);
  const r2 = await call(run.roundId, 'request_confirm', { action: 'ship', sessionId: W, text: '再合并一次' });
  check(r2.ok && /自动让这个工人解决/.test(r2.data?.note ?? ''), 'request_confirm ship（会冲突）', r2.error);
  await waitFor((m) => m.t === 'git' && m.op === 'ship', '电脑收到第二次 ship');
  const fix = await waitFor((m) => m.t === 'run' && m.sessionId === W, '工人收到解冲突指令');
  check(
    fix.source === 'user-confirmed' && /origin\/main/.test(fix.text) && /保留双方/.test(fix.text) && /测试/.test(fix.text) && /不要 force push/.test(fix.text) && /不要合并到 main/.test(fix.text) && !/deploy\.sh/.test(fix.text),
    '解冲突指令：系统通道、合进 origin/main、保留双方、重测、不强推不合主分支不部署',
    fix.text,
  );
  done(run.roundId);
  run = await waitFor(leadRun(A, 'worker'), '冲突后负责 AI 再跑一轮');
  check(/合并冲突/.test(run.prompt) && /系统已自动让工人/.test(run.prompt) && /再 request_confirm ship/.test(run.prompt), '负责 AI 知道在等工人解冲突', run.prompt.slice(-1500));
  check(!leadEv().some((e) => e.kind === 'lead_msg' && e.awaitUser), '冲突没有找用户');
  done(run.roundId);
  // 工人解完冲突回来，负责 AI 再 ship：这次系统照样直接做（不要求 via worker）
  agent.send(JSON.stringify({ t: 'event', sessionId: W, event: { kind: 'status', state: 'idle' } }));
  run = await waitFor(leadRun(A, 'worker'), '工人解完冲突的结果轮');

  // ---------- 2b. 其他失败（推送被拒）：照旧写“没有成功”，负责 AI 自己判断要不要找用户；不给工人发消息 ----------
  gitError = '推送 main 到 origin 失败：rejected (non-fast-forward)';
  const r2b = await call(run.roundId, 'request_confirm', { action: 'ship', sessionId: W, text: '再合并一次' });
  check(r2b.ok, 'request_confirm ship（推送失败）', r2b.error);
  await waitFor((m) => m.t === 'git' && m.op === 'ship', '电脑收到第三次 ship');
  done(run.roundId);
  run = await waitFor(leadRun(A, 'worker'), '失败后负责 AI 再跑一轮');
  check(/没有成功/.test(run.prompt) && /non-fast-forward/.test(run.prompt), '负责 AI 看到失败原因', run.prompt.slice(-1500));
  await sleep(200);
  check(!agentMsgs.some((m) => m.t === 'run' && m.sessionId === W), '非冲突失败不给工人发消息、不安排部署');
  done(run.roundId);

  // ---------- 3. 被用户停止的工人：不替用户恢复 ----------
  gitMode = 'ok';
  agent.send(JSON.stringify({ t: 'event', sessionId: W, event: { kind: 'status', state: 'stopped' } })); // 用户点了停止（电脑端报的状态）
  await sleep(200);
  csend({ t: 'lead_send', taskId: A, text: '部署一下' });
  run = await waitFor(leadRun(A, 'user'), '用户轮');
  const r3 = await call(run.roundId, 'request_confirm', { action: 'deploy', sessionId: W, text: '部署' });
  check(r3.ok, 'request_confirm deploy', r3.error);
  done(run.roundId);
  run = await waitFor(leadRun(A, 'worker'), 'deploy 后负责 AI 再跑一轮');
  check(/被你停止了，部署没有发出/.test(run.prompt), '停止的工人不发部署，告诉负责 AI', run.prompt.slice(-800));
  check(!agentMsgs.some((m) => m.t === 'run' && m.sessionId === W), '没有给停止的工人发消息');
  done(run.roundId);
} catch (err) {
  bad++;
  console.log('✘', err.message);
}
console.log(`\n${ok} 通过，${bad} 失败`);
relay.kill();
await new Promise((r) => (relay.exitCode != null ? r() : relay.once('exit', r)));
fs.rmSync(data, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
process.exit(bad ? 1 : 0);
