// 真浏览器测速（本机 Chrome，无头，CDP 限速模拟手机网络）：网页第一次打开、同版本再刷新、部署新版本后点“刷新”各要多久、下载多少。
// 网络按线上实测的手机连 VPS 情况限速（默认 27KB/s 下行、150ms 延迟，CPU 降速 4 倍）。
// 每一段报：首次有画面（FCP，白屏 / 卡住到这里结束）、脚本跑完（DOMContentLoaded）、收到数据画出界面（WebSocket 第一条 state）、下载字节数。
// 用法（在仓库根目录）：node relay/test/ui-reload-speed.mjs relay
//   CHROME=Chrome 可执行文件（默认按系统找）；KBPS=下行 KB/s；LAT=延迟毫秒；CPU=CPU 降速倍数；WAIT=出现“刷新”提示后等几秒再点（默认 40）
//   CHECK=1 时按新代码的目标检查（有启动画面、同版本刷新几乎不下载、点刷新后不再下载脚本样式），不满足就退出码 1
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';

const RELAY = path.resolve(process.argv[2] || 'relay');
const KBPS = Number(process.env.KBPS || 27);
const LAT = Number(process.env.LAT || 150);
const CPU = Number(process.env.CPU || 4);
const WAIT = Number(process.env.WAIT || 40);
const CHECK = process.env.CHECK === '1';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const freePort = () => new Promise((r) => { const s = net.createServer(); s.listen(0, () => { const p = s.address().port; s.close(() => r(p)); }); });

const port = await freePort();
const data = fs.mkdtempSync(path.join(os.tmpdir(), 'speed-data-'));
const verFile = path.join(data, 'VERSION');
const setVersion = (c) => fs.writeFileSync(verFile, JSON.stringify({ commit: c, version: '1.0.0', at: new Date().toISOString() }));
const env = { ...process.env, PORT: String(port), DATA_DIR: data, RELAY_SECRET: 'x'.repeat(40), RELAY_PASSWORD: 'pw123456', RELAY_AGENT_TOKEN: 'agtok-123456', ERRAND_VERSION_FILE: verFile };
const tsxCli = path.join(RELAY, 'node_modules', 'tsx', 'dist', 'cli.mjs');
let relay;
async function startRelay() {
  relay = spawn(process.execPath, [tsxCli, 'src/server.ts'], { cwd: RELAY, env, stdio: ['ignore', 'ignore', 'ignore'] });
  for (let i = 0; i < 150; i++) { try { await fetch(`http://127.0.0.1:${port}/api/version`); return; } catch { await sleep(200); } }
  throw new Error('relay 没起来');
}
async function stopRelay() {
  const p = relay;
  p.kill();
  await new Promise((r) => (p.exitCode !== null ? r() : p.once('exit', r)));
}

