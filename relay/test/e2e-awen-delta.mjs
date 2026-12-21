// 端到端：Awen 提速（2026-12-20）
// - 话说完就收工：post_message 回过话、消息都有着落了，工具结果里带 end: true；带了两条消息只标了一条时不带，列出没着落的。
// - 续聊只发增量（supconv.ts）：电脑端报了 sup_delta、上一轮报了会话，下一轮 sup_run 带 delta（同一个标记、只有新增的聊天和新消息）；
//   电脑端报 continued: false / 没报会话（Claude、Codex）/ 出错，下一轮就不带 delta（全量）。
// 用法：node test/e2e-awen-delta.mjs .（在 relay 目录下）
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
const RELAY = process.argv[2] ?? 'relay';
const port = await new Promise((r) => { const s = net.createServer(); s.listen(0, () => { const p = s.address().port; s.close(() => r(p)); }); });
const data = fs.mkdtempSync(path.join(os.tmpdir(), 'e2e-awen-delta-'));
const env = { ...process.env, PORT: String(port), DATA_DIR: data, RELAY_SECRET: 'x'.repeat(40), RELAY_PASSWORD: 'pw123456', RELAY_AGENT_TOKEN: 'agtok-123456', SECRETARY_RELAY_DELAY_MS: '50', LEAD_BATCH_MS: '50', LEAD_BATCH_MAX_MS: '100', SUPERVISOR_AWAY_MS: '0', PUSH_WS_QUERY_TOKEN: '1', AUTO_UPDATE_AGENTS: '0' };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let ok = 0, bad = 0;
const check = (cond, name, extra) => { if (cond) { ok++; console.log('✔', name); } else { bad++; console.log('✘', name, extra ?? ''); } };

let relay, log = '';
const startRelay = async () => {
  relay = spawn('npx', ['tsx', 'src/server.ts'], { cwd: RELAY, env, stdio: ['ignore', 'pipe', 'pipe'], shell: process.platform === 'win32' });
  relay.stdout.on('data', (d) => (log += d));
  relay.stderr.on('data', (d) => (log += d));
  for (let i = 0; i < 150; i++) { try { await fetch(`http://127.0.0.1:${port}/api/version`); return; } catch { await sleep(200); } }
  throw new Error('relay 没起来\n' + log.slice(-2000));
};
const stopRelay = async () => {
  if (process.platform === 'win32') spawn('taskkill', ['/pid', String(relay.pid), '/T', '/F']);
  else relay.kill();
  for (let i = 0; i < 50; i++) { try { await fetch(`http://127.0.0.1:${port}/api/version`); await sleep(100); } catch { return; } }
};

let agent, login, rq = 0;
const agentMsgs = [];
const replies = new Map();
const connectAgent = async (gemini = true) => {
  if (agent) { agent.close(); await sleep(300); }
  agent = new WebSocket(`ws://127.0.0.1:${port}/ws?role=agent&token=agtok-123456`);
  agent.onmessage = (e) => {
    const m = JSON.parse(e.data);
    if (m.t === 'sup_reply') return replies.get(m.reqId)?.(m);
    agentMsgs.push(m);
    if (m.t === 'git' && m.op === 'info') return agent.send(JSON.stringify({ t: 'reply', reqId: m.reqId, ok: true, data: { mode: 'worktree', dirty: 0, ahead: 0, gh: false } }));
    if (m.reqId && m.t !== 'sup_run') agent.send(JSON.stringify({ t: 'reply', reqId: m.reqId, ok: true, data: {} }));
  };
  await new Promise((r) => (agent.onopen = r));
  agent.send(JSON.stringify({ t: 'hello', machine: { id: 'mac', name: '家里Mac' }, projects: [{ id: 'p1', name: 'proj', path: '/tmp/proj', isGit: true }], running: [], features: ['secretary', 'supervisor', 'files', 'report_status', 'worktree', 'providers', 'secretary_codex', 'gemini_worker', 'secretary_gemini', 'sec_handled', 'fence_short', ...(gemini ? ['sup_delta'] : [])] }));
  agent.send(JSON.stringify({ t: 'providers', providers: [
    { id: 'claude', label: 'Claude', ready: true, auth: 'subscription', note: '已登录', models: [{ provider: 'claude', source: 'anthropic_oauth', at: Date.now(), models: [{ id: 'claude-opus-5-5', kind: 'text' }, { id: 'claude-sonnet-5-5', kind: 'text' }] }] },
    { id: 'openai', label: 'ChatGPT / OpenAI', ready: true, auth: 'subscription', note: 'ChatGPT 账号已登录', models: [{ provider: 'openai', source: 'codex_cache', at: Date.now(), models: [{ id: 'gpt-6.2-sol', kind: 'text' }] }] },
    { id: 'google', label: 'Gemini', ready: true, auth: 'subscription', note: '已登录', models: [{ provider: 'google', source: 'gemini_cli', at: Date.now(), models: [{ id: 'gemini-3.5-flash', kind: 'text' }, { id: 'gemini-3.1-pro-preview', kind: 'text' }] }] },
  ] }));
  await sleep(200);
};
const call = (roundId, tool, args) => new Promise((r) => { const reqId = `c${++rq}`; replies.set(reqId, r); agent.send(JSON.stringify({ t: 'sup_call', reqId, roundId, tool, args })); });
const done = (roundId) => agent.send(JSON.stringify({ t: 'sup_done', roundId, ok: true, text: '' }));
const waitFor = async (pred, what, ms = 5000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { const m = agentMsgs.find(pred); if (m) { agentMsgs.splice(agentMsgs.indexOf(m), 1); return m; } await sleep(30); } throw new Error('等不到 ' + what + '\n' + log.slice(-2000)); };


