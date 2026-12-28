// 端到端：全新电脑第一次打开 Awen，全程在 Awen 里接上电脑（2026-12-22 有 Windows 用户卡在找 6 位数）。
// 真 Electron + 真 relay + 真网页，全部临时目录、随机端口（isolated.mjs）；系统确认框用 --inspect 换成自动点。
// 1. 首次打开：只有一个主窗口、看得见，就是登录页，不弹本机页；点 Dock / 重开也不弹
// 2. 备用：登录页“用 6 位数接这台电脑” → 本机页出数；收起再回来数字不变；过期、被拒自动换新
// 3. 登录页“我有邀请链接” → 粘贴 → 注册 → 点“接上这台电脑” → 上线；不弹本机页、工作目录自动选好（模拟 Windows 要选盘）、开机自启按勾选
// 用法：cd desktop-app && npm ci && npm run agent && node test/e2e-first-run.mjs
import { testRoot, launchDesktop } from './isolated.mjs';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const DESK = path.join(ROOT, 'desktop-app');
const OUT = path.join(ROOT, 'out');
const freePort = () => new Promise((r) => { const s = net.createServer(); s.listen(0, () => { const p = s.address().port; s.close(() => r(p)); }); });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let ok = 0, bad = 0;
const check = (c, n, x) => { c ? ok++ : bad++; console.log(c ? '✔' : '✘', n, c ? '' : x ?? ''); };
const waitFor = async (fn, what, ms = 20_000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { try { const v = await fn(); if (v) return v; } catch {} await sleep(200); } throw new Error('等不到：' + what); };

// 接活程序的本地通道是数据目录里的 socket 文件，路径不能超过 104 字符：Mac 默认的临时目录太长
if (process.platform !== 'win32') process.env.TMPDIR = '/tmp';
const tmp = testRoot();
const port = await freePort();
const B = `http://127.0.0.1:${port}`;
let relay;
async function startRelay() {
  relay = spawn(process.execPath, ['--import', 'tsx', 'src/server.ts'], {
    cwd: path.join(ROOT, 'relay'), stdio: 'ignore',
    env: { ...process.env, PORT: String(port), DATA_DIR: path.join(tmp, 'relay-data'), DESKTOP_RELEASE_DIR: path.join(tmp, 'desktop'), RELAY_SECRET: 'x'.repeat(40), RELAY_PASSWORD: 'pw123456' },
  });
  await waitFor(() => fetch(`${B}/api/version`).then((r) => r.ok), 'relay 启动', 40_000);
}
await startRelay();
const post = async (p, body, token) => (await fetch(B + p, { method: 'POST', headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: JSON.stringify(body ?? {}) })).json();
const admin = (await post('/api/login', { username: 'admin', password: 'pw123456' })).token;

const dport = await freePort();
const iport = await freePort();
const exe = path.join(DESK, 'node_modules', 'electron', 'dist', fs.readFileSync(path.join(DESK, 'node_modules', 'electron', 'path.txt'), 'utf8').trim());
const app = launchDesktop(tmp, exe, [`--inspect=127.0.0.1:${iport}`, DESK, `--remote-debugging-port=${dport}`], { stdio: 'ignore', env: { ...process.env, ERRAND_URL: `${B}/`, ERRAND_NO_APP_UPDATE: '1' } });

