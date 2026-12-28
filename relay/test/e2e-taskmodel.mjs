// 端到端：事项执行模型三家平权（relay/src/leadmodel.ts resolveLeadModel）：
// - create_task 的 model 写 Claude / Codex / Gemini 任一家的原始型号都真落到执行会话（看电脑端收到的 run.model），只写一家（gemini / codex）也行；
// - 不存在的型号、电脑没连上的那家报错、不开事项，不静默回默认；
// - set_my_model job=task 查看 / 改事项默认模型 / default 恢复，之后不写 model 的事项用它；不是用户本人发话的轮不能改。
// 用法（在仓库根目录）：node relay/test/e2e-taskmodel.mjs relay
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
const RELAY = process.argv[2] ?? 'relay';
const port = await new Promise((r) => { const s = net.createServer(); s.listen(0, () => { const p = s.address().port; s.close(() => r(p)); }); });
const data = fs.mkdtempSync(path.join(os.tmpdir(), 'e2e-taskmodel-'));
const env = { ...process.env, PORT: String(port), DATA_DIR: data, RELAY_SECRET: 'x'.repeat(40), RELAY_PASSWORD: 'pw123456', RELAY_AGENT_TOKEN: 'agtok-123456', SECRETARY_RELAY_DELAY_MS: '50', LEAD_BATCH_MS: '50', LEAD_BATCH_MAX_MS: '100', SUPERVISOR_AWAY_MS: '0', PUSH_WS_QUERY_TOKEN: '1', AUTO_UPDATE_AGENTS: '0', AWEN_DIRECT_TASKS: 'on' };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let ok = 0, bad = 0;
const check = (cond, name, extra) => { if (cond) { ok++; console.log('✔', name); } else { bad++; console.log('✘', name, extra ?? ''); } };

let log = '';
const relay = spawn('npx', ['tsx', 'src/server.ts'], { cwd: RELAY, env, stdio: ['ignore', 'pipe', 'pipe'], shell: process.platform === 'win32' });
relay.stdout.on('data', (d) => (log += d));
relay.stderr.on('data', (d) => (log += d));
for (let i = 0; i < 150; i++) { try { await fetch(`http://127.0.0.1:${port}/api/version`); break; } catch { await sleep(200); } }

const agentMsgs = [];
const replies = new Map();
let rq = 0;
const agent = new WebSocket(`ws://127.0.0.1:${port}/ws?role=agent&token=agtok-123456`);
agent.onmessage = (e) => {
  const m = JSON.parse(e.data);
  if (m.t === 'sup_reply') return replies.get(m.reqId)?.(m);
  agentMsgs.push(m);
  if (m.t === 'git' && m.op === 'info') return agent.send(JSON.stringify({ t: 'reply', reqId: m.reqId, ok: true, data: { mode: 'worktree', dirty: 0, ahead: 0, gh: false } }));
  if (m.reqId && m.t !== 'sup_run') agent.send(JSON.stringify({ t: 'reply', reqId: m.reqId, ok: true, data: {} }));
};
await new Promise((r) => (agent.onopen = r));
agent.send(JSON.stringify({ t: 'hello', machine: { id: 'mbp', name: 'MacBook Pro' }, projects: [{ id: 'p1', name: 'proj', path: data, isGit: true }], running: [],
  features: ['stage_transfer', 'secretary', 'supervisor', 'files', 'report_status', 'worktree', 'providers', 'codex_worker', 'gemini_worker', 'secretary_codex', 'lead'] }));
