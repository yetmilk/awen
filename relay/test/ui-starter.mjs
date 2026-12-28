// 真浏览器：Awen 自己起的事项——还在 Awen 手里的不进待你处理；放给用户的才有卡片，卡片上不摆来由和原话（12-24 恢复成 12-22 的样子）。
// 截图 out/starter-*.png。用法（仓库根目录）：node relay/test/ui-starter.mjs relay
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
const RELAY = process.argv[2] ?? 'relay';
const port = await new Promise((r) => { const s = net.createServer(); s.listen(0, () => { const p = s.address().port; s.close(() => r(p)); }); });
const data = fs.mkdtempSync(path.join(os.tmpdir(), 'ui-starter-'));
const env = { ...process.env, PORT: String(port), DATA_DIR: data, RELAY_SECRET: 'x'.repeat(40), RELAY_PASSWORD: 'pw123456', RELAY_AGENT_TOKEN: 'agtok-123456', SECRETARY_RELAY_DELAY_MS: '50', LEAD_BATCH_MS: '50', LEAD_BATCH_MAX_MS: '100', SUPERVISOR_AWAY_MS: '0', PUSH_WS_QUERY_TOKEN: '1', AUTO_UPDATE_AGENTS: '0', AWEN_PATROL_MS: '60000' };
const relay = spawn('npx', ['tsx', 'src/server.ts'], { cwd: RELAY, env, stdio: ['ignore', 'pipe', 'pipe'], shell: process.platform === 'win32' });
let log = '';
relay.stdout.on('data', (d) => (log += d));
relay.stderr.on('data', (d) => (log += d));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let ok = 0, bad = 0;
const check = (cond, name, extra) => { if (cond) { ok++; console.log('✔', name); } else { bad++; console.log('✘', name, extra ?? ''); } };
for (let i = 0; i < 150; i++) { try { await fetch(`http://127.0.0.1:${port}/api/version`); break; } catch { await sleep(200); } }

/** Awen 判断轮怎么答 */
let judge = () => ({ action: 'none' });
// 假 agent
const agentMsgs = [];
const replies = new Map();
const agent = new WebSocket(`ws://127.0.0.1:${port}/ws?role=agent&token=agtok-123456`);
agent.onmessage = (e) => {
  const m = JSON.parse(e.data);
  if (m.t === 'sup_reply') return replies.get(m.reqId)?.(m);
  if (m.t === 'sup_run' && m.trigger === 'manager') return agent.send(JSON.stringify({ t: 'sup_done', roundId: m.roundId, ok: true, text: JSON.stringify(judge()) }));
  agentMsgs.push(m);
  if (m.t === 'git' && m.op === 'info') return agent.send(JSON.stringify({ t: 'reply', reqId: m.reqId, ok: true, data: { mode: 'worktree', dirty: 0, ahead: 0, gh: false } }));
  if (m.reqId && m.t !== 'sup_run') agent.send(JSON.stringify({ t: 'reply', reqId: m.reqId, ok: true, data: {} }));
};
await new Promise((r) => (agent.onopen = r)); console.log('· agent 连上');
agent.send(JSON.stringify({ t: 'hello', machine: { id: 'mac', name: 'MacBook Pro' }, projects: [{ id: 'p1', name: '官网改版', path: '/tmp/proj', isGit: true }], running: [], features: ['secretary', 'supervisor', 'files', 'report_status', 'worktree', 'inject', 'readonly_query', 'manager', 'quick_back'] }));
await sleep(200);
let rq = 0;
const call = (roundId, tool, args) => new Promise((r) => { const reqId = `c${++rq}`; replies.set(reqId, r); agent.send(JSON.stringify({ t: 'sup_call', reqId, roundId, tool, args })); });
const done = (roundId) => agent.send(JSON.stringify({ t: 'sup_done', roundId, ok: true, text: '' }));
const waitFor = async (pred, what, ms = 6000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { const m = agentMsgs.find(pred); if (m) { agentMsgs.splice(agentMsgs.indexOf(m), 1); return m; } await sleep(30); } throw new Error('等不到 ' + what + '\n' + log.slice(-2000)); };

