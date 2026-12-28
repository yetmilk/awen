// 真浏览器：桌面 App 外壳太旧的提醒（relay/public/shellstale.js、relay/src/shellstale.ts）+ 安装包断点续传。
// 1. 旧外壳（2026.1221.5）连上：那台电脑的 Awen 里顶上一条，「去更新」打开本机更新页；✕ 收起；手机的设置里版本行有说明
// 2. 换上最新外壳重连：提醒消失
// 3. /releases/app/*.exe 带 Range 只给剩下的部分，拼起来和原文件一样；越界 416
// 用法（仓库根目录）：relay/node_modules/.bin/tsx relay/test/ui-shellstale.mjs relay（CHROME=Chrome 路径）
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';

const RELAY = process.argv[2] ?? 'relay';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const freePort = () => new Promise((r) => { const s = net.createServer(); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => r(p)); }); });
const [port, cdp] = [await freePort(), await freePort()];
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ui-shell-'));
const exe = crypto.randomBytes(200_000);
fs.mkdirSync(path.join(tmp, 'rel/app'), { recursive: true });
fs.writeFileSync(path.join(tmp, 'rel/app/Awen-Setup-2026.1224.1-x64.exe'), exe);
fs.writeFileSync(path.join(tmp, 'rel/app/latest.json'), JSON.stringify({ version: '2026.1224.1', files: {} }));
const relay = spawn(process.execPath, ['--import', 'tsx', 'src/server.ts'], { cwd: RELAY, stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, PORT: String(port), DATA_DIR: path.join(tmp, 'data'), DESKTOP_RELEASE_DIR: path.join(tmp, 'rel'), AUTO_UPDATE_AGENTS: '0', RELAY_SECRET: 'x'.repeat(40), RELAY_PASSWORD: 'pw123456', RELAY_AGENT_TOKEN: 'agtok-123456' } });
let log = '';
for (const s of [relay.stdout, relay.stderr]) s.on('data', (d) => (log += d));
const base = `http://127.0.0.1:${port}`;
const chrome = spawn(process.env.CHROME ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', ['--headless=new', `--remote-debugging-port=${cdp}`, `--user-data-dir=${tmp}/chrome`, '--no-first-run', 'about:blank'], { stdio: 'ignore' });
const until = async (fn, what) => { for (let i = 0; i < 200; i++) { try { const v = await fn(); if (v) return v; } catch {} await sleep(100); } throw new Error(`没等到：${what}\n${log.slice(-1500)}`); };
const hello = async (appVersion) => {
  const ws = new WebSocket(`ws://127.0.0.1:${port}/ws?role=agent&token=agtok-123456`);
  await new Promise((r, j) => { ws.onopen = r; ws.onerror = j; });
  ws.send(JSON.stringify({ t: 'hello', machine: { id: 'demo-pc', name: '示例笔记本' }, projects: [], running: [], managed: 'app', version: { commit: 'a'.repeat(40), dirty: false }, appVersion, bootAt: Date.now() }));
  return ws;
};
try {
  await until(async () => (await fetch(base + '/api/version')).ok, 'relay');
  const url = base + '/releases/app/Awen-Setup-2026.1224.1-x64.exe';
  const part = await fetch(url, { headers: { range: 'bytes=150000-' } });
  assert.equal(part.status, 206);
  assert.equal(part.headers.get('content-range'), 'bytes 150000-199999/200000');
  assert.ok(Buffer.from(await part.arrayBuffer()).equals(exe.subarray(150_000)));
  assert.equal((await fetch(url, { headers: { range: 'bytes=200000-' } })).status, 416);
  assert.equal((await fetch(url, { headers: { range: 'bytes=10-', 'if-range': '"old"' } })).status, 200);
  assert.ok(Buffer.from(await (await fetch(url)).arrayBuffer()).equals(exe));

  const { token } = await (await fetch(base + '/api/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: 'admin', password: 'pw123456' }) })).json();
  let ws = await hello('2026.1221.5');
  const page = await until(async () => (await (await fetch(`http://127.0.0.1:${cdp}/json`)).json()).find((t) => t.type === 'page'), 'chrome');
  const c = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((r) => (c.onopen = r));
  let id = 0; const wait = new Map(); const errs = [];
  c.onmessage = (e) => { const m = JSON.parse(e.data); if (m.id) { wait.get(m.id)?.(m); wait.delete(m.id); } else if (m.method === 'Runtime.exceptionThrown') errs.push(m.params.exceptionDetails.exception?.description ?? m.params.exceptionDetails.text); };
  const call = (method, params = {}) => new Promise((r) => { wait.set(++id, r); c.send(JSON.stringify({ id, method, params })); });
  const ev = async (x) => (await call('Runtime.evaluate', { expression: x, awaitPromise: true, returnByValue: true })).result.result?.value;
  const shot = async (f) => { fs.mkdirSync('out', { recursive: true }); fs.writeFileSync(`out/${f}.png`, Buffer.from((await call('Page.captureScreenshot')).result.data, 'base64')); };
  await call('Page.enable'); await call('Runtime.enable');
  const size = (width, height) => call('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 2, mobile: width < 600 });
  await size(1280, 800);
  const inject = (await call('Page.addScriptToEvaluateOnNewDocument', { source: `window.__opened=[];window.errandDesktop={isDesktopApp:true,platform:'win32',settingsInfo:async()=>({machineId:'demo-pc',mode:'agent',version:'2026.1221.5',rebind:true}),openSettings:async s=>{window.__opened.push(s)},setBadge(){},notify(){}}` })).result.identifier;
  await call('Page.navigate', { url: base });
  await sleep(1000);
  const key = await ev(`(() => { const m = document.documentElement.innerHTML; return Object.keys(localStorage).join(',') })()`);
  await ev(`(async()=>{localStorage.setItem('token',${JSON.stringify(token)});localStorage.setItem('rc_token',${JSON.stringify(token)})})()`);
  await call('Page.navigate', { url: base + '/?r=1' });
  await until(() => ev(`!!S?.token`), '登录 ' + key);
  await until(() => ev(`!!document.querySelector('#shell-stale-bar')`), '旧外壳提醒');
  await sleep(500);
  await shot('shellstale-desk');
  await ev(`document.querySelector('[data-ss=go]').click()`);
  assert.deepEqual(await ev('window.__opened'), ['update']);
  await ev(`document.querySelector('[data-ss=hide]').click()`);
  await sleep(1300);
  assert.equal(await ev(`!!document.querySelector('#shell-stale-bar')`), false);
  // 手机：不是在那台电脑上看，设置里说明
  await call('Page.removeScriptToEvaluateOnNewDocument', { identifier: inject });
  await size(390, 844);
  await call('Page.navigate', { url: base + '/?r=2#/settings/m/demo-pc' });
  await until(() => ev(`/版本 2026\\.1221\\.5 · 最新是 2026\\.1224\\.1/.test(document.body.innerText)`), '手机设置说明');
  assert.equal(await ev(`!!document.querySelector('#shell-stale-bar')`), false);
  await shot('shellstale-phone');
  ws.close(); await sleep(300);
  ws = await hello('2026.1224.1');
  await until(() => ev(`S.machines[0]?.online && !S.machines[0].appStale && !/最新是/.test(document.body.innerText)`), '更新后提醒消失');
  assert.deepEqual(errs, []);
  console.log('✓ ui-shellstale 全部通过');
} finally {
  chrome.kill(); relay.kill(); await sleep(500);
  fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5 });
}