const now = Date.now();
agent.send(JSON.stringify({ t: 'providers', providers: [
  { id: 'claude', label: 'Claude', ready: true, auth: 'subscription', models: [{ provider: 'claude', source: 'anthropic_oauth', at: now, models: [{ id: 'claude-opus-5-5', kind: 'text' }, { id: 'claude-sonnet-5-5', kind: 'text' }] }] },
  { id: 'openai', label: 'ChatGPT / OpenAI', ready: true, auth: 'subscription', models: [{ provider: 'openai', source: 'codex_cache', at: now, models: [{ id: 'gpt-6.2-codex', kind: 'text' }, { id: 'gpt-6.2', kind: 'text' }] }] },
  { id: 'google', label: 'Gemini', ready: true, auth: 'subscription', models: [{ provider: 'google', source: 'gemini_cli', at: now, models: [{ id: 'gemini-4-neon-high', kind: 'text' }, { id: 'gemini-4-neon-xhigh', kind: 'text' }] }] },
] }));
await sleep(300);
const call = (roundId, tool, args) => new Promise((r) => { const reqId = `c${++rq}`; replies.set(reqId, r); agent.send(JSON.stringify({ t: 'sup_call', reqId, roundId, tool, args })); });
const done = (roundId) => agent.send(JSON.stringify({ t: 'sup_done', roundId, ok: true, text: '' }));
const waitFor = async (pred, what, ms = 5000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { const m = agentMsgs.find(pred); if (m) { agentMsgs.splice(agentMsgs.indexOf(m), 1); return m; } await sleep(30); } throw new Error('等不到 ' + what + '\n' + log.slice(-2000)); };