const login = await (await fetch(`http://127.0.0.1:${port}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: 'admin', password: 'pw123456' }) })).json();
const web = new WebSocket(`ws://127.0.0.1:${port}/ws?role=client&token=${login.token}`);
const wmsgs = [];
web.onmessage = (e) => wmsgs.push(JSON.parse(e.data));
await new Promise((r) => (web.onopen = r));
const wsend = (m) => web.send(JSON.stringify(m));
const lastAsks = () => [...wmsgs].reverse().find((m) => m.t === 'uasks')?.asks;

// 浏览器
const C = process.env.CHROME || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const dport = await new Promise((r) => { const s = net.createServer(); s.listen(0, () => { const p = s.address().port; s.close(() => r(p)); }); });
const prof = fs.mkdtempSync(path.join(os.tmpdir(), 'chr-'));
const chrome = spawn(C, ['--headless=new', `--remote-debugging-port=${dport}`, `--user-data-dir=${prof}`, '--no-first-run', 'about:blank'], { stdio: 'ignore' });
let wsUrl;
for (let i = 0; i < 50 && !wsUrl; i++) { try { const l = await (await fetch(`http://127.0.0.1:${dport}/json/list`)).json(); wsUrl = l.find((x) => x.type === 'page')?.webSocketDebuggerUrl; } catch {} await sleep(200); }
const cdp = new WebSocket(wsUrl); await new Promise((r) => (cdp.onopen = r)); console.log('· 浏览器连上');
let cid = 0; const pend = new Map();
const errs = [];
cdp.onmessage = (e) => { const m = JSON.parse(e.data); if (m.id && pend.has(m.id)) { pend.get(m.id)(m); pend.delete(m.id); } if (m.method === 'Runtime.exceptionThrown') errs.push(m.params.exceptionDetails?.exception?.description ?? m.params.exceptionDetails?.text); };
const cmd = (method, params = {}) => new Promise((r) => { const id = ++cid; pend.set(id, r); cdp.send(JSON.stringify({ id, method, params })); });
const ev = async (expr) => { const r = (await cmd('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true })).result; if (r?.exceptionDetails) console.log('页面里出错：', r.exceptionDetails.exception?.description ?? r.exceptionDetails.text); return r?.result?.value; };
const shot = async (file) => { const r = await cmd('Page.captureScreenshot', { format: 'png' }); fs.mkdirSync('out', { recursive: true }); fs.writeFileSync(file, Buffer.from(r.result.data, 'base64')); console.log('shot', file); };
const until = async (expr, what, ms = 4000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { if (await ev(expr)) return true; await sleep(100); } check(false, what, await ev(`document.querySelector('main, .page')?.textContent?.slice(0, 300)`)); return false; };

const secUser = (m) => m.t === 'sup_run' && m.role === 'secretary' && m.trigger === 'user';
const evt = (sid, event) => agent.send(JSON.stringify({ t: 'event', sessionId: sid, event }));
const report = (sid, r) => { evt(sid, { kind: 'status', state: 'running' }); evt(sid, { kind: 'report', ...r }); evt(sid, { kind: 'status', state: 'idle' }); };
const pendingOf = (sid) => [...wmsgs].reverse().find((m) => m.t === 'session' && m.session.id === sid)?.session.pending;
const wait = async (f, ms = 5000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { const v = f(); if (v) return v; await sleep(50); } };

try {
  // 用户交代官网改版；Awen 顺手自己查了一件，查不完自动转成事项
  wsend({ t: 'sup_send', text: '官网首页换成新的横幅，开事项去做' });
  let r = await waitFor(secUser, 'Awen 轮');
  const c = await call(r.roundId, 'create_task', { title: '首页换新横幅', goal: '首页用上新横幅', brief: '把首页横幅换成新的', project: '官网改版', by: 'user' });
  const userSid = (await waitFor((m) => m.t === 'run', '用户的事项')).sessionId;
  await call(r.roundId, 'quick_query', { question: '旧横幅图片为什么没走 CDN', project: '官网改版', by: 'self', why: '看横幅代码时发现旧图没走 CDN，会拖慢首页', about: c.data.taskId });
  const q = (await waitFor((m) => m.t === 'run', '查询')).sessionId;
  await call(r.roundId, 'post_message', { title: '开了，换好告诉你', tasks: [c.data.taskId] });
  done(r.roundId);
  await sleep(300);
  evt(q, { kind: 'status', state: 'running' });
  evt(q, { kind: 'text', text: '【需要开事项】要跑一遍构建才能确认\n已查到：图片地址写死了。\n【事项标题】旧横幅图没走 CDN' });
  evt(q, { kind: 'status', state: 'idle' });
  const own = (await waitFor((m) => m.t === 'run', '转成的事项')).sessionId;
  const ask = { status: 'needs_decision', text: '旧图片地址写死在模板里，要不要顺手改成走 CDN？', options: ['改', '先不改'], recommend: '改', context: '首页有 6 张图没走 CDN，手机上多等 1 秒左右。', tradeoffs: ['首页更快，要重新构建一次', '保持现状'], why: '改动小，能随时退回' };
  report(own, ask);
  await wait(() => pendingOf(own)?.held);

  await cmd('Runtime.enable');
  await cmd('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
  await cmd('Page.navigate', { url: `http://127.0.0.1:${port}/` });
  await sleep(800);
  await ev(`localStorage.setItem('rc_token', ${JSON.stringify(login.token)}); location.hash = '#/needs'; location.reload(); 1`);
  await sleep(2200);
  // 1. 还在 Awen 手里：待你处理和角标里都没有；事项页看得到、写明 Awen 先定
  check(await ev(`needsCount() === 0 && !document.querySelector('[data-dcard="${own}"]')`), '还在 Awen 手里：待你处理里没有');
  await ev(`location.hash = '#/s/${own}'; 1`);
  await until(`/Awen 先定/.test(document.querySelector('#pending-box')?.textContent ?? '')`, '事项页的卡片写 Awen 先定');
  await sleep(600);
  await shot('out/starter-held.png');

  // 2. Awen 拿不准，交给用户：卡片写明谁起的、起因、跟哪件有关、当时那句话
  judge = () => ({ action: 'ask', question: '要不要改', reason: '会重新构建官网' });
  report(own, ask);
  await wait(() => pendingOf(own) && !pendingOf(own).held);
  report(userSid, { status: 'needs_decision', text: '新横幅用哪一版？', options: ['蓝色版', '绿色版'], recommend: '蓝色版', context: '两版都做好了。', tradeoffs: ['和现在的配色一致', '更醒目'], why: '和现在的配色一致' });
  await wait(() => pendingOf(userSid) && !pendingOf(userSid).held);
  await ev(`location.hash = '#/needs'; 1`);
  await until(`document.querySelectorAll('.needs-page [data-dcard]').length === 2`, '两张卡片都在');
  check(await ev(`!document.querySelector('.needs-page :is(.from-line, .qref)')`), '卡片上不摆来由和原话');
  check(await ev(`document.documentElement.scrollWidth <= innerWidth`), '手机上没有横向溢出');
  await sleep(700);
  await shot('out/starter-needs-phone.png');
  await cmd('Emulation.setDeviceMetricsOverride', { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false });
  await sleep(700);
  await shot('out/starter-needs-desk.png');
  check(!errs.length, '页面没有脚本报错', errs.join('\n'));
} catch (err) { bad++; console.log('✘', err.message); }
console.log(`\n${ok} 通过，${bad} 失败`);
chrome.kill(); relay.kill();
await sleep(500);
fs.rmSync(data, { recursive: true, force: true, maxRetries: 8, retryDelay: 200 });
process.exit(bad ? 1 : 0);