async function conn(url) {
  const ws = new WebSocket(url);
  await new Promise((r, j) => { ws.onopen = r; ws.onerror = () => j(new Error('连不上调试口')); });
  let id = 0; const pend = new Map();
  ws.onmessage = (e) => { const m = JSON.parse(e.data); pend.get(m.id)?.(m); pend.delete(m.id); };
  const cmd = (method, params = {}) => new Promise((r, j) => { const i = ++id; pend.set(i, r); ws.send(JSON.stringify({ id: i, method, params })); setTimeout(() => pend.delete(i) && j(new Error('超时 ' + method)), 10_000); });
  return { cmd, close: () => ws.close(), ev: async (x, extra) => { const m = await cmd('Runtime.evaluate', { expression: x, returnByValue: true, awaitPromise: true, ...extra }); if (m.result?.exceptionDetails) throw new Error(m.result.exceptionDetails.exception?.description); return m.result?.result?.value; } };
}
const json = async (p) => (await fetch(`http://127.0.0.1:${p}/json/list`)).json();
const pages = async () => (await json(dport)).filter((t) => t.type === 'page');
const localPage = async () => (await pages()).find((t) => t.url.includes('local.html'));
let L = null, W = null;
const attach = () => waitFor(async () => { const t = await localPage(); if (!t) return false; L?.close(); L = await conn(t.webSocketDebuggerUrl); return L.ev(`typeof go === 'function' && !!S`); }, '本机页', 40_000);
const code = () => waitFor(async () => { const t = (await L.ev(`document.querySelector('#p-pairing').hidden ? '' : document.querySelector('#code').textContent`)).replace(/\s/g, ''); return /^\d{6}$/.test(t) && t; }, '6 位数');
const shot = async (c, name) => { const r = await c.cmd('Page.captureScreenshot', { format: 'png' }); fs.mkdirSync(OUT, { recursive: true }); fs.writeFileSync(path.join(OUT, name), Buffer.from(r.result.data, 'base64')); };
const back = async () => { await L.ev(`setTimeout(() => document.querySelector('#embBack').click(), 30); 1`); await waitFor(async () => !(await localPage()), '收起本机页'); };
const has = (sel, what, ms) => waitFor(() => W.ev(`!!document.querySelector(${JSON.stringify(sel)})?.getClientRects().length`), what, ms);
const click = (sel) => W.ev(`document.querySelector(${JSON.stringify(sel)}).click(); 1`);
const fill = (sel, v) => W.ev(`document.querySelector(${JSON.stringify(sel)}).value = ${JSON.stringify(v)}; 1`);