const login = await (await fetch(`http://127.0.0.1:${port}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: 'admin', password: 'pw123456' }) })).json();
const web = new WebSocket(`ws://127.0.0.1:${port}/ws?role=client&token=${login.token}`);
const webMsgs = [];
web.onmessage = (e) => webMsgs.push(JSON.parse(e.data));
await new Promise((r) => (web.onopen = r));
await sleep(200);
const settings = () => [...webMsgs].reverse().find((m) => m.t === 'supervisor')?.supervisor?.settings ?? {};
async function secRound(text, fn) {
  web.send(JSON.stringify({ t: 'sup_send', text }));
  const sec = await waitFor((m) => m.t === 'sup_run' && m.role === 'secretary' && m.trigger === 'user', `Awen 轮（${text}）`);
  try { return await fn(sec.roundId); } finally { done(sec.roundId); await sleep(150); }
}
/** 开一个事项，返回 create_task 的结果和电脑端收到的 run */
async function open(rid, title, model, intent) {
  const r = await call(rid, 'create_task', { title, text: title, project: 'proj', ...(intent ? { intent } : {}), ...(model ? { model } : {}) });
  if (!r.ok) return { r };
  const run = await waitFor((m) => m.t === 'run' && m.sessionId === r.data.linked?.[0], `${title} 的 run`);
  return { r, run };
}

try {
  // 1. create_task 指定三家具体型号 / 只写一家
  const got = {};
  await secRound('用 gemini-4-neon-high 做 A，用 gpt-6.2-codex 做 B，用 claude-sonnet-5-5 做 C', async (rid) => {
    got.g = await open(rid, '做A', 'gemini-4-neon-high', '用 gemini-4-neon-high 做 A');
    got.o = await open(rid, '做B', 'gpt-6.2-codex', '用 gpt-6.2-codex 做 B');
    got.c = await open(rid, '做C', 'claude-sonnet-5-5', '用 claude-sonnet-5-5 做 C');
  });
  check(got.g.r.ok && got.g.r.data.model === 'gemini-4-neon-high' && got.g.run?.model === 'gemini-4-neon-high', 'Gemini 原始型号真落到执行会话', JSON.stringify({ r: got.g.r, model: got.g.run?.model }));
  check(got.o.r.ok && got.o.run?.model === 'gpt-6.2-codex', 'Codex 原始型号真落到执行会话', JSON.stringify({ r: got.o.r, model: got.o.run?.model }));
  check(got.c.r.ok && got.c.run?.model === 'claude-sonnet-5-5', 'Claude 原始型号真落到执行会话', JSON.stringify({ r: got.c.r, model: got.c.run?.model }));

  await secRound('用 gemini 做 D，用 gemini-9-nope 做 E', async (rid) => {
    got.fam = await open(rid, '做D', 'gemini', '用 gemini 做 D');
    got.bad = await open(rid, '做E', 'gemini-9-nope', '用 gemini-9-nope 做 E');
  });
  check(got.fam.r.ok && got.fam.run?.model === 'gemini-4-neon-high', '只写 gemini → Gemini 列表里第一个', JSON.stringify({ r: got.fam.r, model: got.fam.run?.model }));
  check(!got.bad.r.ok && /没有 gemini-9-nope.*能选的：.*gemini-4-neon-high/.test(got.bad.r.error || ''), '不存在的型号报错并列出能选的', JSON.stringify(got.bad.r));
  const tasksNow = [...webMsgs].reverse().find((m) => m.t === 'tasks')?.tasks ?? [];
  check(!tasksNow.some((t) => t.title === '做E'), '报错的没有开事项');

  await secRound('把 A 换个型号继续', async rid => {
    const taskId = got.g.r.data.taskId;
    const snapshot = await call(rid, 'read_task', { taskId });
    const seq = snapshot.data.execution.seq;
    const move = { action: 'start', request: 'move1', taskId, model: 'gpt-6.2-codex', text: '继续', seq };
    const changed = await call(rid, 'transfer_task', { ...move, seq: seq - 1 });
    check(changed.data?.changed, '旧事件号无法交接', changed);
    const busy = await call(rid, 'transfer_task', move);
    check(busy.data?.started === false, '原执行尚未交还，不启动第二路', busy);
    const duplicate = await call(rid, 'create_task', { title:'接手 A', text:'继续', related:taskId });
    check(duplicate.data?.created === false && duplicate.data.taskId === taskId, '关联接手返回原事项', duplicate);
    check(!agentMsgs.some(m => m.t === 'run'), '重复接手没有发起模型请求');
  });

  // 2. set_my_model job=task：查看、改、之后的事项用它、default 恢复
  let view, set, badSet;
  await secRound('事项默认改成 gemini-4-neon-xhigh', async (rid) => {
    view = await call(rid, 'set_my_model', { job: 'task' });
    badSet = await call(rid, 'set_my_model', { job: 'task', model: 'gpt-9-nope' });
    set = await call(rid, 'set_my_model', { job: 'task', model: 'gemini-4-neon-xhigh' });
  });
  check(view.ok && view.data.jobs?.task?.default && view.data.available?.includes('gemini-4-neon-high') && view.data.available?.includes('gpt-6.2-codex'), '查看：事项默认是默认值，能选的三家都有', JSON.stringify(view));
  check(!badSet.ok && /没有 gpt-9-nope/.test(badSet.error || ''), '事项默认设不存在的型号报错', JSON.stringify(badSet));
  check(set.ok && set.data.jobs?.task?.model === 'gemini-4-neon-xhigh' && settings().models?.lead === 'gemini-4-neon-xhigh', '事项默认改成 gemini-4-neon-xhigh 并存进设置', JSON.stringify({ set, s: settings().models }));
  await secRound('开个事项做 F', async (rid) => { got.def = await open(rid, '做F'); });
  check(got.def.r.ok && got.def.run?.model === 'gemini-4-neon-xhigh', '不写 model 的事项用新的事项默认', JSON.stringify({ r: got.def.r, model: got.def.run?.model }));
  let reset;
  await secRound('事项默认恢复默认', async (rid) => { reset = await call(rid, 'set_my_model', { job: 'task', model: 'default' }); });
  check(reset.ok && reset.data.jobs?.task?.default && !settings().models?.lead, 'default 恢复事项默认', JSON.stringify({ reset, s: settings().models }));
} catch (err) {
  bad++;
  console.log('✘ 异常', err.message);
} finally {
  relay.kill();
  console.log(`\n通过 ${ok}，失败 ${bad}`);
  if (bad) console.log(log.slice(-3000));
  process.exit(bad ? 1 : 0);
}
