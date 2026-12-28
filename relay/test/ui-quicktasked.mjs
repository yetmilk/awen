// 真浏览器检查（本机 Chrome，无头）：快速查询只读查不完、系统自动转成事项接着查时的状态行（relay/public/quick.js，12-21 #395）。
// 真 relay + 假电脑端：查询说要开事项 → 自动转事项 → 状态行“已转事项继续查 · #编号”（能点）；刷新后从历史渲染一样；
// 事项查完一轮交回 Awen → 状态行变“查完了 · 转事项 #编号 · 共 用时”。手机竖屏和电脑宽屏各截图：out/quicktasked-*.png
// 用法（在仓库根目录）：node relay/test/ui-quicktasked.mjs relay（CHROME=Chrome 可执行文件路径，默认 macOS 的 Google Chrome）
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
const RELAY = process.argv[2];
const port = await new Promise((r) => { const s = net.createServer(); s.listen(0, () => { const p = s.address().port; s.close(() => r(p)); }); });
const data = fs.mkdtempSync(path.join(os.tmpdir(), 'e2e-data-'));
const env = { ...process.env, PORT: String(port), DATA_DIR: data, RELAY_SECRET: 'x'.repeat(40), RELAY_PASSWORD: 'pw123456', RELAY_AGENT_TOKEN: 'agtok-123456', SECRETARY_RELAY_DELAY_MS: '50', LEAD_BATCH_MS: '50', LEAD_BATCH_MAX_MS: '100', SUPERVISOR_AWAY_MS: '0' };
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
agent.send(JSON.stringify({ t: 'hello', machine: { id: 'mac', name: '家里Mac' }, projects: [{ id: 'p1', name: 'proj', path: '/tmp/proj', isGit: true }], running: [], features: ['lead', 'secretary', 'supervisor', 'files', 'report_status', 'worktree', 'readonly_query', 'quick_back'] }));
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

