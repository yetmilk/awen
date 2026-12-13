// 端到端：用户选了“先问我”（秘书设置 shipAsk，新账号第一次使用时选）：request_confirm 挂成确认，同意才执行、ship 后不自动部署、说不用了就取消；改回直接上又直接执行。
// 用法（在仓库根目录）：node relay/test/e2e-shipask.mjs relay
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
const evs = () => leadEv();

try {
  // 用户在设置里选了“先问我”（和首次配置页存的是同一个设置）
  csend({ t: 'set_supervisor', shipAsk: true });
  await sleep(200);
  check(JSON.parse(fs.readFileSync(path.join(data, 'sessions.json'), 'utf8')).some((m) => m.supervisor?.shipAsk === true), '设置存下了 shipAsk');
  const ca = await creply({ t: 'task_create', title: '上线新功能', lead: true, text: '做完上线' });
  const A = ca.data?.task?.id ?? ca.task?.id;
  let run = await waitFor(leadRun(A, 'user'), '负责 AI 第一轮');
  check(/合并、推送、部署要先问用户/.test(run.prompt), '负责 AI 的输入写着用户选了先问我', run.prompt.slice(0, 500));
  const cw = await call(run.roundId, 'create_worker', { project: 'errand', text: '实现新功能' });
  const W = cw.data.sessionId;
  await waitFor((m) => m.t === 'run' && m.sessionId === W, '工人开始');
  done(run.roundId);
  agent.send(JSON.stringify({ t: 'event', sessionId: W, event: { kind: 'status', state: 'running' } }));
  agent.send(JSON.stringify({ t: 'event', sessionId: W, event: { kind: 'status', state: 'idle' } }));
  run = await waitFor(leadRun(A, 'worker'), '工人结果轮');

  // 1. request_confirm：不执行，挂成确认卡片
  const r1 = await call(run.roundId, 'request_confirm', { action: 'ship', sessionId: W, text: '合并新功能', brief: '新功能' });
  check(r1.ok && /先问我/.test(r1.data?.note ?? ''), 'request_confirm 挂成确认', r1.error ?? r1.data?.note);
  await sleep(600);
  check(!agentMsgs.some((m) => m.t === 'git'), '用户没同意前不执行 git');
  const card = evs().find((e) => e.kind === 'lead_msg' && e.confirm && e.awaitUser);
  check(!!card && /回“同意”就执行/.test(card.text), '事项聊天里有确认卡片', JSON.stringify(card ?? null));
  done(run.roundId);

  // 2. 用户点“同意”（卡片按钮就是发这句话）：系统执行 ship；Awen 项目也不自动部署
  csend({ t: 'lead_send', taskId: A, text: '同意' });
  const g = await waitFor((m) => m.t === 'git' && m.op === 'ship', '同意后电脑收到 ship');
  check(!!g, '同意后执行 ship');
  run = await waitFor(leadRun(A), '执行完负责 AI 再跑一轮');
  await sleep(300);
  check(!agentMsgs.some((m) => m.t === 'run' && m.sessionId === W), '先问我：ship 后不自动部署');
  check(evs().some((e) => e.kind === 'lead_msg' && /不自动部署/.test(e.text)), '事项聊天里说了不自动部署');

  // 3. 同一轮里再请确认部署，用户说“不用了”：取消，不执行
  const r3 = await call(run.roundId, 'request_confirm', { action: 'deploy', sessionId: W, text: '部署新功能' });
  check(r3.ok && /先问我/.test(r3.data?.note ?? ''), 'deploy 也挂成确认', r3.error);
  done(run.roundId);
  csend({ t: 'lead_send', taskId: A, text: '不用了，先别做' });
  await sleep(800);
  check(!agentMsgs.some((m) => m.t === 'run' && m.sessionId === W), '用户说不用了：不部署');
  check(evs().some((e) => e.kind === 'lead_msg' && /已取消，没有执行/.test(e.text)), '事项聊天里写了已取消', JSON.stringify(evs().slice(-4).map((e) => [e.kind, e.text?.slice(0, 60)])));

  // 4. 改回“做完直接上”：request_confirm 直接执行（老账号的做法）
  run = await waitFor(leadRun(A), '取消后负责 AI 一轮');
  done(run.roundId);
  csend({ t: 'set_supervisor', shipAsk: false });
  await sleep(200);
  csend({ t: 'lead_send', taskId: A, text: '推送一下吧，以后做完直接上' });
  run = await waitFor(leadRun(A, 'user'), '改回直接上后用户发话的一轮');
  check(!/合并、推送、部署要先问用户/.test(run.prompt), '改回直接上：输入里没有先问我');
  const r4 = await call(run.roundId, 'request_confirm', { action: 'push', sessionId: W, text: '推送' });
  check(r4.ok && /自动执行/.test(r4.data?.note ?? ''), '改回直接上：直接执行', r4.error ?? r4.data?.note);
  await waitFor((m) => m.t === 'git' && m.op === 'push', '电脑收到 push（不等用户）');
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
