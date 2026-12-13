// 部署新版本后网页不自动刷新：真浏览器（本机 Chrome，无头）。截图写到 out/noreload-*.png
// 用法（在仓库根目录）：node relay/test/ui-noreload.mjs relay（CHROME=Chrome 可执行文件路径，默认 macOS 的 Google Chrome）
// 测：服务器换版本重启后，开着的页面（输入框是空的也一样）不刷新，只弹“Awen 有更新”，“稍后”后同一版本不再弹；
//     协议太旧时提示“必须刷新”且不能关；点“刷新”才刷新，没发的字、滚动位置带过去；
//     刷新后历史里旧页面的记录不再用 history.back() 回去（那会整页加载）；返回键在首页让 App 退后台而不是 WebView 后退；
//     点通知（errandOpenUrl）在应用内跳转不整页加载。
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
const RELAY = process.argv[2];
const port = await new Promise((r) => { const s = net.createServer(); s.listen(0, () => { const p = s.address().port; s.close(() => r(p)); }); });
const data = fs.mkdtempSync(path.join(os.tmpdir(), 'e2e-data-'));
const verFile = path.join(data, 'VERSION');
const A = 'aaaaaaaaaaaa0000000000000000000000000000';
const B = 'bbbbbbbbbbbb0000000000000000000000000000';
const env = { ...process.env, PORT: String(port), DATA_DIR: data, ERRAND_VERSION_FILE: verFile, RELAY_SECRET: 'x'.repeat(40), RELAY_PASSWORD: 'pw123456' };
let log = '';
let relay;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const base = `http://127.0.0.1:${port}`;
const startRelay = async (commit) => {
  fs.writeFileSync(verFile, JSON.stringify({ commit, at: new Date().toISOString() }));
  relay = spawn('npx', ['tsx', 'src/server.ts'], { cwd: RELAY, env, stdio: ['ignore', 'pipe', 'pipe'] });
  relay.stdout.on('data', (d) => (log += d));
  relay.stderr.on('data', (d) => (log += d));
  for (let i = 0; i < 100; i++) {
    try { const v = await (await fetch(`${base}/api/version`)).json(); if (v.commit === commit) return; } catch {}
    await sleep(200);
  }
  throw new Error('relay 没起来');
};
const stopRelay = async () => { relay.kill(); await new Promise((r) => relay.once('exit', r)); };
let ok = 0, bad = 0;
const check = (cond, name, extra) => { if (cond) { ok++; console.log('✔', name); } else { bad++; console.log('✘', name, extra ?? ''); } };

