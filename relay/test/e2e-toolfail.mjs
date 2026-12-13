// 端到端：真 relay + 假 agent / 假网页（不跑模型）。负责 AI 一轮里调不动工具（relay/src/toolfail.ts）：
// 1. 电脑端报 toolFail（No such tool available）：这一轮算失败，事项里记一条“已自动重开”，系统马上重开一轮（带着你那条消息）
// 2. 一小时内第 3 次：不再重开，事项聊天里提醒你（写清原文、你能做什么），并推送
// 3. 老版电脑端不报 toolFail：relay 一次工具调用都没收到、负责 AI 说“工具调不起来”，也认出来重开；模型那段话不显示
// 4. infra 故障但这一轮调成功过：不算，照常
// 5. 正常跑完一轮后计数清零
// 用法（在仓库根目录）：node relay/test/e2e-toolfail.mjs relay
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
const RELAY = process.argv[2] ?? 'relay';
const port = await new Promise((r) => { const s = net.createServer(); s.listen(0, () => { const p = s.address().port; s.close(() => r(p)); }); });
const data = fs.mkdtempSync(path.join(os.tmpdir(), 'e2e-data-'));
const env = {
  ...process.env, PORT: String(port), DATA_DIR: data, RELAY_SECRET: 'x'.repeat(40), RELAY_PASSWORD: 'pw123456', RELAY_AGENT_TOKEN: 'agtok-123456',
  SECRETARY_RELAY_DELAY_MS: '50', LEAD_BATCH_MS: '50', LEAD_BATCH_MAX_MS: '100', LEAD_RESUME_MAX: '10',
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let ok = 0, bad = 0;
const check = (cond, name, extra) => { if (cond) { ok++; console.log('✔', name); } else { bad++; console.log('✘', name, extra ?? ''); } };

let relay, log = '';
async function startRelay() {
  relay = spawn('npx', ['tsx', 'src/server.ts'], { cwd: RELAY, env, stdio: ['ignore', 'pipe', 'pipe'], shell: process.platform === 'win32' });
  relay.stdout.on('data', (d) => (log += d));
  relay.stderr.on('data', (d) => (log += d));
  for (let i = 0; i < 150; i++) { try { await fetch(`http://127.0.0.1:${port}/api/version`); return; } catch { await sleep(200); } }
  throw new Error('relay 没起来\n' + log.slice(-2000));
}
async function stopRelay() {
  const p = relay;
  if (!p) return;
  if (process.platform === 'win32' && p.pid) await new Promise((r) => spawn('taskkill', ['/pid', String(p.pid), '/T', '/F'], { stdio: 'ignore' }).on('exit', r));
  else p.kill();
  await sleep(500);
}

let agent, client;
const opened = (ws, what) => new Promise((r, j) => { ws.onopen = r; ws.onerror = () => j(new Error(what + ' 连不上\n' + log.slice(-2000))); setTimeout(() => j(new Error(what + ' 连接超时\n' + log.slice(-2000))), 10000); });
const agentMsgs = [];
const replies = new Map();
const cmsgs = [];
async function connect() {
  agent = new WebSocket(`ws://127.0.0.1:${port}/ws?role=agent&token=agtok-123456`);
  agent.onmessage = (e) => {
    const m = JSON.parse(e.data);
    agentMsgs.push(m);
    if (m.t === 'sup_reply') replies.get(m.reqId)?.(m);
    else if (m.reqId && m.t !== 'sup_run') agent.send(JSON.stringify({ t: 'reply', reqId: m.reqId, ok: true, data: {} }));
  };
  await opened(agent, 'agent');
  agent.send(JSON.stringify({ t: 'hello', machine: { id: 'mac', name: '家里Mac' }, projects: [{ id: 'p1', name: 'proj', path: '/tmp/proj', isGit: true }], running: [], features: ['lead', 'secretary', 'supervisor', 'files', 'report_status', 'worktree', 'help'] }));
  agent.send(JSON.stringify({ t: 'synced' }));
  const login = await (await fetch(`http://127.0.0.1:${port}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: 'admin', password: 'pw123456' }) })).json();
  client = new WebSocket(`ws://127.0.0.1:${port}/ws?role=client&token=${login.token}`);
  client.onmessage = (e) => cmsgs.push(JSON.parse(e.data));
  await opened(client, 'client');
  await sleep(200);
}
let rq = 0;
const call = (roundId, tool, args) => new Promise((r) => { const reqId = `c${++rq}`; replies.set(reqId, r); agent.send(JSON.stringify({ t: 'sup_call', reqId, roundId, tool, args })); });
const done = (roundId, extra = {}) => agent.send(JSON.stringify({ t: 'sup_done', roundId, ok: true, text: '', ...extra }));
const waitFor = async (pred, what, ms = 6000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { const m = agentMsgs.find(pred); if (m) { agentMsgs.splice(agentMsgs.indexOf(m), 1); return m; } await sleep(30); } throw new Error('等不到 ' + what + '\n' + log.slice(-2000)); };
const none = async (pred, ms = 800) => { await sleep(ms); return !agentMsgs.some(pred); };
const creply = async (m) => { const reqId = `r${++rq}`; client.send(JSON.stringify({ ...m, reqId })); for (let i = 0; i < 100; i++) { const x = cmsgs.find((y) => y.reqId === reqId); if (x) return x; await sleep(30); } throw new Error('网页请求没回复 ' + m.t); };
const chatOf = () => cmsgs.filter((m) => m.t === 'events').flatMap((m) => m.events).filter((e) => e.kind === 'lead_msg' || e.kind === 'notice').map((e) => e.text);
const leadRun = (T, what, trigger) => waitFor((m) => m.t === 'sup_run' && m.role === 'lead' && m.taskId === T && (!trigger || m.trigger === trigger), what);
const isRun = (T) => (m) => m.t === 'sup_run' && m.role === 'lead' && m.taskId === T;

const MISSING = { kind: 'missing', tool: 'read_worker', error: '<tool_use_error>Error: No such tool available: mcp__errand__read_worker</tool_use_error>', failed: 2, okCalls: 0 };
const CLAIM = '均衡这批内容已合并推送到 origin/main。\n\n我这一轮的工具调不起来。read_worker 和 mark_done 都提示不可用，所以事项没能收尾，还开着。';

try {
  await startRelay();
  await connect();

  // ---------- 1 / 2. 电脑端报 toolFail：自动重开两次，第三次提醒 ----------
  const c = await creply({ t: 'task_create', title: '归尘均衡收尾', lead: true, text: '归尘均衡收尾' });
  const T = c.data?.task?.id ?? c.task?.id;
  let run = await leadRun(T, '第一轮');
  done(run.roundId, { ok: false, error: 'Awen 工具在这一轮中途不可用了', toolFail: MISSING });
  run = await leadRun(T, '工具故障后自动重开的第 1 轮');
  check(!!run, '电脑端报 toolFail：系统马上自动重开一轮');
  await sleep(200);
  check(chatOf().some((t) => /负责 AI 这一轮调不动工具（read_worker：Error: No such tool available: mcp__errand__read_worker）/.test(t) && /自动重开一轮（一小时内第 1 次）/.test(t)), '事项里记一条：原文 + 已自动重开', JSON.stringify(chatOf().slice(-3)));
  check(!chatOf().some((t) => /负责 AI 这一轮出错了/.test(t)), '不再显示笼统的“这一轮出错了”');
  check(/工具故障（missing，家里Mac，relay 收到 0 次调用）：read_worker/.test(log), 'relay 日志里有电脑名、收到几次调用和原文');
  done(run.roundId, { toolFail: MISSING });
  run = await leadRun(T, '工具故障后自动重开的第 2 轮');
  check(!!run, '第 2 次故障：再自动重开');
  done(run.roundId, { toolFail: MISSING });
  check(await none(isRun(T)), '第 3 次：不再重开（不空转）');
  check(chatOf().some((t) => /负责 AI 一小时内 3 轮都调不动工具/.test(t) && /发一句“继续”/.test(t) && /重启「家里Mac」上的电脑端/.test(t)), '事项聊天里提醒用户：几轮、原文、能做什么', JSON.stringify(chatOf().slice(-2)));
  // 用户回一句“继续”：照常开一轮（不被拦）
  client.send(JSON.stringify({ t: 'lead_send', taskId: T, text: '继续' }));
  const cont = await waitFor(isRun(T), '用户说继续后的一轮');
  check(!!cont, '用户回“继续”后照常开一轮');
  await call(cont.roundId, 'list_workers', {});
  done(cont.roundId, { text: '' });

  // ---------- 3. 老版电脑端：没报 toolFail，但一次工具调用都没收到、回复里说工具调不起来 ----------
  const c2 = await creply({ t: 'task_create', title: '老版电脑端', lead: true, text: '老版电脑端' });
  const T2 = c2.data?.task?.id ?? c2.task?.id;
  run = await leadRun(T2, 'T2 第一轮');
  done(run.roundId, { text: CLAIM });
  run = await leadRun(T2, 'T2 自动重开');
  check(!!run, '老版电脑端：认出“工具调不起来”，自动重开');
  await sleep(200);
  const leadSaid = cmsgs.filter((m) => m.t === 'events').flatMap((m) => m.events).filter((e) => e.kind === 'lead_msg' && !e.system).map((e) => e.text);
  check(!leadSaid.some((t) => t.includes('都提示不可用')), '模型那段“工具不可用”的话不当成负责 AI 的回复显示（只在系统记的一条里引用）');
  check(chatOf().some((t) => /负责 AI 说：我这一轮的工具调不起来/.test(t)), '事项里记的一条带着负责 AI 的原话');
  // 这一轮正常（调了工具）：不再重开
  await call(run.roundId, 'list_workers', {});
  done(run.roundId, { text: '已经查过了。' });
  check(await none(isRun(T2)), '正常的一轮之后不再重开');

  // ---------- 4. infra 故障但调成功过：不算 ----------
  const c3 = await creply({ t: 'task_create', title: '偶尔超时', lead: true, text: '偶尔超时' });
  const T3 = c3.data?.task?.id ?? c3.task?.id;
  run = await leadRun(T3, 'T3 第一轮');
  await call(run.roundId, 'list_workers', {});
  done(run.roundId, { text: '好的', toolFail: { kind: 'infra', tool: 'say', error: '失败：服务器响应超时', failed: 1, okCalls: 1 } });
  check(await none(isRun(T3)), 'infra 故障但这一轮调成功过：不重开');
  check(!chatOf().some((t) => /偶尔超时/.test(t) && /调不动工具/.test(t)), '也不提醒');

  // ---------- 5. 成功一轮后计数清零 ----------
  // T2 刚才：故障 1 次 → 正常 1 轮（清零）→ 再故障，应该是“第 1 次”
  client.send(JSON.stringify({ t: 'lead_send', taskId: T2, text: '看看现在怎样' }));
  const r5 = await waitFor(isRun(T2), 'T2 用户再说话');
  done(r5.roundId, { toolFail: MISSING });
  await leadRun(T2, 'T2 再故障后重开');
  await sleep(200);
  const last = chatOf().filter((t) => /调不动工具/.test(t)).at(-1) ?? '';
  check(/一小时内第 1 次/.test(last), '正常跑完一轮后计数清零：再故障从第 1 次算', last);
} catch (err) {
  bad++;
  console.log('✘ 出错', err.message);
} finally {
  client?.close();
  agent?.close();
  await stopRelay();
}
console.log(`\n${ok} 通过，${bad} 失败`);
process.exit(bad ? 1 : 0);
