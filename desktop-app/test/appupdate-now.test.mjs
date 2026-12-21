// “立即更新”和启动早查（src/appupdater.js 的 updateNow、init 的 firstCheckMs）：electron 换成假的，对着本机随机端口的假服务器跑。
// 验证：没配对的电脑开起来很快就查第一次；点“立即更新”= 查 → 下 → 直接装，窗口在前台也不拦；下载中点 = 下完直接装；
// 已下好点 = 马上装；还有执行 AI 在跑 = 改成等做完自动装。Mac 上测试进程不在 .app 里，“装”会走到“打开下载页”，用它判断装没装。
// 用法：cd desktop-app && node --test test/appupdate-now.test.mjs
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import Module, { createRequire } from 'node:module';
const require = createRequire(import.meta.url);

const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'appupdate-now-'));
const opened = [];
const fakeElectron = {
  app: { getVersion: () => '1.0.0', getPath: (k) => (k === 'temp' ? os.tmpdir() : userData), quit: () => { throw new Error('不该退出'); } },
  shell: { openExternal: (u) => opened.push(u) },
  BrowserWindow: { getAllWindows: () => [{ isFocused: () => true }] }, // 窗口一直在前台
};
const origLoad = Module._load;
Module._load = function (req, ...rest) { return req === 'electron' ? fakeElectron : origLoad.call(this, req, ...rest); };
delete process.env.ERRAND_NO_APP_UPDATE;
delete process.env.ERRAND_APP_UPDATE_DELAY_MS;
const updater = require('../src/appupdater.js');

let version = '1.0.0';
let down = false; // latest.json 返回 500
let hits = 0;
const body = crypto.randomBytes(1024 * 1024);
const key = process.platform === 'darwin' ? `darwin-${process.arch}` : `win32-${process.arch}`;
const fileOf = (v) => (process.platform === 'darwin' ? `Awen-${v}-arm64-mac.zip` : `Awen-Setup-${v}-x64.exe`);
const srv = http.createServer((req, res) => {
  if (req.url === '/releases/app/latest.json') {
    hits++;
    if (down) { res.writeHead(500); return res.end(); }
    res.writeHead(200, { 'content-type': 'application/json' });
    return res.end(JSON.stringify({ version, files: { [key]: { file: fileOf(version), sha256: crypto.createHash('sha256').update(body).digest('hex'), size: body.length } } }));
  }
  if (req.url.startsWith('/releases/app/Awen-')) {
    res.writeHead(200, { 'content-length': body.length });
    let i = 0;
    const t = setInterval(() => {
      if (res.destroyed) return clearInterval(t);
      const chunk = body.subarray(i, i + 64 * 1024);
      i += chunk.length;
      res.write(chunk);
      if (i >= body.length) { clearInterval(t); res.end(); }
    }, 15);
    return;
  }
  res.writeHead(404); res.end();
});
let idle = true;
let changes = [];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
before(async () => {
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  updater.init({
    serverUrl: `http://127.0.0.1:${srv.address().port}/`,
    log: () => {},
    onChange: () => changes.push(updater.state()),
    idle: () => idle,
    stopAgent: async () => {},
    firstCheckMs: 30,
  });
});
after(() => { srv.closeAllConnections(); srv.close(); fs.rmSync(userData, { recursive: true, force: true }); Module._load = origLoad; });

test('没配对的电脑：开起来很快就查第一次（不等 60 秒）', async () => {
  for (let i = 0; i < 100 && updater.state().phase !== 'latest'; i++) await sleep(20);
  assert.ok(hits >= 1);
  assert.equal(updater.state().phase, 'latest');
  assert.equal(updater.state().current, '1.0.0');
});

test('立即更新：查 → 下 → 直接装（窗口在前台也装）', { skip: process.platform === 'win32' }, async () => {
  version = '2.0.0';
  opened.length = 0;
  changes = [];
  const s = await updater.updateNow();
  assert.ok(changes.some((c) => c.phase === 'downloading' && c.autoInstall), '下载中标着“下完自动装”');
  // 测试进程不在 .app 里：装的时候发现没法自己换，打开下载页（说明确实走到了安装这一步）
  assert.equal(s.phase, 'failed');
  assert.match(s.error, /下载页/);
  assert.equal(opened.length, 1);
  assert.match(opened[0], /\/download\/mac$/);
  assert.equal(updater.state().autoInstall, false);
});

test('已下好时点立即更新：马上装；还有执行 AI 在跑：等做完自动装', { skip: process.platform === 'win32' }, async () => {
  idle = false;
  // 已经下好的再查一次直接 ready（不重下），带着“立即更新”就去装 → 有执行 AI 在跑：等做完
  const s = await updater.updateNow();
  assert.equal(s.phase, 'ready');
  assert.equal(s.waitIdle, true);
  updater.cancel();
  idle = true;
  opened.length = 0;
  const r = await updater.updateNow(); // 现在是 ready：直接装
  assert.equal(r.phase, 'failed');
  assert.equal(opened.length, 1);
});

test('正在下载时点立即更新：下完直接装', { skip: process.platform === 'win32' }, async () => {
  version = '3.0.0';
  opened.length = 0;
  changes = [];
  const p = updater.check(true);
  for (let i = 0; i < 200 && !changes.some((c) => c.phase === 'downloading'); i++) await sleep(10);
  const mid = await updater.updateNow();
  assert.equal(mid.phase, 'downloading');
  assert.equal(mid.autoInstall, true);
  const s = await p;
  assert.equal(s.phase, 'failed');
  assert.equal(opened.length, 1);
});

test('取消下载：不再“下完自动装”', { skip: process.platform === 'win32' }, async () => {
  version = '4.0.0';
  changes = [];
  const p = updater.updateNow();
  for (let i = 0; i < 200 && !changes.some((c) => c.phase === 'downloading' && c.received > 0); i++) await sleep(10);
  assert.equal(updater.cancel().autoInstall, false);
  const s = await p;
  assert.equal(s.phase, 'latest');
  assert.equal(s.available, '4.0.0');
});

test('已下好后再查一次但查不到：下好的新版本不丢，照样能装', { skip: process.platform === 'win32' }, async () => {
  version = '5.0.0';
  idle = false;
  const s = await updater.updateNow(); // 下好、有执行 AI 在跑 → 等做完
  assert.equal(s.phase, 'ready');
  down = true;
  const r = await updater.check(true);
  down = false;
  assert.equal(r.phase, 'ready');
  assert.equal(r.version, '5.0.0');
  assert.equal(r.waitIdle, true);
  updater.cancel();
  idle = true;
});
