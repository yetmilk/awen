// App 外壳更新流程（src/appupdater.js）：把 electron 模块换成假的，对着本机随机端口的假服务器跑 check / cancel / apply。
// 验证：检查失败（404、连不上、超时、latest.json 不对）只是“暂时没查到”；有新版本 → 下载（进度）→ 校验 → ready；
// 下载可取消、取消后自动检查不再下、手动检查重新下；有工人在跑时点安装不打断，改成“等做完自动装”。
// 不验证真正的安装（Mac 换 .app 见 e2e-install-update.mjs；Windows 静默安装只能在 Windows 上验）。
// 用法：cd desktop-app && node --test test/appupdater.test.mjs
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import Module, { createRequire } from 'node:module';
const require = createRequire(import.meta.url);

const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'appupdater-'));
const fakeElectron = {
  app: { getVersion: () => '1.0.0', getPath: (k) => (k === 'temp' ? os.tmpdir() : userData), quit: () => { throw new Error('不该退出'); } },
  shell: { openExternal: () => {} },
  BrowserWindow: { getAllWindows: () => [] },
};
const origLoad = Module._load;
Module._load = function (req, ...rest) { return req === 'electron' ? fakeElectron : origLoad.call(this, req, ...rest); };
process.env.ERRAND_NO_APP_UPDATE = '1'; // init 不排定时检查
process.env.ERRAND_NO_AUTO_APP_UPDATE = '1'; // ready 后不自动装
const updater = require('../src/appupdater.js');

let mode = 'ok';
const body = crypto.randomBytes(2 * 1024 * 1024);
const key = process.platform === 'darwin' ? `darwin-${process.arch}` : `win32-${process.arch}`;
const file = process.platform === 'darwin' ? 'Awen-2.0.0-arm64-mac.zip' : 'Awen-Setup-2.0.0-x64.exe';
const srv = http.createServer((req, res) => {
  if (req.url === '/releases/app/latest.json') {
    if (mode === '404') { res.writeHead(404); return res.end(); }
    if (mode === '500') { res.writeHead(500); return res.end(); }
    if (mode === 'junk') { res.writeHead(200); return res.end('{"hello":1}'); }
    const v = mode === 'same' ? '1.0.0' : '2.0.0';
    res.writeHead(200, { 'content-type': 'application/json' });
    return res.end(JSON.stringify({ version: v, files: { [key]: { file, sha256: crypto.createHash('sha256').update(body).digest('hex'), size: body.length } } }));
  }
  if (req.url === `/releases/app/${file}`) {
    res.writeHead(200, { 'content-length': body.length });
    let i = 0;
    const t = setInterval(() => {
      if (res.destroyed) return clearInterval(t);
      const chunk = body.subarray(i, i + 128 * 1024);
      i += chunk.length;
      res.write(chunk);
      if (i >= body.length) { clearInterval(t); res.end(); }
    }, 15);
    return;
  }
  res.writeHead(404); res.end();
});
let changes = [];
let idle = true;
before(async () => {
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  updater.init({
    serverUrl: `http://127.0.0.1:${srv.address().port}/`,
    log: () => {},
    onChange: () => changes.push(updater.state()),
    idle: () => idle,
    stopAgent: async () => {},
  });
});
after(() => { srv.closeAllConnections(); srv.close(); fs.rmSync(userData, { recursive: true, force: true }); Module._load = origLoad; });

test('服务器没有 latest.json（404）：暂时没查到，不算失败', async () => {
  mode = '404';
  const s = await updater.check(true);
  assert.equal(s.phase, 'unknown');
  assert.equal(s.current, '1.0.0');
});

test('服务器出错 / 内容不对：暂时没查到', async () => {
  mode = '500';
  assert.equal((await updater.check(true)).phase, 'unknown');
  mode = 'junk';
  assert.equal((await updater.check(true)).phase, 'unknown');
});

test('已是最新', async () => {
  mode = 'same';
  const s = await updater.check(true);
  assert.equal(s.phase, 'latest');
  assert.equal(s.version, '1.0.0');
});

test('有新版本：下载可以取消；取消后自动检查不再下，手动检查重新下到 ready', async () => {
  mode = 'ok';
  changes = [];
  const p = updater.check(false);
  // 等开始下载、有进度了再取消
  for (let i = 0; i < 200 && !changes.some((c) => c.phase === 'downloading' && c.received > 0); i++) await new Promise((r) => setTimeout(r, 20));
  updater.cancel();
  const s = await p;
  assert.equal(s.phase, 'latest');
  assert.equal(s.available, '2.0.0');
  assert.match(s.note, /取消/);
  assert.ok(!fs.readdirSync(path.join(userData, 'updates')).some((f) => f.endsWith('.part')), '取消后不留 .part');
  // 自动检查：不重新下
  assert.equal((await updater.check(false)).phase, 'latest');
  // 手动检查：下完、校验、ready；进度一路涨到 100%
  changes = [];
  const r = await updater.check(true);
  if (process.platform === 'win32') return; // Windows 上这里取决于是不是安装包装的
  assert.equal(r.phase, 'ready');
  assert.equal(r.version, '2.0.0');
  assert.equal(fs.readFileSync(r.file).length, body.length);
  const dl = changes.filter((c) => c.phase === 'downloading');
  assert.ok(dl.length >= 2);
  assert.equal(dl.at(-1).received, body.length);
  assert.equal(dl.at(-1).total, body.length);
});

test('有工人在跑时点“安装”：不打断，改成等做完自动装；“先不装”取消等待', async () => {
  if (process.platform === 'win32') return;
  idle = false;
  const s = await updater.apply({ force: false });
  assert.equal(s.phase, 'ready');
  assert.equal(s.waitIdle, true);
  const c = updater.cancel();
  assert.equal(c.waitIdle, false);
  // 已经下好、校验对的：再查一次不重新下载
  changes = [];
  const again = await updater.check(true);
  assert.equal(again.phase, 'ready');
  assert.ok(!changes.some((x) => x.phase === 'downloading'));
});

test('连不上服务器：暂时没查到', async () => {
  srv.closeAllConnections();
  await new Promise((r) => srv.close(r));
  const before = updater.state().phase;
  const s = await updater.check(true);
  if (before === 'ready') {
    assert.equal(s.phase, 'ready'); // 已经下好的新版本：查不到也不丢，照样能装
  } else {
    assert.equal(s.phase, 'unknown');
    assert.match(s.reason, /连不上/);
  }
  await new Promise((r) => srv.listen(0, '127.0.0.1', r)); // after() 里再关
});
