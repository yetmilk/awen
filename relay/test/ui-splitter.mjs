// 真浏览器检查（本机 Chrome，无头）：电脑端左右分栏之间的分隔线能拖动调宽（public/splitter.js）
// - 左栏 | 主区：鼠标拖动实时变宽、范围 200–480、刷新后保持、双击恢复默认 264、方向键微调；左栏事项标题显示更多字
// - 主区 | 右侧分栏（事项和工人）：拖过分栏里的 iframe 也不丢事件，刷新保持；“变宽”按钮清掉拖出来的宽度
// - 主区 | 右栏（工人的改动 / 文件）、右栏“文件”里 文件树 | 文件内容：各自记各自的宽度
// - 手机宽度不显示分隔线
// 截图写到 out/splitter-*.png
// 用法（在仓库根目录）：node relay/test/ui-splitter.mjs relay（CHROME=Chrome 可执行文件路径，默认 macOS 的 Google Chrome）
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
const RELAY = process.argv[2] || 'relay';
const port = await new Promise((r) => { const s = net.createServer(); s.listen(0, () => { const p = s.address().port; s.close(() => r(p)); }); });
const data = fs.mkdtempSync(path.join(os.tmpdir(), 'e2e-data-'));
const env = { ...process.env, PORT: String(port), DATA_DIR: data, RELAY_SECRET: 'x'.repeat(40), RELAY_PASSWORD: 'pw123456', RELAY_AGENT_TOKEN: 'agtok-123456', SECRETARY_RELAY_DELAY_MS: '50', LEAD_BATCH_MS: '50', LEAD_BATCH_MAX_MS: '100' };
const relay = spawn('npx', ['tsx', 'src/server.ts'], { cwd: RELAY, env, stdio: ['ignore', 'pipe', 'pipe'], detached: true });
let log = '';
relay.stdout.on('data', (d) => (log += d));
relay.stderr.on('data', (d) => (log += d));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let ok = 0, bad = 0;
const check = (cond, name, extra) => { if (cond) { ok++; console.log('✔', name); } else { bad++; console.log('✘', name, extra ?? ''); } };
for (let i = 0; i < 100; i++) { try { await fetch(`http://127.0.0.1:${port}/api/version`); break; } catch { await sleep(200); } }
fs.mkdirSync('out', { recursive: true });

const FEATURES = ['lead', 'secretary', 'supervisor', 'files', 'report_status', 'worktree'];
const agentMsgs = [];
const a = new WebSocket(`ws://127.0.0.1:${port}/ws?role=agent&token=agtok-123456`);
a.onmessage = (e) => {
  const m = JSON.parse(e.data);
  agentMsgs.push(m);
  if (m.reqId && m.t !== 'sup_run') a.send(JSON.stringify({ t: 'reply', reqId: m.reqId, ok: true, data: {} }));
};
await new Promise((r) => (a.onopen = r));
a.send(JSON.stringify({ t: 'hello', machine: { id: 'mac', name: '家里Mac' }, projects: [{ id: 'game', name: 'game', path: '/tmp/game', isGit: true }], running: [], features: FEATURES }));
await sleep(300);
const waitFor = async (pred, what, ms = 5000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { const m = agentMsgs.find(pred); if (m) { agentMsgs.splice(agentMsgs.indexOf(m), 1); return m; } await sleep(30); } throw new Error('等不到 ' + what + '\n' + log.slice(-2000)); };
const ev = (sessionId, event) => a.send(JSON.stringify({ t: 'event', sessionId, event }));

