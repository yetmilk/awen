// 真浏览器检查（本机 Chrome，无头，手机宽度）：服务器部署了新版本后，开着的页面一律不自动刷新，只在底部提示“Awen 有更新”，
// 用户点了“刷新”才刷新（回到同一页，没发的字带过去）。更多场景见 ui-noreload.mjs。用法（在仓库根目录）：node relay/test/ui-reload.mjs relay
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
const RELAY = process.argv[2];
const port = await new Promise((r) => { const s = net.createServer(); s.listen(0, () => { const p = s.address().port; s.close(() => r(p)); }); });
const data = fs.mkdtempSync(path.join(os.tmpdir(), 'ui-reload-'));
const vfile = path.join(data, 'VERSION');
let relay;
let log = '';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const start = async (commit) => {
  fs.writeFileSync(vfile, JSON.stringify({ commit, at: new Date().toISOString() }));
  relay = spawn('npx', ['tsx', 'src/server.ts'], { cwd: RELAY, env: { ...process.env, PORT: String(port), DATA_DIR: data, RELAY_SECRET: 'x'.repeat(40), RELAY_PASSWORD: 'pw123456', ERRAND_VERSION_FILE: vfile }, stdio: ['ignore', 'pipe', 'pipe'] });
  relay.stdout.on('data', (d) => (log += d));
  relay.stderr.on('data', (d) => (log += d));
  for (let i = 0; i < 100; i++) { try { await fetch(`http://127.0.0.1:${port}/api/version`); return; } catch { await sleep(200); } }
};
const stop = async () => { relay.kill(); await new Promise((r) => relay.once('exit', r)); };
let ok = 0, bad = 0;
const check = (cond, name, extra) => { if (cond) { ok++; console.log('✔', name); } else { bad++; console.log('✘', name, extra ?? ''); } };

await start('a'.repeat(40));
const login = await (await fetch(`http://127.0.0.1:${port}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: 'admin', password: 'pw123456' }) })).json();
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
const until = async (expr, ms = 15000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { if (await ev(expr).catch(() => false)) return true; await sleep(250); } return false; };
try {
  await cmd('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
  await cmd('Page.navigate', { url: `http://127.0.0.1:${port}/` });
  await sleep(800);
  await ev(`localStorage.setItem('rc_token', ${JSON.stringify(login.token)}); location.hash = '#/tasks'; location.reload(); 1`);
  check(await until(`S.relay?.commit === '${'a'.repeat(40)}'`), '页面拿到服务器版本');
  check(await ev(`PAGE_BUILD`) === 'a'.repeat(12), '页面知道自己是哪个版本（首页里的 app.js?v=）', await ev(`PAGE_BUILD`));
  await ev(`window.__marker = 1; 1`);

  // 1. 同一版本重启（重连）：不刷新
  await stop();
  await start('a'.repeat(40));
  await sleep(4000);
  check(await ev(`window.__marker === 1`), '服务器重启但版本没变：页面不刷新');

  // 2. 部署了新版本：不自动刷新（输入框空着也不刷），只提示；点了刷新才刷新，地址不变
  await stop();
  await start('b'.repeat(40));
  check(await until(`!!document.getElementById('reload-bar') && S.relay?.commit === '${'b'.repeat(40)}'`), '部署新版本后提示“有更新”');
  check(await ev(`window.__marker === 1`), '输入框空着也不自动刷新');
  check(/页面版本 aaaaaaaaaaaa，服务器是 bbbbbbbbbbbb（页面是旧的/.test(log), '服务器日志记下了旧页面连上来（以后能查手机上是哪个版本）');
  await ev(`document.querySelector('#reload-bar [data-reload]').click(); 1`);
  check(await until(`window.__marker === undefined && S.relay?.commit === '${'b'.repeat(40)}'`), '点了刷新：用上新代码');
  check(await ev(`location.hash === '#/tasks'`), '刷新后还在原来那一页');
  check(await ev(`PAGE_BUILD`) === 'b'.repeat(12), '刷新后页面是新版本');

  // 3. 输入框里有没发的字：不自动刷新，提示；点了刷新，字还在
  await ev(`location.hash = '#/new'; 1`);
  await sleep(1000);
  const typed = await ev(`(() => { const t = document.querySelector('textarea'); if (!t) return false; t.value = '还没发的话'; t.dispatchEvent(new Event('input', { bubbles: true })); window.__marker = 2; return true; })()`);
  check(typed, '找到输入框并输入');
  await stop();
  await start('c'.repeat(40));
  check(await until(`!!document.getElementById('reload-bar')`), '有没发的字：底部提示刷新');
  check(await ev(`window.__marker === 2 && document.querySelector('textarea').value === '还没发的话'`), '没有自动刷新，输入的字还在');
  const r = await cmd('Page.captureScreenshot', { format: 'png' });
  fs.mkdirSync('out', { recursive: true });
  fs.writeFileSync('out/reload-bar-mobile.png', Buffer.from(r.result.data, 'base64'));
  await ev(`document.querySelector('#reload-bar [data-reload]').click(); 1`);
  check(await until(`window.__marker === undefined && S.relay?.commit === '${'c'.repeat(40)}'`), '点了刷新：用上新代码');
  check(await until(`document.querySelector('textarea')?.value === '还没发的话'`), '刷新后输入框里的字还在');
} catch (err) { bad++; console.log('✘', err.message, log.slice(-1500)); }
console.log(`\n${ok} 通过，${bad} 失败`);
chrome.kill(); relay.kill();
fs.rmSync(data, { recursive: true, force: true });
process.exit(bad ? 1 : 0);