const C = process.env.CHROME || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const dport = 9300 + Math.floor(Math.random() * 500);
const prof = fs.mkdtempSync(path.join(os.tmpdir(), 'chr-'));
const chrome = spawn(C, ['--headless=new', `--remote-debugging-port=${dport}`, `--user-data-dir=${prof}`, '--no-first-run', 'about:blank'], { stdio: 'ignore' });
let wsUrl;
for (let i = 0; i < 50 && !wsUrl; i++) { try { const l = await (await fetch(`http://127.0.0.1:${dport}/json/list`)).json(); wsUrl = l.find((x) => x.type === 'page')?.webSocketDebuggerUrl; } catch {} await sleep(200); }
const cdp = new WebSocket(wsUrl); await new Promise((r) => (cdp.onopen = r));
let cid = 0; const pend = new Map();
cdp.onmessage = (e) => { const m = JSON.parse(e.data); if (m.id && pend.has(m.id)) { pend.get(m.id)(m); pend.delete(m.id); } };
const cmd = (method, params = {}) => new Promise((r) => { const id = ++cid; pend.set(id, r); cdp.send(JSON.stringify({ id, method, params })); });
const ev = async (expr) => (await cmd('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true })).result?.result?.value;
const shot = async (file) => { const r = await cmd('Page.captureScreenshot', { format: 'png' }); fs.writeFileSync(file, Buffer.from(r.result.data, 'base64')); };

const sev = (sid, event) => agent.send(JSON.stringify({ t: 'event', sessionId: sid, event }));
async function quick(text, q, say = '') {
  csend({ t: 'sup_send', text });
  const sec = await waitFor((m) => m.t === 'sup_run' && m.role === 'secretary' && m.trigger === 'user', 'Awen 用户轮');
  const r = await call(sec.roundId, 'quick_query', { question: q, project: 'proj' });
  agent.send(JSON.stringify({ t: 'sup_done', roundId: sec.roundId, ok: true, text: '' }));
  const run = await waitFor((m) => m.t === 'run', '只读工人 run');
  return run.sessionId;
}

const lines = () => ev(`JSON.stringify([...document.querySelectorAll('#timeline .qline')].map((h) => ({ line: h.querySelector(':scope > summary')?.textContent?.trim(), cls: h.className, spin: !!h.querySelector('.spinner'), stop: !!h.querySelector('.qline-stop'), href: h.querySelector('.qline-task')?.getAttribute('href') ?? '' })))`).then(JSON.parse);
const until = async (f, ms = 6000) => { const t0 = Date.now(); for (;;) { const v = await f(); if (v || Date.now() - t0 > ms) return v; await sleep(100); } };
const lastTasks = () => [...cmsgs].reverse().find((m) => m.t === 'tasks')?.tasks ?? [];
const secUser = (m) => m.t === 'sup_run' && m.role === 'secretary' && m.trigger === 'user';
try {
  csend({ t: 'sup_presence', present: true });
  await cmd('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
  await cmd('Page.navigate', { url: `http://127.0.0.1:${port}/` });
  await sleep(800);
  await ev(`localStorage.setItem('rc_token', ${JSON.stringify(login.token)}); location.hash = '#/'; location.reload(); 1`);
  await sleep(2000);

  // 1. 快查：只读办不了 → 系统自动转成事项接着查
  const Q = await quick('线上今天的报错多不多', '查线上服务器今天的报错条数（要 ssh 上去看日志）', '我去查一下。');
  sev(Q, { kind: 'status', state: 'running' });
  sev(Q, { kind: 'tool', id: 't1', name: 'Bash', input: { command: 'ssh prod tail -n 100 /var/log/app.log' } });
  await sleep(600);
  let L = await lines();
  check(L.length === 1 && /在「家里Mac」上查资料/.test(L[0].line) && L[0].spin, '在查：转圈计时', JSON.stringify(L));
  sev(Q, { kind: 'text', text: '【需要开事项】ssh 被只读模式拦了，要登录服务器才能看日志。\n已查到：本地没有日志副本。' });
  sev(Q, { kind: 'status', state: 'idle' });
  const work = (await waitFor((m) => m.t === 'run' && m.sessionId !== Q, '自动转成事项的执行会话')).sessionId;
  let T; for (let i = 0; i < 100 && !T; i++) { T = lastTasks().find((t) => t.sessionIds?.includes(work)); if (!T) await sleep(50); }
  check(!!T?.no, '自动开了事项（有编号）', JSON.stringify(T));
  L = await until(async () => { const x = await lines(); return /已转事项继续查/.test(x[0]?.line ?? '') && /#\d+/.test(x[0]?.line ?? '') ? x : null; }) ?? await lines();
  check(L[0]?.line === `已转事项继续查 · #${T.no}` && /q-tasked/.test(L[0].cls) && !L[0].spin && !L[0].stop, '状态行：已转事项继续查 · #编号（不说查过了，不转圈）', JSON.stringify(L));
  check(L[0]?.href === `#/t/${T.id}`, '编号能点进事项', L[0]?.href);
  await sleep(800);
  check(!agentMsgs.some(secUser), '半路转成事项：不叫醒 Awen'); // 12-23 聊天降噪：办完再交差
  await ev(`document.querySelector('#timeline').scrollTop = 1e6; 1`);
  await shot('out/quicktasked-phone-1.png');

  // 2. 刷新页面（从历史渲染）：还是“已转事项继续查”
  await ev(`location.reload(); 1`);
  await sleep(2500);
  L = await until(async () => { const x = await lines(); return /#\d+/.test(x[0]?.line ?? '') ? x : null; }) ?? await lines();
  check(L[0]?.line === `已转事项继续查 · #${T.no}`, '刷新后（从历史渲染）还是已转事项继续查', JSON.stringify(L));

  // 电脑宽屏
  await cmd('Emulation.setDeviceMetricsOverride', { width: 1280, height: 820, deviceScaleFactor: 1, mobile: false });
  await sleep(800);
  await ev(`document.querySelector('#timeline').scrollTop = 1e6; 1`);
  await sleep(300);
  L = await lines();
  check(L[0]?.line === `已转事项继续查 · #${T.no}`, '电脑宽屏：已转事项继续查', JSON.stringify(L));
  await shot('out/quicktasked-desktop-1.png');

  // 3. 事项查完一轮，结论交回 Awen：状态行变成“查完了 · 转事项 #编号 · 共 用时”（不用刷新）
  sev(work, { kind: 'status', state: 'running' });
  sev(work, { kind: 'text', text: '今天报错 12 条，都是超时。' });
  sev(work, { kind: 'report', status: 'done', text: '查清了：今天报错 12 条，都是上游超时', goalDone: true });
  sev(work, { kind: 'status', state: 'idle' });
  const r2 = await waitFor(secUser, '事项查完叫醒 Awen');
  L = await until(async () => { const x = await lines(); return /^查完了/.test(x[0]?.line ?? '') ? x : null; }) ?? await lines();
  check(new RegExp(`^查完了 · 转事项 #${T.no} · 共 \\d+ 秒$`).test(L[0]?.line ?? '') && /q-over/.test(L[0].cls), '事项查完：状态行变成“查完了 · 转事项 #编号 · 共 用时”', JSON.stringify(L));
  await call(r2.roundId, 'post_message', { title: '今天线上报错 12 条', detail: '都是上游超时，没有新类型的错误。' });
  done(r2.roundId);
  await sleep(800);
  // 4. 事项做完关掉了，她发的那条是交差：引用当初发起它的那句；还没做完时后台轮发的不自动引用（12-23）
  const q4 = await ev(`(() => { const m = [...document.querySelectorAll('#timeline .sup-msg')].find((x) => /报错 12 条/.test(x.textContent)); const b = m?.querySelector('.qref'); return b ? { who: b.querySelector('b')?.textContent, text: b.querySelector('span')?.textContent, seq: b.dataset.qseq } : null; })()`);
  check(/^你/.test(q4?.who ?? '') && q4?.text === '线上今天的报错多不多', '事项交差引用了当初发起它的那句', JSON.stringify(q4));
  await ev(`document.querySelector('#timeline').scrollTop = 1e6; 1`);
  await sleep(300);
  await shot('out/quicktasked-desktop-2.png');
  await cmd('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
  await ev(`location.reload(); 1`);
  await sleep(2500);
  await ev(`document.querySelector('#timeline').scrollTop = 1e6; 1`);
  await sleep(300);
  L = await lines();
  check(/^查完了 · 转事项 #\d+ · 共/.test(L[0]?.line ?? ''), '刷新后（手机）还是查完了', JSON.stringify(L));
  await shot('out/quicktasked-phone-2.png');
} catch (err) { bad++; console.log('✘', err.message); }
console.log(`\n${ok} 通过，${bad} 失败`);
chrome.kill(); relay.kill();
fs.rmSync(data, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
process.exit(bad ? 1 : 0);
