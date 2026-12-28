// 真浏览器：待你处理的卡片（public/asktab.js、app.js pendingCard / briefHtml）——12-24 恢复成 12-22 的样子：不摆来由、原话、选项说明；背景和后果默认收着，点「展开」才有。
// 截图 out/innerasks-*.png。用法（仓库根目录）：node relay/test/ui-innerasks.mjs relay
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
const RELAY = process.argv[2] ?? 'relay';
const port = await new Promise((r) => { const s = net.createServer(); s.listen(0, () => { const p = s.address().port; s.close(() => r(p)); }); });
const data = fs.mkdtempSync(path.join(os.tmpdir(), 'ui-inner-'));
const env = { ...process.env, PORT: String(port), DATA_DIR: data, RELAY_SECRET: 'x'.repeat(40), RELAY_PASSWORD: 'pw123456', RELAY_AGENT_TOKEN: 'agtok-123456', SECRETARY_RELAY_DELAY_MS: '50', LEAD_BATCH_MS: '50', LEAD_BATCH_MAX_MS: '100', SUPERVISOR_AWAY_MS: '0', PUSH_WS_QUERY_TOKEN: '1', AUTO_UPDATE_AGENTS: '0', AWEN_PATROL_MS: '60000', AASK_TICK_MS: '100', AASK_USER_RETRY_MS: '100' };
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
agent.send(JSON.stringify({ t: 'hello', machine: { id: 'mac', name: 'MacBook Pro' }, projects: [{ id: 'p1', name: '官网改版', path: '/tmp/proj', isGit: true }], running: [], features: ['secretary', 'supervisor', 'files', 'report_status', 'worktree', 'inject', 'readonly_query', 'manager', 'quick_back', 'ask_why'] }));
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
  wsend({ t: 'sup_send', text: '官网首页换成新的横幅，做好先给我看；另外查一下订单页加载慢' });
  const r = await waitFor(secUser, 'Awen 轮');
  const c = await call(r.roundId, 'create_task', { title: '首页换新横幅', goal: '首页用上新横幅并上线', text: '把首页横幅换成新的', project: '官网改版', intent: '官网首页换成新的横幅' });
  const c2 = await call(r.roundId, 'create_task', { title: '订单页加载慢', goal: '订单页 1 秒内打开', text: '查订单页为什么慢', project: '官网改版', intent: '查一下订单页加载慢' });
  if (!c.ok || !c2.ok) console.log('create_task', JSON.stringify({ c, c2 }));
  const s1 = (await waitFor((m) => m.t === 'run', '事项一')).sessionId, s2 = (await waitFor((m) => m.t === 'run', '事项二')).sessionId;
  // 1. Awen 挂的卡
  await call(r.roundId, 'ask_user', { taskId: c.data.taskId, kind: 'decision', title: '新横幅什么时候上线？', why: '你说做好先给你看。横幅已经做好，现在上线会和今晚的促销撞在一起，所以要你定时间。', options: ['现在上', '明早上'], effects: ['马上部署，今晚促销的访客看到的就是新横幅', '改动先放着，明天 9 点自动部署'], recommend: '明早上' });
  done(r.roundId);
  // 2. 执行 AI 自己问的：背景和后果默认摊开
  judge = () => ({ action: 'ask', question: '要不要加缓存', reason: '会改服务器配置' });
  report(s2, { status: 'needs_decision', text: '订单页慢是因为每次都重新算总数，要不要加缓存？', options: ['加缓存', '先不加'], brief: { recommend: '加缓存', context: '打开一次要 4 秒，其中 3 秒在算总数。', tradeoffs: ['打开约 1 秒；新订单最多晚 1 分钟才算进总数', '保持 4 秒，总数一直是准的'], why: '一分钟的延迟对看总数影响不大' } });
  // 3. 系统转来的（Awen 几次都没答上来）
  judge = () => ({});
  evt(s1, { kind: 'status', state: 'running' });
  evt(s1, { kind: 'awen_ask', id: 'phone', ask: 'act', title: '把测试手机插到电脑上', text: '要在真机上看横幅会不会被裁掉。', options: ['插好了'] });
  await wait(() => lastAsks()?.length === 2 && pendingOf(s2), 9000);
  await cmd('Runtime.enable');
  await cmd('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
  await cmd('Page.navigate', { url: `http://127.0.0.1:${port}/` });
  await sleep(800);
  await ev(`localStorage.setItem('rc_token', ${JSON.stringify(login.token)}); location.hash = '#/needs'; location.reload(); 1`);
  await sleep(2200);
  const text = (sel) => ev(`[...document.querySelectorAll('${sel}')].map((x) => x.textContent.replace(/\\s+/g, ' ')).join(' ## ')`);
  const ua = await text('.ua-item'), dc = await text(`[data-dcard="${s2}"]`);
  check(/新横幅什么时候上线？ *现在上 *明早上/.test(ua) && !/为什么找你|马上部署|你交代的/.test(ua), 'Awen 挂的：标题下面就是按钮', ua);
  check(/把测试手机插到电脑上.*Awen 没接上，原样转给你.*插好了/.test(ua), '系统转来的：说明和按钮都在', ua);
  check(/要不要加缓存.*推荐「加缓存」.*展开 *加缓存 *先不加/.test(dc) && !/保持 4 秒|你交代的/.test(dc), '执行 AI 问的：背景默认收着', dc);
  check(await ev(`!document.querySelector('.needs-page :is(.from-line, .qref, .ua-why, .ua-effects, .tg-line)')`), '12-23 加的显示都没有了');
  check(await ev(`document.documentElement.scrollWidth <= innerWidth`), '手机上没有横向溢出');
  const h = await ev('document.documentElement.scrollHeight');
  await cmd('Emulation.setDeviceMetricsOverride', { width: 390, height: Math.min(2400, Math.max(844, h + 200)), deviceScaleFactor: 2, mobile: true });
  await sleep(500);
  await shot('out/innerasks-phone.png');
  await ev(`document.querySelector('[data-dcard="${s2}"] .brief-sum').click(); 1`);
  await sleep(200);
  check(/打开一次要 4 秒.*最多晚 1 分钟.*保持 4 秒/.test(await text(`[data-dcard="${s2}"]`)), '点展开看得到背景和后果');
  await ev(`document.querySelector('[data-dcard="${s2}"] .brief-sum').click(); 1`);
  await cmd('Emulation.setDeviceMetricsOverride', { width: 1280, height: 1100, deviceScaleFactor: 1, mobile: false });
  await sleep(700);
  await shot('out/innerasks-desk.png');
  check(!errs.length, '页面没有报错', errs.join('\n'));
} catch (err) {
  bad++;
  console.log('✘ 异常', err.stack);
} finally {
  chrome.kill(); relay.kill(); agent.close(); web.close(); cdp.close();
  await sleep(500);
  for (const d of [data, prof]) fs.rmSync(d, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  console.log(`\n${ok} 通过，${bad} 失败`);
  process.exit(bad ? 1 : 0);
}
