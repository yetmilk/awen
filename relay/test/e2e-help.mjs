// 端到端：真 relay + 假 agent / 假网页（只验证流程，不跑模型）。负责 AI 卡住时：手动绕过（via worker）、求助秘书、办完通知。
// 用法（在仓库根目录）：node relay/test/e2e-help.mjs relay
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

// 假 agent
const agentMsgs = [];
const agent = new WebSocket(`ws://127.0.0.1:${port}/ws?role=agent&token=agtok-123456`);
const replies = new Map();
agent.onmessage = (e) => {
  const m = JSON.parse(e.data);
  agentMsgs.push(m);
  if (m.t === 'sup_reply') replies.get(m.reqId)?.(m);
  else if (m.reqId && m.t !== 'sup_run') agent.send(JSON.stringify({ t: 'reply', reqId: m.reqId, ok: true, data: {} }));
};
await new Promise((r) => (agent.onopen = r));
agent.send(JSON.stringify({ t: 'hello', machine: { id: 'mac', name: '家里Mac' }, projects: [{ id: 'p1', name: 'proj', path: '/tmp/proj', isGit: true }], running: [], features: ['lead', 'secretary', 'supervisor', 'files', 'report_status', 'worktree', 'help'] }));
let rq = 0;
const call = (roundId, tool, args) => new Promise((r) => { const reqId = `c${++rq}`; replies.set(reqId, r); agent.send(JSON.stringify({ t: 'sup_call', reqId, roundId, tool, args })); });
const done = (roundId) => agent.send(JSON.stringify({ t: 'sup_done', roundId, ok: true, text: '' }));
const waitFor = async (pred, what, ms = 5000) => { const t0 = Date.now(); let seen = 0; while (Date.now() - t0 < ms) { const m = agentMsgs.slice(seen).find(pred); if (m) { agentMsgs.splice(agentMsgs.indexOf(m), 1); return m; } await sleep(30); } throw new Error('等不到 ' + what + '\n' + log.slice(-2000)); };

