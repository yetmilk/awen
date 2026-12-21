// 真浏览器检查（本机 Chrome，无头，电脑宽度）：右侧分栏开着事项时（方案 D，分栏里是同一个网页再开一份 iframe），
// 服务器部署了新版本，整个页面只出一条“网页有新内容，刷新就能用上”（挂在最外层，分栏里那份不再各挂一条）；
// 点“稍后”后两边都不再弹；点“刷新”整页刷新，分栏还开着，分栏里没发的字也带过去。
// 截图写到 out/reload-panel-*.png
// 用法（在仓库根目录）：node relay/test/ui-reload-panel.mjs relay（CHROME=Chrome 可执行文件路径，默认 macOS 的 Google Chrome）
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
const RELAY = process.argv[2] || 'relay';
const freePort = () => new Promise((r) => { const s = net.createServer(); s.listen(0, () => { const p = s.address().port; s.close(() => r(p)); }); });
const port = await freePort();
const data = fs.mkdtempSync(path.join(os.tmpdir(), 'ui-reload-panel-'));
const vfile = path.join(data, 'VERSION');
let relay;
let log = '';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const start = async (commit) => {
  fs.writeFileSync(vfile, JSON.stringify({ commit, at: new Date().toISOString() }));
  relay = spawn('npx', ['tsx', 'src/server.ts'], { cwd: RELAY, env: { ...process.env, PORT: String(port), DATA_DIR: data, RELAY_SECRET: 'x'.repeat(40), RELAY_PASSWORD: 'pw123456', RELAY_AGENT_TOKEN: 'agtok-123456', ERRAND_VERSION_FILE: vfile }, stdio: ['ignore', 'pipe', 'pipe'] });
  relay.stdout.on('data', (d) => (log += d));
  relay.stderr.on('data', (d) => (log += d));
  for (let i = 0; i < 100; i++) { try { await fetch(`http://127.0.0.1:${port}/api/version`); return; } catch { await sleep(200); } }
};
const stop = async () => { relay.kill(); await new Promise((r) => relay.once('exit', r)); };
let ok = 0, bad = 0;
const check = (cond, name, extra) => { if (cond) { ok++; console.log('✔', name); } else { bad++; console.log('✘', name, extra ?? ''); } };
fs.mkdirSync('out', { recursive: true });

await start('a'.repeat(40));
const login = await (await fetch(`http://127.0.0.1:${port}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: 'admin', password: 'pw123456' }) })).json();
// 建一个事项（网页客户端的 WebSocket）
const client = new WebSocket(`ws://127.0.0.1:${port}/ws?role=client&token=${login.token}`);
const cmsgs = [];
client.onmessage = (e) => cmsgs.push(JSON.parse(e.data));
await new Promise((r) => (client.onopen = r));
const creply = async (m) => { const reqId = `r${Math.random()}`; client.send(JSON.stringify({ ...m, reqId })); for (let i = 0; i < 100; i++) { const x = cmsgs.find((y) => y.reqId === reqId); if (x) return x; await sleep(30); } throw new Error('网页请求没回复 ' + m.t); };
const c = await creply({ t: 'task_create', title: '做登录页', text: '做登录页' });
const A = c.data?.task?.id ?? c.task?.id;
client.close();

const C = process.env.CHROME || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const dport = await freePort();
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
const until = async (expr, ms = 15000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { if (await js(expr).catch(() => false)) return true; await sleep(150); } return false; };
const shot = async (file) => { const r = await cmd('Page.captureScreenshot', { format: 'png' }); fs.writeFileSync(file, Buffer.from(r.result.data, 'base64')); };
const F = `document.querySelector('#tpanel iframe')?.contentDocument`;
// 外面 + 分栏里一共几条刷新提示
const bars = `(document.querySelectorAll('.reload-bar').length + (${F}?.querySelectorAll('.reload-bar').length ?? 0))`;

try {
  await cmd('Runtime.enable');
  await cmd('Emulation.setDeviceMetricsOverride', { width: 1440, height: 860, deviceScaleFactor: 1, mobile: false });
  await cmd('Page.navigate', { url: `http://127.0.0.1:${port}/` });
  await sleep(800);
  await js(`localStorage.setItem('rc_token', ${JSON.stringify(login.token)}); location.hash = '#/~/t/${A}'; location.reload(); 1`);
  check(await until(`document.body.classList.contains('has-panel') && !!${F}?.querySelector('.task-page') && S.relay?.commit === '${'a'.repeat(40)}'`), '电脑：主区 Awen 聊天，右侧分栏开着事项');

  // 1. 部署新版本：只出一条（外面），分栏里不挂
  await stop();
  await start('b'.repeat(40));
  check(await until(`!!document.getElementById('reload-bar') && S.relay?.commit === '${'b'.repeat(40)}'`), '部署新版本：外面出提示');
  await sleep(2500); // 分栏里那份也重连上、收到新版本的状态
  check((await js(bars)) === 1, '整个页面只有一条刷新提示', await js(bars));
  check(await js(`!${F}.getElementById('reload-bar')`), '分栏里那份没有自己的提示条');
  await shot('out/reload-panel-after.png');

  // 2. 点“稍后”：两边都不再弹（服务器重启同一版本、分栏里换页再收到状态也不弹）
  await js(`document.querySelector('#reload-bar [data-later]').click(); 1`);
  check((await js(bars)) === 0, '点“稍后”：提示没了');
  await stop();
  await start('b'.repeat(40));
  await sleep(4000);
  check((await js(bars)) === 0, '点过“稍后”：同一版本重连后两边都不再弹', await js(bars));

  // 3. 又部署了更新的版本：照旧只出一条；分栏里写了没发的字，点刷新整页刷新，分栏还开着、字还在
  await stop();
  await start('c'.repeat(40));
  check(await until(`!!document.getElementById('reload-bar') && S.relay?.commit === '${'c'.repeat(40)}'`), '再部署新版本：又出提示');
  await sleep(2500);
  check((await js(bars)) === 1, '还是只有一条', await js(bars));
  const typed = await js(`(() => { const m = ${F}.querySelector('#msg'); if (!m) return false; m.value = '分栏里没发的话'; m.dispatchEvent(new Event('input', { bubbles: true })); window.__marker = 1; return true; })()`);
  check(typed, '分栏里的输入框写了字');
  await js(`document.querySelector('#reload-bar [data-reload]').click(); 1`);
  check(await until(`window.__marker === undefined && PAGE_BUILD === '${'c'.repeat(12)}' && document.body.classList.contains('has-panel') && !!${F}?.querySelector('.task-page') && !!${F}?.querySelector('#msg')`), '点刷新：整页用上新代码，分栏还开着事项', await js(`JSON.stringify([window.__marker, PAGE_BUILD, location.hash, document.body.className, !!${F}?.querySelector('.task-page'), !!${F}?.querySelector('#msg')])`));
  check(await until(`${F}.querySelector('#msg')?.value === '分栏里没发的话'`, 5000), '分栏里没发的字刷新后还在', await js(`${F}.querySelector('#msg')?.value`));
  check((await js(bars)) === 0, '刷新后没有提示');
  check(!errors.length, '没有脚本报错', errors.join('\n'));
} catch (err) { bad++; console.log('✘', err.message, log.slice(-1500)); }
console.log(`\n${ok} 通过，${bad} 失败`);
chrome.kill(); relay.kill();
fs.rmSync(data, { recursive: true, force: true });
fs.rmSync(prof, { recursive: true, force: true });
process.exit(bad ? 1 : 0);
