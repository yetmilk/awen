// 端到端：Awen 用 Gemini 型号跑（agent/src/leadgemini.ts）：电脑端报了 secretary_gemini 时，聊天 / 后台判断选 gemini-… 能保存、
// 这一轮发给那台电脑、set_my_model 能改成 Gemini；电脑端是旧版（没报 secretary_gemini）时不发，聊天里说清楚。
// 用法：node test/e2e-awengemini.mjs .（在 relay 目录下）
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
const RELAY = process.argv[2] ?? 'relay';
const port = await new Promise((r) => { const s = net.createServer(); s.listen(0, () => { const p = s.address().port; s.close(() => r(p)); }); });
const data = fs.mkdtempSync(path.join(os.tmpdir(), 'e2e-awengemini-'));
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
  agent.send(JSON.stringify({ t: 'hello', machine: { id: 'mac', name: '家里Mac' }, projects: [{ id: 'p1', name: 'proj', path: '/tmp/proj', isGit: true }], running: [], features: ['secretary', 'supervisor', 'files', 'report_status', 'worktree', 'providers', 'secretary_codex', 'gemini_worker', ...(gemini ? ['secretary_gemini'] : [])] }));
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


const settings = () => [...web.msgs].reverse().find((m) => m.t === 'supervisor')?.supervisor?.settings ?? {};
const machineInfo = () => [...web.msgs].reverse().map((m) => m.machines ?? (m.t === 'machines' ? m.list : null)).find(Boolean)?.find?.((x) => x.id === 'mac');
try {
  // 1. 设置里把 Awen 聊天改成 Gemini：能保存
  const w1 = await web.req({ t: 'set_supervisor', model: 'gemini-3.5-flash' });
  await sleep(200);
  check(w1.ok && settings().model === 'gemini-3.5-flash', '设置里 Awen 聊天能选 gemini-3.5-flash', JSON.stringify([w1, settings()]));
  const w2 = await web.req({ t: 'set_supervisor', lightModel: 'gemini-3.5-flash' });
  check(w2.ok, '轻活也能选 Gemini', JSON.stringify(w2));
  const w3 = await web.req({ t: 'set_awen_models', models: { accept: 'gemini-3.1-pro-preview' } });
  check(w3.ok, '后台判断验收能单独选 Gemini', JSON.stringify(w3));

  // 2. 用户发消息：这一轮带着 Gemini 型号发给电脑
  let rset;
  web.send({ t: 'sup_send', text: '你好' });
  const sec = await waitFor((m) => m.t === 'sup_run' && m.role === 'secretary' && m.trigger === 'user', 'Awen 轮');
  check(sec.model === 'gemini-3.5-flash', '这一轮用 gemini-3.5-flash 跑', sec.model);
  rset = await call(sec.roundId, 'set_my_model', { job: 'manager', model: 'gemini-3.1-pro-preview' });
  await sleep(200);
  check(rset.ok && settings().awenModels?.manager === 'gemini-3.1-pro-preview', '聊天里说一句：事项动静那类换成 Gemini', JSON.stringify([rset, settings().awenModels]));
  // Gemini 额度用完：只暂停这个型号，不记成 Claude 的问题
  agent.send(JSON.stringify({ t: 'sup_done', roundId: sec.roundId, ok: false, error: 'Gemini 额度用完了（gemini-3.5-flash），约 3 小时后重置' }));
  await sleep(300);
  agentMsgs.length = 0;
  web.send({ t: 'sup_send', text: '再试一下' });
  await sleep(1500);
  const again = agentMsgs.filter((m) => m.t === 'sup_run' && m.trigger === 'user');
  check(!again.some((m) => m.model === 'gemini-3.5-flash'), 'Gemini 额度用完后这个型号先暂停，不再发', JSON.stringify(again.map((m) => m.model)));
  for (const m of again) done(m.roundId);

  // 3. 电脑端是旧版（没报 secretary_gemini）：不发这一轮
  await connectAgent(false);
  agentMsgs.length = 0;
  web.send({ t: 'sup_send', text: '在吗' });
  await sleep(1500);
  check(!agentMsgs.some((m) => m.t === 'sup_run' && m.trigger === 'user'), '旧版电脑端不接 Gemini 的 Awen 轮', JSON.stringify(agentMsgs.filter((m) => m.t === 'sup_run').map((m) => m.model)));
  const said = JSON.stringify(web.msgs.slice(-40));
  check(/Gemini/.test(said), '聊天里说清楚为什么跑不了', said.slice(-600));
} catch (err) {
  bad++;
  console.log('✘ 异常', err.message);
} finally {
  await stopRelay();
  console.log(`\n通过 ${ok}，失败 ${bad}`);
  if (bad) console.log(log.slice(-3000));
  process.exit(bad ? 1 : 0);
}