try {
  const Main = await waitFor(async () => conn((await json(iport))[0].webSocketDebuggerUrl), '主进程调试口', 40_000);
  const main = (x) => Main.ev(`(() => { const { app, BrowserWindow, dialog } = process.mainModule.require('electron'); return ${x}; })()`);
  const wins = () => main(`BrowserWindow.getAllWindows().map((w) => ({ visible: w.isVisible() }))`);
  await waitFor(async () => { const t = (await pages()).find((x) => x.url.startsWith(B)); W?.close(); W = await conn(t.webSocketDebuggerUrl); return W.ev('!!window.errandDesktop'); }, '网页', 40_000);
  await has('#login-form', '登录页', 30_000);
  await sleep(2500);
  const w = await wins();
  check(w.length === 1 && w[0].visible, '首次打开：只有一个主窗口、看得见', JSON.stringify(w));
  check(!(await localPage()), '首次打开：就是登录页，不弹本机页');
  await has('.code-entry button', '“用 6 位数接”');
  check(true, '登录页有“用 6 位数接这台电脑”');
  await shot(W, 'first-run-1-login.png');
  await main(`app.emit('activate')`);
  await main(`app.emit('second-instance', {}, [], '')`);
  await sleep(800);
  check(!(await localPage()) && (await wins()).length === 1, '再点图标 / 重开：还是登录页');
  await main(`BrowserWindow.getAllWindows()[0].close()`);
  check(!(await wins())[0].visible, '点红叉：窗口藏起来');
  await main(`app.emit('activate')`);
  check((await wins())[0].visible, '再点图标：窗口回来');

  // ---- 备用：6 位数 ----
  await click('.code-entry button');
  await attach();
  const c1 = await code();
  check(!!c1, '点“用 6 位数接”：本机页出数');
  await back();
  await click('.code-entry button');
  await attach();
  check((await code()) === c1, '收起再回来：还是同一个数');
  relay.kill(); await sleep(500); await startRelay(); // 过期：relay 重启后旧的数不认了
  const c2 = await waitFor(async () => { const c = await code(); return c !== c1 && c; }, '自动换新');
  check(true, '数字过期：自动换新的');
  await post('/api/pair/reject', { code: c2 }, admin);
  await waitFor(async () => (await code()) !== c2, '拒绝后换新');
  check(true, '手机上点“不是我的”：换新的数');
  await back();

  // 接好以后登录页上残留的入口：不能再问“要不要干活”（点错会把接好的电脑停掉）
  const lf = path.join(tmp, 'userdata', 'local.json');
  const before = fs.existsSync(lf) ? fs.readFileSync(lf, 'utf8') : '{}';
  fs.writeFileSync(lf, JSON.stringify({ ...JSON.parse(before), mode: 'agent' }));
  await click('.code-entry button');
  await sleep(1000);
  check(!(await localPage()) && !(await W.ev(`!!document.querySelector('.code-entry')`)), '已经接上了再点“用 6 位数接”：只说接好了，入口收起');
  fs.writeFileSync(lf, before);

  // ---- 邀请链接注册 → 接上 ----
  const inv = await post('/api/admin/invites', {}, admin);
  const token = inv.token;
  check(!!token, '管理员生成邀请', JSON.stringify(inv));
  await click('.inv-open');
  await fill('.inv-in', 'https://example.com/hello');
  await click('.inv-form button[type=submit]');
  check(/认不出/.test(await W.ev(`document.querySelector('.inv-form .err-text').textContent`)), '粘错了有提示');
  await shot(W, 'first-run-2-invite.png');
  await fill('.inv-in', `加入 Awen：${B}/#/invite/${token} 7 天内有效`);
  await click('.inv-form button[type=submit]');
  await has('#invite-form', '注册页');
  check(true, '粘贴整段话也认得出，进入注册页');
  await fill('#username', 'xiaolin'); await fill('#password', 'pw12345678'); await fill('#password2', 'pw12345678');
  await click('#invite-form button[type=submit]');
  await has('[data-ph=pair]', '“接上这台电脑”', 30_000);
  check(!(await localPage()), '注册完就有“接上这台电脑”，没弹本机页');
  await sleep(1000);
  await shot(W, 'first-run-3-connect.png');
  // 模拟 Windows 新电脑：要选工作目录放哪个盘；确认框自动点“接上”、勾着开机自启
  await main(`(process.mainModule.require(${JSON.stringify(path.join(DESK, 'src', 'datadir.js'))}).needsAsk = ({ local = {} }) => !local.dataDirChosen, dialog.showMessageBox = async (_w, o) => { globalThis.__box = o; return { response: 0, checkboxChecked: o.checkboxChecked }; }, 1)`);
  await click('[data-ph=pair]');
  await waitFor(() => W.ev('S.machines.some((m) => m.online)'), '电脑上线', 40_000);
  check(true, '点一下：没选盘、没填数，电脑就在线了');
  const box = JSON.parse(await Main.ev('JSON.stringify(globalThis.__box)'));
  check(/xiaolin/.test(box.message) && /工作目录会放在/.test(box.detail) && box.checkboxLabel === '开机自动启动 Awen', '确认框写明账号、工作目录、开机自启', JSON.stringify(box));
  await sleep(3000);
  check(!(await localPage()), '接上后留在 Awen，不跳本机页');
  const local = JSON.parse(fs.readFileSync(path.join(tmp, 'userdata', 'local.json'), 'utf8'));
  check(local.mode === 'agent' && local.username === 'xiaolin' && local.dataDirChosen, '本机记下账号和工作目录', JSON.stringify(local));
  check(await W.ev(`errandDesktop.settingsInfo('xiaolin').then((i) => i.autostart)`), '按勾选打开了开机自启');
  await shot(W, 'first-run-4-connected.png');
} catch (err) { bad++; console.log('✘', err.message); if (W) await shot(W, 'first-run-fail.png').catch(() => {}); }
app.kill(); relay.kill();
console.log(`\n${ok} 通过，${bad} 失败`);
await sleep(4000);
fs.rmSync(tmp, { recursive: true, force: true });
process.exit(bad ? 1 : 0);
