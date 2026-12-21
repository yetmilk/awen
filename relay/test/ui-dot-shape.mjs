// 真浏览器检查（本机 Chrome，无头）：各处的圆点（状态点 / 未读点 / 在线点）都是正圆，不会被 flex 拉成细长椭圆。
// 起因：秘书正在回复时，电脑宽屏左栏“秘书”那一行右边的运行状态点 <span class="sdot st-run"> 被 `.side-link span { flex: 1 }` 拉成整行宽的绿色细条。
// 扫宽屏（左栏、秘书页、全部事项、事项页、工人页）和手机竖屏的同几页：所有 border-radius:50% 的小元素宽高要一致。
// 用法（在仓库根目录）：node relay/test/ui-dot-shape.mjs relay [截图后缀]（CHROME=Chrome 可执行文件路径）
import { spawn } from 'node:child_process';
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path'; import net from 'node:net';
const RELAY = process.argv[2]; const TAG = process.argv[3] || '';
const freePort = () => new Promise((r) => { const s = net.createServer(); s.listen(0, () => { const p = s.address().port; s.close(() => r(p)); }); });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const port = await freePort();
const data = fs.mkdtempSync(path.join(os.tmpdir(), 'ux-data-'));
const env = { ...process.env, PORT: String(port), DATA_DIR: data, RELAY_SECRET: 'x'.repeat(40), RELAY_PASSWORD: 'pw123456', RELAY_AGENT_TOKEN: 'agtok-123456', SECRETARY_RELAY_DELAY_MS: '50', LEAD_BATCH_MS: '50', LEAD_BATCH_MAX_MS: '100' };
const relay = spawn('npx', ['tsx', 'src/server.ts'], { cwd: RELAY, env, stdio: ['ignore', 'pipe', 'pipe'] });
let relayLog = ''; relay.stdout.on('data', (d) => (relayLog += d)); relay.stderr.on('data', (d) => (relayLog += d));
for (let i = 0; i < 150; i++) { try { await fetch(`http://127.0.0.1:${port}/api/version`); break; } catch { await sleep(200); } }
const FEATURES = ['secretary', 'supervisor', 'files', 'report_status', 'worktree', 'self_update'];
const agentMsgs = []; const replies = new Map(); let rq = 0;
const mac = new WebSocket(`ws://127.0.0.1:${port}/ws?role=agent&token=agtok-123456`);
mac.onmessage = (e) => {
  const m = JSON.parse(e.data); agentMsgs.push(m);
  if (m.t === 'sup_reply') replies.get(m.reqId)?.(m);
  else if (m.t === 'git' && m.op === 'info') mac.send(JSON.stringify({ t: 'reply', reqId: m.reqId, ok: true, data: { mode: 'worktree', dirty: 0, ahead: 0, gh: false } }));
  else if (m.reqId) mac.send(JSON.stringify({ t: 'reply', reqId: m.reqId, ok: true, data: {} }));
};
await new Promise((r) => (mac.onopen = r));
mac.send(JSON.stringify({ t: 'hello', machine: { id: 'mac', name: 'MacBook Pro' }, projects: [{ id: 'game', name: 'game', path: '/Users/me/code/game', isGit: true }], running: [], features: FEATURES, managed: 'launchd' }));
await sleep(300);
const agentWait = async (pred, what, ms = 8000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { const m = agentMsgs.find(pred); if (m) { agentMsgs.splice(agentMsgs.indexOf(m), 1); return m; } await sleep(30); } throw new Error('等不到 ' + what); };
const call = (roundId, tool, args) => new Promise((r) => { const reqId = `c${++rq}`; replies.set(reqId, r); mac.send(JSON.stringify({ t: 'sup_call', reqId, roundId, tool, args })); });
const login = await (await fetch(`http://127.0.0.1:${port}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: 'admin', password: 'pw123456' }) })).json();
const client = new WebSocket(`ws://127.0.0.1:${port}/ws?role=client&token=${login.token}`);
const cmsgs = []; client.onmessage = (e) => cmsgs.push(JSON.parse(e.data));
await new Promise((r) => (client.onopen = r)); await sleep(200);
const csend = (m) => client.send(JSON.stringify(m));
const creply = async (m) => { const reqId = `r${++rq}`; csend({ ...m, reqId }); for (let i = 0; i < 200; i++) { const x = cmsgs.find((y) => y.reqId === reqId); if (x) return x; await sleep(30); } throw new Error('无回复 ' + m.t); };
const aev = (sessionId, event) => mac.send(JSON.stringify({ t: 'event', sessionId, event }));
/** 开一个事项（新流程：绑一个执行会话），再按需要发几条执行会话的事件 */
const newTask = async (title, evs = []) => {
  const c = await creply({ t: 'task_create', title, text: title, projectId: 'mac/game', machineId: 'mac' });
  const id = c.data?.task?.id ?? c.task?.id;
  const r = await agentWait((m) => m.t === 'run', title);
  for (const e of evs) aev(r.sessionId, e);
  await sleep(150); return id;
};
const A = await newTask('登录页改版', [{ kind: 'status', state: 'running' }, { kind: 'report', status: 'needs_decision', text: '按钮用什么颜色？', options: ['黑色', '蓝色'] }, { kind: 'status', state: 'idle' }]);
await newTask('支付对接', [{ kind: 'status', state: 'running' }, { kind: 'report', status: 'in_progress', text: '支付回调写好了' }]);
await newTask('推送文案', [{ kind: 'status', state: 'running' }, { kind: 'report', status: 'done', goalDone: true, text: '改好了' }, { kind: 'status', state: 'idle' }]);
const mk = async (text) => (await creply({ t: 'create_session', projectId: 'mac/game', text })).data.session.id;
const w1 = await mk('改登录页样式'); aev(w1, { kind: 'status', state: 'running' });
const w2 = await mk('零散的活'); aev(w2, { kind: 'status', state: 'idle' });
// 秘书这一轮不结束：左栏“秘书”行显示运行状态点
csend({ t: 'sup_send', text: '看看进展' });
await agentWait((m) => m.t === 'sup_run' && m.role === 'secretary', 'Awen');
await sleep(300);

const dport = await freePort();
const prof = fs.mkdtempSync(path.join(os.tmpdir(), 'chr-'));
const chrome = spawn(process.env.CHROME || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', ['--headless=new', `--remote-debugging-port=${dport}`, `--user-data-dir=${prof}`, '--no-first-run', '--lang=zh-CN', 'about:blank'], { stdio: 'ignore' });
let wsUrl;
for (let i = 0; i < 50 && !wsUrl; i++) { try { const l = await (await fetch(`http://127.0.0.1:${dport}/json/list`)).json(); wsUrl = l.find((x) => x.type === 'page')?.webSocketDebuggerUrl; } catch {} await sleep(200); }
const cdp = new WebSocket(wsUrl); await new Promise((r) => (cdp.onopen = r));
let cid = 0; const pend = new Map(); const events = [];
cdp.onmessage = (e) => { const m = JSON.parse(e.data); if (m.id && pend.has(m.id)) { pend.get(m.id)(m); pend.delete(m.id); } else if (m.method) events.push(m); };
const cmd = (method, params = {}) => new Promise((r) => { const id = ++cid; pend.set(id, r); cdp.send(JSON.stringify({ id, method, params })); });
const ev = async (expr) => { const r = await cmd('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true }); return r.result?.result?.value; };
const shot = async (name, clip) => { const r = await cmd('Page.captureScreenshot', { format: 'png', ...(clip ? { clip: { ...clip, scale: 1 } } : {}) }); fs.mkdirSync('out', { recursive: true }); fs.writeFileSync(`out/${name}${TAG}.png`, Buffer.from(r.result.data, 'base64')); console.log('shot', `out/${name}${TAG}.png`); };
await cmd('Page.enable'); await cmd('Runtime.enable');
let ok = 0, bad = 0; const fails = [];
const check = (c, msg, extra = '') => { if (c) { ok++; console.log('✓', msg); } else { bad++; fails.push(msg); console.log('✗', msg, extra); } };
// 找所有看得见的“圆点”：border-radius 50% 且较短边 ≤ 14px，宽高差 > 1px 就是变形
const SCAN = `(() => [...document.querySelectorAll('body *')].filter(e => { const cs = getComputedStyle(e); if (cs.display === 'none' || cs.visibility === 'hidden') return false; if (!/^50%|^9999px|^999px|^50px/.test(cs.borderTopLeftRadius) && cs.borderTopLeftRadius !== '50%') return false; const b = e.getBoundingClientRect(); if (!b.width || !b.height) return false; const s = Math.min(b.width, b.height); return s <= 14 && Math.abs(b.width - b.height) > 1 && cs.borderTopLeftRadius === '50%'; }).map(e => (e.className?.baseVal ?? e.className) + ' ' + Math.round(e.getBoundingClientRect().width) + 'x' + Math.round(e.getBoundingClientRect().height) + ' in ' + (e.parentElement?.className || e.parentElement?.tagName)))()`;
const pages = ['#/', '#/tasks', `#/t/${A}`, `#/s/${w1}`, '#/w', '#/settings'];
const load = async (hash) => { await cmd('Page.navigate', { url: `http://127.0.0.1:${port}/` }); await sleep(400); await ev(`localStorage.setItem('rc_token', ${JSON.stringify(login.token)}); localStorage.setItem('rc_side_workers','1'); 1`); await cmd('Page.navigate', { url: `http://127.0.0.1:${port}/${hash}` }); await sleep(300); await cmd('Page.reload', { ignoreCache: true }); await sleep(2500); };
for (const [label, metrics] of [['宽屏', { width: 1280, height: 800, deviceScaleFactor: 2, mobile: false }], ['手机', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true }]]) {
  await cmd('Emulation.setDeviceMetricsOverride', metrics);
  await load('#/');
  if (label === '宽屏') {
    const d = await ev(`(() => { const e = document.querySelector('.side-nav .side-link .sdot'); if (!e) return null; const b = e.getBoundingClientRect(); return [Math.round(b.width), Math.round(b.height)]; })()`);
    check(d && d[0] === 8 && d[1] === 8, '宽屏左栏“Awen”行的运行状态点是 8×8 圆点', JSON.stringify(d));
    await shot('dot-shape-side', { x: 0, y: 0, width: 300, height: 260 });
  }
  for (const h of pages) {
    if (h !== '#/') { await ev(`location.hash = ${JSON.stringify(h)}; 1`); await sleep(1000); }
    const badDots = await ev(SCAN);
    check(badDots && !badDots.length, `${label} ${h}：圆点都没变形`, JSON.stringify(badDots));
  }
}
const errs = events.filter((e) => e.method === 'Runtime.exceptionThrown').map((e) => e.params.exceptionDetails.exception?.description?.slice(0, 200));
check(!errs.length, '没有脚本报错', JSON.stringify(errs));
console.log(`\n${ok} 通过，${bad} 失败`);
if (bad) console.log('失败：', fails);
try { cdp.close(); } catch {}
chrome.kill(); relay.kill(); try { mac.close(); } catch {}
fs.rmSync(data, { recursive: true, force: true });
process.exit(bad ? 1 : 0);
