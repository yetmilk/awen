// 端到端：Awen 各类活分开选模型（relay/src/awenmodels.ts）：聊天里 set_my_model 改单类 / 全部 / same / default、只查看、认不出的型号列出能选的；
// 设置里 set_awen_models 改后去掉“聊天里说的”标记；手动改聊天型号也去掉聊天那行的标记。
// 用法（在仓库根目录）：node relay/test/e2e-awenmodels.mjs relay
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
const RELAY = process.argv[2] ?? 'relay';
const port = await new Promise((r) => { const s = net.createServer(); s.listen(0, () => { const p = s.address().port; s.close(() => r(p)); }); });
const data = fs.mkdtempSync(path.join(os.tmpdir(), 'e2e-awenmodels-'));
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
const connectAgent = async () => {
  agent = new WebSocket(`ws://127.0.0.1:${port}/ws?role=agent&token=agtok-123456`);
  agent.onmessage = (e) => {
    const m = JSON.parse(e.data);
    if (m.t === 'sup_reply') return replies.get(m.reqId)?.(m);
    agentMsgs.push(m);
    if (m.t === 'git' && m.op === 'info') return agent.send(JSON.stringify({ t: 'reply', reqId: m.reqId, ok: true, data: { mode: 'worktree', dirty: 0, ahead: 0, gh: false } }));
    if (m.reqId && m.t !== 'sup_run') agent.send(JSON.stringify({ t: 'reply', reqId: m.reqId, ok: true, data: {} }));
  };
  await new Promise((r) => (agent.onopen = r));
  agent.send(JSON.stringify({ t: 'hello', machine: { id: 'mac', name: '家里Mac' }, projects: [{ id: 'p1', name: 'proj', path: '/tmp/proj', isGit: true }], running: [], features: ['secretary', 'supervisor', 'files', 'report_status', 'worktree', 'providers', 'secretary_codex'] }));
  agent.send(JSON.stringify({ t: 'providers', providers: [
    { id: 'claude', label: 'Claude', ready: true, auth: 'subscription', note: '已登录', models: [{ provider: 'claude', source: 'anthropic_oauth', at: Date.now(), models: [{ id: 'claude-opus-5-5', kind: 'text' }, { id: 'claude-sonnet-5-5', kind: 'text' }] }] },
    { id: 'openai', label: 'ChatGPT / OpenAI', ready: true, auth: 'subscription', note: 'ChatGPT 账号已登录', models: [{ provider: 'openai', source: 'codex_cache', at: Date.now(), models: [{ id: 'gpt-6.2-sol', kind: 'text' }] }] },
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
try {
  // 0. 什么都没设：聊天是 Claude，辅助与后台活走同厂低档（这台电脑没有 haiku，低档就是 sonnet）
  let r0;
  await secRound('你现在各类活用什么模型', async (rid) => { r0 = await call(rid, 'set_my_model', { job: 'chat' }); });
  const j0 = r0.data?.jobs ?? {};
  const aux = Object.keys(j0).filter((k) => k !== 'chat' && k !== 'task');
  check(r0.ok && aux.length === 7 && aux.every((k) => j0[k].model === 'claude-sonnet-5-5' && j0[k].defaultLow), '没设过：辅助与后台活默认走同厂低档', JSON.stringify(r0));

  // 1. 聊天里：聊天用 gpt-6.2-sol，判断验收留 claude-opus-5-5
  let r1, r2, rv, rbad, rsame;
  await secRound('聊天用 gpt-6.2-sol，判断要不要我验收那个用 claude-opus-5-5', async (rid) => {
    r1 = await call(rid, 'set_my_model', { job: 'chat', model: 'gpt-6.2-sol' });
    r2 = await call(rid, 'set_my_model', { job: 'accept', model: 'claude-opus-5-5' });
    rv = await call(rid, 'set_my_model', { job: 'chat' });
    rbad = await call(rid, 'set_my_model', { job: 'manager', model: 'gemini-3.1-pro-preview' });
    rsame = await call(rid, 'set_my_model', { job: 'chat', model: 'same' });
  });
  check(r1.ok && r2.ok, '聊天里改聊天和判断验收', JSON.stringify([r1, r2]));
  let s = settings();
  check(s.model === 'gpt-6.2-sol', '聊天那行改成 gpt-6.2-sol', JSON.stringify(s));
  check(s.awenModels?.accept === 'claude-opus-5-5' && !s.awenModels?.manager, '判断验收单独设了，其他没设', JSON.stringify(s.awenModels));
  check(s.awenModelsSaid?.chat > 0 && s.awenModelsSaid?.accept > 0, '两行都标了“聊天里说的”', JSON.stringify(s.awenModelsSaid));
  const v = rv.ok ? rv.data : null;
  check(v?.jobs?.manager?.model === 'gpt-6.2-sol' && v?.jobs?.manager?.same && v?.jobs?.accept?.model === 'claude-opus-5-5' && v?.available?.includes('claude-sonnet-5-5'), '只查看：每类现在的型号和能选的（OpenAI 没有低档可用，回退成跟聊天一样）', JSON.stringify(rv));
  check(!rbad.ok && /能选的：.*gpt-6.2-sol/.test(rbad.error || ''), '在线电脑没有的型号拒绝并列出能选的', JSON.stringify(rbad));
  check(!rsame.ok && /chat 不能/.test(rsame.error || ''), 'chat 不能设成 same', JSON.stringify(rsame));

  // 2. 全部换回：聊天用 claude-opus-5-5，后台全部跟聊天
  let rall, rallv;
  await secRound('额度快没了，先全换回 claude-opus-5-5', async (rid) => {
    rall = await call(rid, 'set_my_model', { job: 'all', model: 'claude-opus-5-5' });
    rallv = await call(rid, 'set_my_model', { job: 'chat' });
  });
  s = settings();
  // 没设 = 走同厂低档，所以“全跟聊天”存的是显式的 same
  check(rall.ok && s.model === 'claude-opus-5-5' && aux.every((k) => s.awenModels?.[k] === 'same'), '全部换回：聊天换了，后台全设成跟聊天一样', JSON.stringify(s));
  check(aux.every((k) => rallv.data?.jobs?.[k]?.model === 'claude-opus-5-5' && rallv.data.jobs[k].same), '全部换回后每类实际都用 claude-opus-5-5', JSON.stringify(rallv));

  // 3. 设置里手动改：去掉标记
  await secRound('后台的事看一眼用 claude-sonnet-5-5', (rid) => call(rid, 'set_my_model', { job: 'manager', model: 'claude-sonnet-5-5' }));
  check(settings().awenModelsSaid?.manager > 0, '聊天里改的有标记');
  const w1 = await web.req({ t: 'set_awen_models', models: { manager: 'gpt-6.2-sol', voice: 'claude-sonnet-5-5' } });
  await sleep(200);
  s = settings();
  check(w1.ok && s.awenModels?.manager === 'gpt-6.2-sol' && s.awenModels?.voice === 'claude-sonnet-5-5' && !s.awenModelsSaid?.manager, '设置里改：保存、去掉聊天标记', JSON.stringify(s));
  const w2 = await web.req({ t: 'set_awen_models', models: { manager: null } });
  await sleep(200);
  check(w2.ok && !settings().awenModels?.manager && settings().awenModels?.voice, '设置里清空 = 恢复出厂默认', JSON.stringify(settings()));
  const w3 = await web.req({ t: 'set_awen_models', models: { boss: 'x' } });
  check(!w3.ok && /没有这类活/.test(w3.error || ''), '认不出的活拒绝', JSON.stringify(w3));
  const w4 = await web.req({ t: 'set_supervisor', model: 'claude-sonnet-5-5' });
  await sleep(200);
  check(w4.ok && !settings().awenModelsSaid?.chat, '手动改聊天型号去掉聊天那行的标记', JSON.stringify(settings().awenModelsSaid));

  // 4. 设置保留到重启后
  await stopRelay(); await startRelay(); await connectAgent();
  const web2 = await webClient();
  await sleep(500);
  const s2 = [...web2.msgs].reverse().find((m) => m.t === 'supervisor' || m.t === 'state')?.supervisor?.settings ?? {};
  check(s2.awenModels?.voice === 'claude-sonnet-5-5', '重启后设置还在', JSON.stringify(s2));
} catch (err) {
  bad++;
  console.log('✘ 异常', err.message);
} finally {
  await stopRelay();
  console.log(`\n通过 ${ok}，失败 ${bad}`);
  if (bad) console.log(log.slice(-3000));
  process.exit(bad ? 1 : 0);
}