const C = process.env.CHROME || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const dport = 9300 + Math.floor(Math.random() * 500);
const prof = fs.mkdtempSync(path.join(os.tmpdir(), 'chr-'));
let chrome;
try {
  await startRelay(A);
  const login = await (await fetch(`${base}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: 'admin', password: 'pw123456' }) })).json();

  chrome = spawn(C, ['--headless=new', `--remote-debugging-port=${dport}`, `--user-data-dir=${prof}`, '--no-first-run', 'about:blank'], { stdio: 'ignore' });
  let wsUrl;
  for (let i = 0; i < 50 && !wsUrl; i++) { try { const l = await (await fetch(`http://127.0.0.1:${dport}/json/list`)).json(); wsUrl = l.find((x) => x.type === 'page')?.webSocketDebuggerUrl; } catch {} await sleep(200); }
  const cdp = new WebSocket(wsUrl); await new Promise((r) => (cdp.onopen = r));
  let cid = 0; const pend = new Map();
  cdp.onmessage = (e) => { const m = JSON.parse(e.data); if (m.id && pend.has(m.id)) { pend.get(m.id)(m); pend.delete(m.id); } };
  const cmd = (method, params = {}) => new Promise((r) => { const id = ++cid; pend.set(id, r); cdp.send(JSON.stringify({ id, method, params })); });
  const ev = async (expr) => (await cmd('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true })).result?.result?.value;
  const shot = async (file) => { const r = await cmd('Page.captureScreenshot', { format: 'png' }); fs.writeFileSync(file, Buffer.from(r.result.data, 'base64')); };
  const bar = () => ev(`(() => { const b = document.getElementById('reload-bar'); return b ? { text: b.textContent.replace(/\\s+/g, ' ').trim(), must: b.classList.contains('must'), later: !!b.querySelector('[data-later]') } : null; })()`);
  await cmd('Page.enable');
  await cmd('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
  await cmd('Page.navigate', { url: `${base}/` });
  await sleep(800);
  await ev(`localStorage.setItem('rc_token', ${JSON.stringify(login.token)}); location.reload(); 1`);
  await sleep(2000);
  check((await ev(`PAGE_BUILD`)) === A.slice(0, 12), '页面知道自己的版本', await ev(`PAGE_BUILD`));
  check((await ev(`!!S.connected`)) === true, '连上服务器');

  // 输入框都是空的（以前这种情况会直接自动刷新）
  await ev(`window.__marker = 1; S.drafts['test'] = '没发的字'; [...document.querySelectorAll('textarea, input[type=text]')].forEach((el) => (el.value = '')); 1`);
  check(!(await bar()), '版本一样：没有更新提示');

  // ---------- 部署新版本：服务器换版本重启 ----------
  await stopRelay();
  await startRelay(B);
  let b = null;
  for (let i = 0; i < 60 && !b; i++) { await sleep(500); b = await bar(); }
  check((await ev(`window.__marker`)) === 1, '服务器换了版本：页面没有自动刷新（输入框是空的也不刷）');
  check(b && /网页有新内容/.test(b.text) && !b.must && b.later, '只弹“网页有新内容”，可以“稍后”', JSON.stringify(b));
  check((await ev(`S.relay.minClientProto`)) === 1, '服务器带上 minClientProto');
  await shot('out/noreload-bar.png');
  await ev(`document.querySelector('#reload-bar [data-later]').click(); 1`);
  check(!(await bar()), '点“稍后”提示收起');
  // 断线重连又收到同一个新版本：不再弹
  await ev(`S.ws.close(); 1`);
  await sleep(2500);
  check((await ev(`!!S.connected`)) === true && !(await bar()), '重连后同一个版本不再弹提示');
  check((await ev(`window.__marker`)) === 1, '重连后还是没刷新');

  // ---------- 协议不兼容：必须刷新 ----------
  await ev(`pageOutdated(${JSON.stringify(B.slice(0, 12))}, CLIENT_PROTO + 1); 1`);
  b = await bar();
  check(b && b.must && !b.later && /必须|太旧/.test(b.text) && /刷新/.test(b.text), '协议太旧：提示必须刷新、不能关', JSON.stringify(b));
  check((await ev(`window.__marker`)) === 1, '协议太旧也不偷偷刷新');
  await shot('out/noreload-must.png');

  // ---------- 历史：在应用内走两步 ----------
  await ev(`go('#/settings'); 1`);
  await sleep(300);
  check((await ev(`histN()`)) === 1, '应用内前进一步 histN=1');

  // ---------- 点“刷新”：带上没发的字 ----------
  await ev(`document.querySelector('#reload-bar [data-reload]').click(); 1`);
  await sleep(2500);
  check((await ev(`window.__marker`)) === undefined, '点“刷新”才刷新');
  check((await ev(`S.drafts['test']`)) === '没发的字', '刷新后没发的字还在');
  check((await ev(`location.hash`)) === '#/settings', '刷新后还在同一页');
  check((await ev(`PAGE_BUILD`)) === B.slice(0, 12) && !(await bar()), '刷新后是新版本、不再提示');
  check((await ev(`histN()`)) === 0 && (await ev(`history.state.n`)) === 0, '刷新后旧页面的历史记录不算（histN=0）');
  await ev(`window.__marker = 2; 1`);
  await ev(`goBack(); 1`);
  await sleep(600);
  check((await ev(`window.__marker`)) === 2 && (await ev(`location.hash`)) === '#/', '刷新后按返回：回到上一级，不整页加载', await ev(`location.hash`));
  check((await ev(`window.errandHandleBack()`)) === false, '首页按返回：网页说不处理（App 退到后台，不做 WebView 后退）');

  // ---------- 点通知：应用内跳转 ----------
  check((await ev(`window.errandOpenUrl(location.origin + '/#/settings')`)) === true, '同源通知地址由网页处理');
  await sleep(400);
  check((await ev(`window.__marker`)) === 2 && (await ev(`location.hash`)) === '#/settings' && (await ev(`histN()`)) === 1, '点通知：应用内跳转、不整页加载、可以返回');
  check((await ev(`window.errandHandleBack()`)) === true, '通知打开的页按返回：网页自己后退');
  await sleep(400);
  check((await ev(`window.__marker`)) === 2 && (await ev(`location.hash`)) === '#/', '返回到原来的页面、没有整页加载');
  check((await ev(`window.errandOpenUrl('https://example.com/#/x')`)) === false, '别的网站的地址不处理');
} catch (err) { bad++; console.log('✘', err.message, log.slice(-1500)); }
console.log(`\n${ok} 通过，${bad} 失败`);
chrome?.kill(); relay?.kill();
fs.rmSync(data, { recursive: true, force: true });
process.exit(bad ? 1 : 0);