const login = await (await fetch(`http://127.0.0.1:${port}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: 'admin', password: 'pw123456' }) })).json();
const client = new WebSocket(`ws://127.0.0.1:${port}/ws?role=client&token=${login.token}`);
const cmsgs = [];
client.onmessage = (e) => cmsgs.push(JSON.parse(e.data));
await new Promise((r) => (client.onopen = r));
await sleep(200);
const csend = (m) => client.send(JSON.stringify(m));
let rq = 0;
const creply = async (m) => { const reqId = `r${++rq}`; csend({ ...m, reqId }); for (let i = 0; i < 100; i++) { const x = cmsgs.find((y) => y.reqId === reqId); if (x) return x; await sleep(30); } throw new Error('网页请求没回复 ' + m.t); };

const C = process.env.CHROME || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const dport = await new Promise((r) => { const s = net.createServer(); s.listen(0, () => { const p = s.address().port; s.close(() => r(p)); }); });
const prof = fs.mkdtempSync(path.join(os.tmpdir(), 'chr-'));
const chrome = spawn(C, ['--headless=new', `--remote-debugging-port=${dport}`, `--user-data-dir=${prof}`, '--no-first-run', '--lang=zh-CN', 'about:blank'], { stdio: 'ignore' });
let wsUrl;
for (let i = 0; i < 50 && !wsUrl; i++) { try { const l = await (await fetch(`http://127.0.0.1:${dport}/json/list`)).json(); wsUrl = l.find((x) => x.type === 'page')?.webSocketDebuggerUrl; } catch {} await sleep(200); }
const cdp = new WebSocket(wsUrl); await new Promise((r) => (cdp.onopen = r));
let cid = 0; const pend = new Map(); const errors = [];
cdp.onmessage = (e) => {
  const m = JSON.parse(e.data);
  if (m.id && pend.has(m.id)) { pend.get(m.id)(m); pend.delete(m.id); }
  if (m.method === 'Runtime.exceptionThrown') errors.push(m.params.exceptionDetails.exception?.description ?? m.params.exceptionDetails.text);
};
const cmd = (method, params = {}) => new Promise((r) => { const id = ++cid; pend.set(id, r); cdp.send(JSON.stringify({ id, method, params })); });
const js = async (expr) => (await cmd('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true })).result?.result?.value;
const shot = async (file) => { const r = await cmd('Page.captureScreenshot', { format: 'png' }); fs.writeFileSync(file, Buffer.from(r.result.data, 'base64')); };
const until = async (expr, ms = 6000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { if (await js(expr)) return true; await sleep(80); } return false; };
// 分栏里那份的 document
const F = `document.querySelector('#tpanel iframe').contentDocument`;
const FW = `document.querySelector('#tpanel iframe').contentWindow`;

try {
  await cmd('Runtime.enable');
  const c = await creply({ t: 'task_create', title: '做存储改造：保留期和清理策略统一调整，旧数据迁移到新表', lead: true, text: '做存储改造' });
  const A = c.data?.task?.id ?? c.task?.id;
  const r = await waitFor((m) => m.t === 'sup_run' && m.role === 'lead' && m.taskId === A, '第一轮');
  a.send(JSON.stringify({ t: 'sup_done', roundId: r.roundId, ok: true, text: '' }));
  const W1 = (await creply({ t: 'create_session', projectId: 'mac/game', text: '改存储', taskId: A })).data.session.id;
  const loose = (await creply({ t: 'create_session', projectId: 'mac/game', text: '不属于事项的会话' })).data.session.id;
  await sleep(300);

  await cmd('Emulation.setDeviceMetricsOverride', { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false });
  await cmd('Page.navigate', { url: `http://127.0.0.1:${port}/` });
  await sleep(600);
  await js(`localStorage.clear(); localStorage.setItem('rc_token', ${JSON.stringify(login.token)}); location.hash = '#/'; location.reload(); 1`);
  check(await until(`!!document.querySelector('#side .side-t')`), '电脑：左栏有事项');
  const W = (sel) => js(`Math.round(document.querySelector('${sel}').getBoundingClientRect().width)`);
  const hx = (name) => js(`(() => { const h = document.querySelector('.splitter[data-split="${name}"]'); const r = h.getBoundingClientRect(); return getComputedStyle(h).display === 'none' ? null : Math.round(r.left); })()`);
  const mouse = (type, x, y, extra = {}) => cmd('Input.dispatchMouseEvent', { type, x, y, button: 'left', buttons: type === 'mouseReleased' ? 0 : 1, clickCount: 1, ...extra });
  const drag = async (x0, x1, y = 400) => {
    await cmd('Input.dispatchMouseEvent', { type: 'mouseMoved', x: x0, y, buttons: 0 });
    await mouse('mousePressed', x0, y);
    for (let i = 1; i <= 8; i++) { await mouse('mouseMoved', x0 + ((x1 - x0) * i) / 8, y); await sleep(15); }
    await mouse('mouseReleased', x1, y);
    await sleep(150);
  };
  const titleClipped = `(() => { const t = document.querySelector('#side .side-t .side-st, #side .side-t span:last-child'); const el = [...document.querySelectorAll('#side .side-t *')].find((e) => getComputedStyle(e).textOverflow === 'ellipsis') ?? t; return el ? el.scrollWidth - el.clientWidth : -1; })()`;

  // ---- 左栏 ----
  check((await W('#side')) === 264, '左栏默认 264', await W('#side'));
  const x0 = await hx('side');
  check(Math.abs(x0 - 264) <= 1, '分隔线在左栏右边', x0);
  check(await js(`getComputedStyle(document.querySelector('.splitter[data-split="side"]'), '::before').cursor === 'col-resize'`), '分隔线上是 col-resize 光标');
  check(await js(`(() => { const h = document.querySelector('.splitter[data-split="side"]'); return h.getAttribute('role') === 'separator' && h.tabIndex === 0; })()`), '分隔线可聚焦（role=separator）');
  const clip0 = await js(titleClipped);
  await shot('out/splitter-side-default.png');
  await drag(x0, x0 + 140);
  check((await W('#side')) === 404, '往右拖 140：左栏 404', await W('#side'));
  check((await js(`localStorage.getItem('rc_w_side')`)) === '404', '宽度存进 localStorage');
  check(!(await js(`document.body.classList.contains('splitting')`)), '拖完去掉拖动状态');
  const clip1 = await js(titleClipped);
  check(clip1 < clip0, '左栏变宽后事项标题露出更多字', `${clip0} → ${clip1}`);
  await cmd('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 800, y: 400, buttons: 0 });
  await sleep(200);
  check(await js(`getComputedStyle(document.querySelector('.splitter[data-split="side"]'), '::after').backgroundColor === 'rgba(0, 0, 0, 0)'`), '拖完鼠标移开：分隔线不再高亮', await js(`getComputedStyle(document.querySelector('.splitter[data-split="side"]'), '::after').backgroundColor`));
  await shot('out/splitter-side-wide.png');
  await cmd('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 404, y: 400, buttons: 0 });
  await sleep(250);
  check(await js(`getComputedStyle(document.querySelector('.splitter[data-split="side"]'), '::after').backgroundColor !== 'rgba(0, 0, 0, 0)'`), '鼠标移到分隔线上：细线高亮');
  await shot('out/splitter-side-hover.png');
  await drag(404, 900);
  check((await W('#side')) === 480, '最宽 480', await W('#side'));
  await drag(480, 20);
  check((await W('#side')) === 200, '最窄 200', await W('#side'));
  await drag(200, 380);
  await js('location.reload(); 1');
  check(await until(`!!document.querySelector('#side .side-t')`), '刷新后');
  check((await W('#side')) === 380, '刷新后左栏宽度保持 380', await W('#side'));
  // 键盘
  await js(`document.querySelector('.splitter[data-split="side"]').focus(); 1`);
  await cmd('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: 'ArrowRight', code: 'ArrowRight', windowsVirtualKeyCode: 39 });
  await cmd('Input.dispatchKeyEvent', { type: 'keyUp', key: 'ArrowRight', code: 'ArrowRight', windowsVirtualKeyCode: 39 });
  await sleep(50);
  check((await W('#side')) === 396, '方向键 → 加 16', await W('#side'));
  await cmd('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: 'ArrowLeft', code: 'ArrowLeft', windowsVirtualKeyCode: 37 });
  await sleep(50);
  check((await W('#side')) === 380, '方向键 ← 减 16', await W('#side'));
  check((await js(`document.querySelector('.splitter[data-split="side"]').getAttribute('aria-valuenow')`)) === '380', 'aria-valuenow 跟着变');
  // 双击恢复默认
  const xs = await hx('side');
  await cmd('Input.dispatchMouseEvent', { type: 'mousePressed', x: xs, y: 400, button: 'left', buttons: 1, clickCount: 1 });
  await cmd('Input.dispatchMouseEvent', { type: 'mouseReleased', x: xs, y: 400, button: 'left', buttons: 0, clickCount: 1 });
  await cmd('Input.dispatchMouseEvent', { type: 'mousePressed', x: xs, y: 400, button: 'left', buttons: 1, clickCount: 2 });
  await cmd('Input.dispatchMouseEvent', { type: 'mouseReleased', x: xs, y: 400, button: 'left', buttons: 0, clickCount: 2 });
  await sleep(150);
  check((await W('#side')) === 264 && (await js(`localStorage.getItem('rc_w_side')`)) === null, '双击分隔线恢复默认 264', await W('#side'));
  await drag(264, 360);

  // ---- 右侧分栏（事项） ----
  await js(`document.querySelector('#side a.side-t[href="#/t/${A}"]').click(); 1`);
  check(await until(`document.body.classList.contains('has-panel') && !!${F}?.querySelector('.task-page')`, 8000), '打开右侧分栏');
  await sleep(400);
  const tp0 = await W('#tpanel');
  const xt = await hx('tp');
  check(xt != null && Math.abs(xt - (1280 - tp0)) <= 1, '分栏左边有分隔线', `${xt} ${tp0}`);
  // 拖动经过 iframe 上方：指针捕获，不丢
  await drag(xt, xt + 120);
  check(Math.abs((await W('#tpanel')) - (tp0 - 120)) <= 1, '往右拖（经过分栏 iframe）：分栏变窄 120', `${tp0} → ${await W('#tpanel')}`);
  const tpSaved = await js(`localStorage.getItem('rc_w_tp')`);
  await drag(xt + 120, 0);
  check((await W('#view')) >= 360, '往左拖到底：主区至少留 360', await W('#view'));
  await drag(await hx('tp'), 1280 - 500);
  check(Math.abs((await W('#tpanel')) - 500) <= 1, '分栏拖到 500', await W('#tpanel'));
  await shot('out/splitter-panel.png');
  await js('location.reload(); 1');
  check(await until(`document.body.classList.contains('has-panel') && !!document.querySelector('#side .side-t')`, 8000), '刷新后分栏还开着');
  await sleep(300);
  check(Math.abs((await W('#tpanel')) - 500) <= 1 && (await W('#side')) === 360, '刷新后分栏 500、左栏 360 都保持（各记各的）', `${await W('#tpanel')} ${await W('#side')} ${tpSaved}`);
  await js(`document.querySelector('#tpanel [data-tp="wide"]').click(); 1`);
  await sleep(200);
  check((await js(`localStorage.getItem('rc_w_tp')`)) === null && (await js(`document.body.classList.contains('tp-wide')`)), '点“变宽”：清掉拖出来的宽度，按变宽来');
  await js(`document.querySelector('#tpanel [data-tp="close"]').click(); 1`);
  check(await until(`!document.body.classList.contains('has-panel')`), '关分栏');
  check((await hx('tp')) === null, '分栏关了，它的分隔线也不显示');

  // ---- 右栏（工人的文件） ----
  await js(`localStorage.setItem('rc_rail_open', '1'); localStorage.setItem('rc_rail_tab', 'files'); location.hash = '#/s/${loose}'; location.reload(); 1`);
  check(await until(`document.body.classList.contains('rail-open') && !!document.querySelector('#rail .files-panel')`, 8000), '工人会话：右栏开着“文件”');
  await sleep(500);
  const r0 = await W('#rail');
  const xr = await hx('rail');
  check(xr != null && Math.abs(xr - (1280 - r0)) <= 1, '右栏左边有分隔线', `${xr} ${r0}`);
  await drag(xr, xr - 100);
  check(Math.abs((await W('#rail')) - (r0 + 100)) <= 1, '右栏往左拖 100：变宽', `${r0} → ${await W('#rail')}`);
  const hasFt = await js(`!!document.querySelector('#rail .files-panel .ft')`);
  if (hasFt) {
    const f0 = await W('#rail .ft');
    const xf = await hx('ftree');
    check(xf != null, '文件树和文件内容之间有分隔线');
    await drag(xf, xf + 80);
    check(Math.abs((await W('#rail .ft')) - (f0 + 80)) <= 1, '文件树往右拖 80：变宽', `${f0} → ${await W('#rail .ft')}`);
  } else check(false, '右栏文件面板没画出文件树');
  await shot('out/splitter-rail.png');
  const rw = await W('#rail'), fw = hasFt ? await W('#rail .ft') : 0;
  await js('location.reload(); 1');
  check(await until(`document.body.classList.contains('rail-open') && !!document.querySelector('#rail .files-panel .ft')`, 8000), '刷新后右栏还开着');
  await sleep(300);
  check(Math.abs((await W('#rail')) - rw) <= 1 && Math.abs((await W('#rail .ft')) - fw) <= 1, '刷新后右栏、文件树宽度都保持', `${await W('#rail')} ${rw} ${await W('#rail .ft')} ${fw}`);

  // ---- 窗口变小：主区不被挤没 ----
  await cmd('Emulation.setDeviceMetricsOverride', { width: 1100, height: 800, deviceScaleFactor: 1, mobile: false });
  await sleep(300);
  check((await W('#view')) >= 300, '窗口变窄到 1100：主区还留得住', await W('#view'));

  // ---- 手机 ----
  await cmd('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
  await sleep(400);
  check(await js(`[...document.querySelectorAll('.splitter')].every((h) => getComputedStyle(h).display === 'none')`), '手机宽度：分隔线都不显示');
  await sleep(300);
  check(errors.length === 0, '页面没有报错', errors.join('\n'));
} catch (err) { bad++; console.log('✘', err.message); }
console.log(`\n${ok} 通过，${bad} 失败`);
chrome.kill();
try { process.kill(-relay.pid); } catch { relay.kill(); }
fs.rmSync(data, { recursive: true, force: true });
process.exit(bad ? 1 : 0);