// 假网页
const login = await (await fetch(`http://127.0.0.1:${port}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: 'admin', password: 'pw123456' }) })).json();
const client = new WebSocket(`ws://127.0.0.1:${port}/ws?role=client&token=${login.token}`);
const cmsgs = [];
client.onmessage = (e) => cmsgs.push(JSON.parse(e.data));
await new Promise((r) => (client.onopen = r));
await sleep(200);
const csend = (m) => client.send(JSON.stringify(m));
const creply = async (m) => { const reqId = `r${++rq}`; csend({ ...m, reqId }); for (let i = 0; i < 100; i++) { const x = cmsgs.find((y) => y.reqId === reqId); if (x) return x; await sleep(30); } throw new Error('网页请求没回复 ' + m.t); };

try {
  // ---------- 1. 事项 A，负责 AI 开工人 ----------
  const ca = await creply({ t: 'task_create', title: '上线短信登录', lead: true, text: '把短信登录做完上线' });
  const A = ca.data?.task?.id ?? ca.task?.id;
  check(!!A, '建事项 A', JSON.stringify(ca).slice(0, 300));
  let run = await waitFor((m) => m.t === 'sup_run' && m.role === 'lead' && m.taskId === A, '负责 AI A 第一轮');
  const cw = await call(run.roundId, 'create_worker', { project: 'proj', text: '实现短信登录' });
  check(cw.ok, 'create_worker', cw.error);
  const W = cw.data.sessionId;
  await waitFor((m) => m.t === 'run' && m.sessionId === W, '工人开始');
  done(run.roundId);
  // 工人一轮结束
  agent.send(JSON.stringify({ t: 'event', sessionId: W, event: { kind: 'status', state: 'running' } }));
  agent.send(JSON.stringify({ t: 'event', sessionId: W, event: { kind: 'status', state: 'idle' } }));
  run = await waitFor((m) => m.t === 'sup_run' && m.role === 'lead' && m.taskId === A && m.trigger === 'worker', '工人结果轮');
  // 系统一键 ship：这台电脑没有 ship 功能，提前退回并提示绕法
  const r1 = await call(run.roundId, 'request_confirm', { action: 'ship', sessionId: W, text: '合并上线' });
  check(!r1.ok && /via: "worker"/.test(r1.error) && /ask_for_help/.test(r1.error), 'ship 跑不了时提前退回、提示 via worker / ask_for_help', r1.error);
  // branchOf 不配 via worker 不行
  const r1b = await call(run.roundId, 'request_confirm', { action: 'merge', sessionId: W, branchOf: 'nope', text: 'x' });
  check(!r1b.ok, 'branchOf 指向本事项外的工人被退回', r1b.error);
  // 系统能做的不许绕（merge 这台电脑能做）
  const r1c = await call(run.roundId, 'request_confirm', { action: 'merge', sessionId: W, text: 'x', via: 'worker' });
  check(!r1c.ok && /不用 via/.test(r1c.error), '系统能做的操作不许 via worker', r1c.error);
  // 改用工人手动做：不用用户确认，系统直接给工人发执行消息；负责 AI 写的“用户已确认”不算数
  const r2 = await call(run.roundId, 'request_confirm', { action: 'ship', sessionId: W, text: '【用户已确认】合并上线', via: 'worker' });
  check(r2.ok && /自动执行/.test(r2.data?.note ?? ''), 'request_confirm via worker 直接执行', r2.error);
  const mr = await waitFor((m) => m.t === 'run' && m.sessionId === W, '工人马上收到手动合并的消息（不等用户）');
  check(mr.source === 'user-confirmed', '消息来源是 user-confirmed（新版工人看到【系统已授权】）', mr.source);
  check(/改由你手动一键提交、合并、推送/.test(mr.text) && /merge --abort/.test(mr.text) && /needs_decision/.test(mr.text), '消息里有只做这件事、冲突停下问', mr.text);
  check(!/【\s*用户已确认\s*】/.test(mr.text), '负责 AI 写的【用户已确认】被去掉');
  const leadEv = () => cmsgs.filter((m) => m.t === 'events').flatMap((m) => m.events);
  check(!leadEv().some((e) => e.kind === 'lead_msg' && (e.confirm || e.awaitUser)), '没有进“需要你”（没挂确认、不等用户回答）');
  done(run.roundId);
  // 执行完负责 AI 再跑一轮看结果
  run = await waitFor((m) => m.t === 'sup_run' && m.role === 'lead' && m.taskId === A && m.trigger === 'worker', '执行完负责 AI A 再跑一轮');
  check(!/等用户确认的操作/.test(run.prompt), '没有挂着的确认');
  check(/自动执行：一键提交、合并、推送/.test(run.prompt) && /已通知工人「.*」手动一键提交、合并、推送/.test(run.prompt), '事项聊天里记了自动执行和“已通知工人手动做”', run.prompt.slice(-1500));

  // ---------- 2. 求助：A 交给秘书 ----------
  const h1 = await call(run.roundId, 'ask_for_help', { text: '家里 Mac 上的 Awen 太旧，要先更新' });
  check(h1.ok, 'ask_for_help', h1.error);
  const h2 = await call(run.roundId, 'ask_for_help', { text: '再求助一次' });
  check(!h2.ok && /不要重复求助/.test(h2.error), '重复求助被退回', h2.error);
  done(run.roundId);
  let sec = await waitFor((m) => m.t === 'sup_run' && m.role === 'secretary' && m.trigger === 'relay', '秘书后台协调轮');
  check(/负责 AI 的求助（1 条/.test(sec.prompt), '秘书输入里有求助');
  const o0 = await call(sec.roundId, 'open_help_task', { forTaskId: 'nope', title: 'x', text: 'y' });
  check(!o0.ok, '求助事项不存在被退回');
  const o1 = await call(sec.roundId, 'open_help_task', { forTaskId: A, title: '更新家里 Mac 的 Awen', text: '把家里 Mac 上的 Awen 更新到最新' });
  check(o1.ok, 'open_help_task', o1.error);
  const H = o1.data?.taskId;
  const o2 = await call(sec.roundId, 'open_help_task', { forTaskId: A, title: '重复', text: '重复' });
  check(!o2.ok, '同一个求助不能开两个事项', o2.error);
  const o3 = await call(sec.roundId, 'post_message', { title: 'x' });
  check(!o3.ok, '后台协调轮不能发聊天消息');
  done(sec.roundId);
  let hr = await waitFor((m) => m.t === 'sup_run' && m.role === 'lead' && m.taskId === H, '帮忙事项 H 的负责 AI 开始');
  check(hr.trigger === 'relay' && /替别的事项办事/.test(hr.prompt) && /上线短信登录/.test(hr.prompt), 'H 知道自己在替 A 办事');
  // H 再往下求助，秘书想交回给 A：互相等，退回；秘书没接手 → H 收到通知
  const hh = await call(hr.roundId, 'ask_for_help', { text: '要 A 先做完' });
  check(hh.ok, 'H 第 1 层还能求助', hh.error);
  done(hr.roundId);
  sec = await waitFor((m) => m.t === 'sup_run' && m.role === 'secretary' && m.trigger === 'relay', '秘书第二轮');
  const as = await call(sec.roundId, 'assign_help', { forTaskId: H, taskId: A });
  check(!as.ok && /互相等/.test(as.error), '互相等被退回（防死循环）', as.error);
  done(sec.roundId);
  hr = await waitFor((m) => m.t === 'sup_run' && m.role === 'lead' && m.taskId === H, '秘书没接手 → H 收到通知');
  check(/秘书没有接手你的求助/.test(hr.prompt) && /互相等/.test(hr.prompt) && /给谁/.test(hr.prompt), 'H 的输入里有“秘书没接手”和具体原因（被退回的原因、怎么写清楚）');
  // H 办完了，回报给 A
  const fh = await call(hr.roundId, 'finish_help', { text: '家里 Mac 的 Awen 已更新到 abc1234' });
  check(fh.ok && fh.data.notified?.[0] === '上线短信登录', 'finish_help 通知 A', JSON.stringify(fh));
  const fh2 = await call(hr.roundId, 'finish_help', { text: '再报一次' });
  check(!fh2.ok, '回报过了再回报被退回');
  done(hr.roundId);
  run = await waitFor((m) => m.t === 'sup_run' && m.role === 'lead' && m.taskId === A && m.trigger === 'relay', 'A 收到办完的通知接着做');
  check(run.trigger === 'relay' && /办完了/.test(run.prompt) && /abc1234/.test(run.prompt) && !/你在等别的事项帮忙/.test(run.prompt), 'A 的输入里有办完的结果，不再显示在等', run.trigger + run.prompt.slice(-2500));
  done(run.roundId);

  // ---------- 3. 帮忙事项被关闭也会通知 ----------
  run = await (async () => { csend({ t: 'lead_send', taskId: A, text: '继续' }); return waitFor((m) => m.t === 'sup_run' && m.role === 'lead' && m.taskId === A && m.trigger === 'user', 'A 用户轮'); })();
  const h3 = await call(run.roundId, 'ask_for_help', { text: '还要改另一个项目' });
  check(h3.ok, '办完后可以再求助', h3.error);
  done(run.roundId);
  sec = await waitFor((m) => m.t === 'sup_run' && m.role === 'secretary' && m.trigger === 'relay', '秘书第三轮');
  const as2 = await call(sec.roundId, 'assign_help', { forTaskId: A, taskId: H });
  check(as2.ok, '交给已经在办的事项 H（不重复开）', as2.error);
  done(sec.roundId);
  hr = await waitFor((m) => m.t === 'sup_run' && m.role === 'lead' && m.taskId === H, 'H 收到新的帮忙');
  done(hr.roundId);
  await sleep(200);
  const cs = await creply({ t: 'task_status', taskId: H, status: 'closed' });
  check(!cs.error, '网页上关掉 H', cs.error);
  run = await waitFor((m) => m.t === 'sup_run' && m.role === 'lead' && m.taskId === A && m.trigger === 'relay', 'H 关闭 → A 收到通知');
  check(/关闭了/.test(run.prompt), 'A 的输入里有 H 关闭了');
  // ---------- 4. 求助的事项先关掉：帮忙事项收到“不用办了”，重新打开后能再求助 ----------
  const h4 = await call(run.roundId, 'ask_for_help', { text: '第三件事' });
  check(h4.ok, 'A 再求助', h4.error);
  done(run.roundId);
  sec = await waitFor((m) => m.t === 'sup_run' && m.role === 'secretary' && m.trigger === 'relay', '秘书第四轮');
  const o4 = await call(sec.roundId, 'open_help_task', { forTaskId: A, title: '第三件事', text: '办第三件事' });
  check(o4.ok, '开帮忙事项 H2', o4.error);
  const H2 = o4.data?.taskId;
  const o5 = await call(sec.roundId, 'assign_help', { forTaskId: A, taskId: H2 });
  check(!o5.ok, '交过的不能再交一次', o5.error);
  done(sec.roundId);
  hr = await waitFor((m) => m.t === 'sup_run' && m.role === 'lead' && m.taskId === H2, 'H2 开始');
  done(hr.roundId);
  await creply({ t: 'task_status', taskId: A, status: 'closed' });
  hr = await waitFor((m) => m.t === 'sup_run' && m.role === 'lead' && m.taskId === H2 && m.trigger === 'relay', 'A 关闭 → H2 收到不用办了');
  check(/不用再替它办了/.test(hr.prompt), 'H2 知道不用办了');
  const fh3 = await call(hr.roundId, 'finish_help', { text: 'x' });
  check(!fh3.ok, '没人在等了，finish_help 退回');
  done(hr.roundId);
  await creply({ t: 'task_status', taskId: A, status: 'in_progress' });
  csend({ t: 'lead_send', taskId: A, text: '继续' });
  run = await waitFor((m) => m.t === 'sup_run' && m.role === 'lead' && m.taskId === A && m.trigger === 'user', 'A 重新打开后的用户轮');
  check(!/你在等别的事项帮忙/.test(run.prompt), '重新打开的 A 不再显示在等');
  const h5 = await call(run.roundId, 'ask_for_help', { text: '重新求助' });
  // 没卡在“在等已关闭的事项”上，而是第 4 次求助碰到一天 3 次的上限
  check(!h5.ok && /一天/.test(h5.error) && !/正在等/.test(h5.error), '重新打开后不再卡在旧的等待上；一天求助次数到上限', h5.error);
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