const A = 'a'.repeat(40), B = 'b'.repeat(40);
setVersion(A);
await startRelay();
const login = await (await fetch(`http://127.0.0.1:${port}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: 'admin', password: 'pw123456' }) })).json();

const C = process.env.CHROME || ['C:/Program Files/Google/Chrome/Application/chrome.exe', '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/usr/bin/google-chrome'].find((p) => fs.existsSync(p));
const dport = await freePort();
const prof = fs.mkdtempSync(path.join(os.tmpdir(), 'chr-'));
const chrome = spawn(C, ['--headless=new', `--remote-debugging-port=${dport}`, `--user-data-dir=${prof}`, '--no-first-run', '--window-size=390,844', 'about:blank'], { stdio: 'ignore' });
let wsUrl;
for (let i = 0; i < 50 && !wsUrl; i++) { try { const l = await (await fetch(`http://127.0.0.1:${dport}/json/list`)).json(); wsUrl = l.find((x) => x.type === 'page')?.webSocketDebuggerUrl; } catch {} await sleep(200); }
const cdp = new WebSocket(wsUrl);
await new Promise((r) => (cdp.onopen = r));
let cid = 0;
const pend = new Map();
let bytes = 0, reqs = 0, cached = 0;
const byUrl = new Map();
cdp.onmessage = (e) => {
  const m = JSON.parse(e.data);
  if (m.id && pend.has(m.id)) { pend.get(m.id)(m); pend.delete(m.id); }
  if (m.method === 'Network.requestWillBeSent') byUrl.set(m.params.requestId, m.params.request.url);
  if (m.method === 'Network.requestServedFromCache') cached++;
  if (m.method === 'Network.loadingFinished') {
    const u = byUrl.get(m.params.requestId) ?? '';
    if (u.startsWith('http')) { reqs++; bytes += m.params.encodedDataLength; }
  }
};
const cmd = (method, params = {}) => new Promise((r) => { const id = ++cid; pend.set(id, r); cdp.send(JSON.stringify({ id, method, params })); });
const ev = async (expr) => (await cmd('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true })).result?.result?.value;
const resetNet = () => { bytes = 0; reqs = 0; cached = 0; };

await cmd('Page.enable');
await cmd('Network.enable');
await cmd('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
// 记下第一条 state 到达的时间（相对页面开始加载）和首次绘制
await cmd('Page.addScriptToEvaluateOnNewDocument', { source: `(() => {
  const W = window.WebSocket;
  window.__stateAt = 0;
  window.WebSocket = class extends W { constructor(...a) { super(...a); this.addEventListener('message', (e) => { if (!window.__stateAt && String(e.data).startsWith('{"t":"state"')) window.__stateAt = performance.now(); }); } };
  window.__fcp = 0;
  try { new PerformanceObserver((l) => { for (const x of l.getEntries()) if (x.name === 'first-contentful-paint') window.__fcp = x.startTime; }).observe({ type: 'paint', buffered: true }); } catch {}
})();` });

// 先在不限速下登录（存令牌），再开始限速
await cmd('Page.navigate', { url: `http://127.0.0.1:${port}/` });
await sleep(1500);
await ev(`localStorage.setItem('rc_token', ${JSON.stringify(login.token)}); 1`);
await cmd('Page.navigate', { url: 'about:blank' });
await sleep(500);
await cmd('Network.clearBrowserCache');
await cmd('Network.emulateNetworkConditions', { offline: false, latency: LAT, downloadThroughput: KBPS * 1024, uploadThroughput: 20 * 1024 });
await cmd('Emulation.setCPUThrottlingRate', { rate: CPU });

/** 等页面收到 state 并画好，返回各时间点（毫秒，从导航开始算）。clickAt：点“刷新”的时刻（epoch ms），算上旧页面卸载的时间 */
async function measure(label, clickAt) {
  const t0 = Date.now();
  for (;;) {
    await sleep(200);
    const r = await ev(`(() => { const n = performance.getEntriesByType('navigation')[0]; return n && window.__stateAt && document.readyState === 'complete' ? { origin: performance.timeOrigin, fcp: window.__fcp, dcl: n.domContentLoadedEventEnd, state: window.__stateAt, boot: !!document.getElementById('boot'), view: document.getElementById('view')?.innerHTML.length || 0 } : null; })()`).catch(() => null);
    if (r && r.view > 0) {
      await sleep(1200); // 让剩下的请求（图标、首页数据）走完再数字节
      const pre = clickAt ? Math.max(0, r.origin - clickAt) : 0;
      const row = { label, unload: Math.round(pre), fcp: Math.round(pre + r.fcp), dcl: Math.round(pre + r.dcl), ready: Math.round(pre + r.state), kb: +(bytes / 1024).toFixed(1), reqs };
      console.log(`${label.padEnd(18)} 点击→新页面开始 ${String(row.unload).padStart(5)}ms | 首次有画面 ${String(row.fcp).padStart(6)}ms | 脚本跑完 ${String(row.dcl).padStart(6)}ms | 界面有数据 ${String(row.ready).padStart(6)}ms | 下载 ${String(row.kb).padStart(7)}KB / ${reqs} 个请求`);
      return row;
    }
    if (Date.now() - t0 > 240_000) {
      const dbg = await ev(`JSON.stringify({ rs: document.readyState, st: window.__stateAt, view: document.getElementById('view')?.innerHTML.slice(0, 200), url: location.href })`).catch((e) => String(e));
      throw new Error(`${label} 等了 4 分钟还没好：${dbg}`);
    }
  }
}

const results = {};
console.log(`限速：${KBPS}KB/s 下行、${LAT}ms 延迟、CPU 慢 ${CPU} 倍；地址 http://127.0.0.1:${port}/`);

// 1. 第一次打开（空缓存）
resetNet();
await cmd('Page.navigate', { url: `http://127.0.0.1:${port}/#/` });
results.cold = await measure('第一次打开');

// 2. 同一个版本再刷新（重新打开 App / 手动刷新）
resetNet();
let at = await ev('Date.now()');
await cmd('Page.reload', {});
results.warm = await measure('同版本刷新', at);

// 3. 部署了新版本：服务器重启成 B，页面出现“刷新”提示，等一会儿再点
await stopRelay();
setVersion(B);
await startRelay();
resetNet();
let shown = false;
for (let i = 0; i < 150 && !shown; i++) { await sleep(200); shown = await ev(`!!document.querySelector('#reload-bar [data-reload]')`); }
if (!shown) throw new Error('没出现“刷新”提示');
await sleep(WAIT * 1000);
const bgKb = +(bytes / 1024).toFixed(1);
console.log(`出现“刷新”提示后等 ${WAIT}s：后台下载了 ${bgKb}KB`);
resetNet();
at = await ev(`(() => { const t = Date.now(); document.querySelector('#reload-bar [data-reload]').click(); return t; })()`);
results.update = await measure('新版本点刷新', at);
results.update.bgKb = bgKb;

fs.writeFileSync(path.join(data, 'result.json'), JSON.stringify(results, null, 2));
console.log(JSON.stringify(results));
cdp.close();
chrome.kill();
await stopRelay();

if (CHECK) {
  let bad = 0;
  const check = (c, name, extra = '') => { console.log(c ? '✓' : '✗', name, extra); if (!c) bad++; };
  check(results.cold.fcp < results.cold.dcl, '第一次打开：脚本还在下载时已经有画面（启动画面，不是白屏）', `${results.cold.fcp} < ${results.cold.dcl}`);
  check(results.warm.kb < 20, '同版本刷新：几乎不下载（缓存 / 304）', `${results.warm.kb}KB`);
  check(results.update.kb < 20, '新版本点刷新：脚本样式已经在后台下载好，点了以后几乎不下载', `${results.update.kb}KB`);
  check(results.cold.kb < 300, '第一次打开：压缩后总下载不到 300KB', `${results.cold.kb}KB`);
  process.exit(bad ? 1 : 0);
}