async function webClient() {
  const ws = new WebSocket(`ws://127.0.0.1:${port}/ws?role=client&token=${login.token}`);
  const msgs = [];
  ws.onmessage = (e) => msgs.push(JSON.parse(e.data));
  await new Promise((r) => (ws.onopen = r));
  let n = 0;
  const req = (m) => new Promise((r) => { const reqId = `w${++n}`; const t0 = Date.now(); ws.send(JSON.stringify({ ...m, reqId }));
    const tick = () => { const x = msgs.find((y) => y.t === 'reply' && y.reqId === reqId); if (x) return r(x); if (Date.now() - t0 > 5000) return r({ ok: false, error: 'timeout' }); setTimeout(tick, 30); }; tick(); });
  return { ws, msgs, send: (m) => ws.send(JSON.stringify(m)), req };
}

await startRelay();
await connectAgent();
login = await (await fetch(`http://127.0.0.1:${port}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: 'admin', password: 'pw123456' }) })).json();
const web = await webClient();
const lastSession = (id) => [...web.msgs].reverse().map((m) => (m.t === 'session' && m.session.id === id ? m.session : null)).find(Boolean);
async function secRound(text, fn) {
  web.send({ t: 'sup_send', text });
  const sec = await waitFor((m) => m.t === 'sup_run' && m.role === 'secretary' && m.trigger === 'user', `Awen 轮（${text}）`);
  try { return await fn(sec.roundId); } finally { done(sec.roundId); await sleep(150); }
}



const finish = (roundId, extra = {}) => agent.send(JSON.stringify({ t: 'sup_done', roundId, ok: true, text: '', ...extra }));
const nextRun = (what) => waitFor((m) => m.t === 'sup_run' && m.role === 'secretary' && m.trigger === 'user', what);
try {
  await web.req({ t: 'set_supervisor', model: 'gemini-3.5-flash' });
  await sleep(200);
  // 1. 先聊几轮（每轮一条、都标处理了）：第零轮全量、没有 delta
  const seqsOf = (run) => [...(run.delta?.prompt ?? run.prompt).split('## 用户的新消息')[1].matchAll(/\[#(\d+) /g)].map((m) => Number(m[1]));
  let r0;
  for (let i = 0; i < 4; i++) {
    web.send({ t: 'sup_send', text: `早先的闲聊 ${i}` });
    const r = await nextRun(`第零轮 ${i}`);
    if (i === 0) { r0 = r; check(!r.delta, '第一轮：全量、没有 delta'); }
    await call(r.roundId, 'post_message', { title: `好的 ${i}`, handled: seqsOf(r) });
    finish(r.roundId, { conv: { id: 'conv-1', continued: i > 0 } });
    await sleep(300);
  }
  web.send({ t: 'sup_send', text: '帮我看看 12 号' });
  const r1 = await nextRun('第一轮');
  check(!!r1.delta && r1.delta.conv === 'conv-1', '上一轮报了会话：这一轮带增量', JSON.stringify(r1.delta?.conv));
  check(r1.nonce === r0.nonce, '同一个会话沿用标记', `${r0.nonce} ${r1.nonce}`);
  check(r1.delta && r1.delta.prompt.length < r1.prompt.length && /帮我看看 12 号/.test(r1.delta.prompt) && !/早先的闲聊 0/.test(r1.delta.prompt), '增量里只有新的', r1.delta?.prompt.slice(0, 400));
  const p1 = await call(r1.roundId, 'post_message', { title: '在看了', handled: seqsOf(r1) });
  check(p1.ok && p1.data?.end === true, '只带一条消息、回过话：post_message 结果带 end', JSON.stringify(p1));
  // 2. 带两条、只标一条：不带 end，列出没着落的；mark_handled 补上后带 end（两条在上一轮还没结束时发来，下一轮一起带）
  web.send({ t: 'sup_send', text: '第一件：查下电脑' });
  web.send({ t: 'sup_send', text: '第二件：把 7 号停了' });
  await sleep(400);
  finish(r1.roundId, { conv: { id: 'conv-1', continued: true } });
  const r2 = await nextRun('第二轮');
  check(!!r2.delta, '真接上了：继续带增量');
  const seqs = seqsOf(r2);
  const p2 = await call(r2.roundId, 'post_message', { title: '电脑正常', handled: [seqs[0]] });
  check(p2.ok && !p2.data?.end && p2.data?.notMarkedYet?.length === 1, '还有一条没着落：不收工，列出来', JSON.stringify(p2));
  const m2 = await call(r2.roundId, 'mark_handled', { ids: [seqs[1]], how: 'reply' });
  check(m2.ok && m2.data?.end === true, 'mark_handled 补上后收工', JSON.stringify(m2));
  // 电脑端换了会话（续聊失败重开）：报 continued false
  finish(r2.roundId, { conv: { id: 'conv-2', continued: false } });
  await sleep(300);
  web.send({ t: 'sup_send', text: '好' });
  const r3 = await nextRun('第三轮');
  await call(r3.roundId, 'post_message', { title: '好', handled: seqsOf(r3) });
  check(r3.delta?.conv === 'conv-2', '新会话从头算：下一轮接新会话', JSON.stringify(r3.delta?.conv));
  // 这一轮没报会话（比如换成 Claude 跑）：下一轮全量
  finish(r3.roundId);
  await sleep(300);
  web.send({ t: 'sup_send', text: '嗯' });
  const r4 = await nextRun('第四轮');
  await call(r4.roundId, 'post_message', { title: '嗯', handled: seqsOf(r4) });
  check(!r4.delta, '上一轮没报会话：全量', JSON.stringify(r4.delta?.conv));
  check(r4.nonce !== r0.nonce, '新会话换新标记');
  finish(r4.roundId, { conv: { id: 'conv-3', continued: false } });
  await sleep(300);
  // 出错：下一轮全量
  web.send({ t: 'sup_send', text: '再来' });
  const r5 = await nextRun('第五轮');
  agent.send(JSON.stringify({ t: 'sup_done', roundId: r5.roundId, ok: false, error: '出错了' }));
  await sleep(500);
  const r6 = await nextRun('补处理那一轮');
  check(!r6.delta, '上一轮出错：全量', JSON.stringify(r6.delta?.conv));
  await call(r6.roundId, 'post_message', { title: '好', handled: seqsOf(r6) });
  finish(r6.roundId);
  await sleep(300);
  // 电脑端没报 sup_delta（旧版）：不带 delta
  await connectAgent(false);
  agentMsgs.length = 0;
  web.send({ t: 'sup_send', text: '旧版电脑端' });
  const r7 = await nextRun('旧版');
  await call(r7.roundId, 'post_message', { title: '在', handled: seqsOf(r7) });
  finish(r7.roundId, { conv: { id: 'conv-9', continued: false } });
  await sleep(300);
  web.send({ t: 'sup_send', text: '旧版第二句' });
  const r8 = await nextRun('旧版第二轮');
  check(!r8.delta, '旧版电脑端：不带 delta');
  finish(r8.roundId);
} catch (err) {
  bad++;
  console.log('✘ 异常', err.message);
} finally {
  await stopRelay();
  console.log(`\n通过 ${ok}，失败 ${bad}`);
  if (bad) console.log(log.slice(-3000));
  process.exit(bad ? 1 : 0);
}
