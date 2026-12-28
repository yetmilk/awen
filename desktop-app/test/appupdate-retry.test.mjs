// 外壳自更新的“别卡住”（2026-12-23）：查不成很快再试、下载断了接着下、已下好旧的还会换成更新的、人走开了窗口在前台也能装、唤醒补查。
// electron 换成假的，对着本机随机端口的假服务器。用法：cd desktop-app && node --test test/appupdate-retry.test.mjs
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import Module, { createRequire } from 'node:module';
const require = createRequire(import.meta.url);

const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'appupdate-retry-'));
const opened = [];
let idleTime = 0;
const orig = Module._load;
Module._load = function (req, ...rest) {
  return req === 'electron' ? {
    app: { getVersion: () => '1.0.0', getPath: (k) => (k === 'temp' ? os.tmpdir() : userData), quit: () => {} },
    shell: { openExternal: (u) => opened.push(u) },
    BrowserWindow: { getAllWindows: () => [{ isFocused: () => true }] },
    powerMonitor: { getSystemIdleTime: () => idleTime },
  } : orig.call(this, req, ...rest);
};
Object.assign(process.env, { ERRAND_APP_UPDATE_DELAY_MS: '20', ERRAND_APP_UPDATE_BACKOFF_MS: '40,80', ERRAND_APP_UPDATE_EVERY_MS: '100000', ERRAND_APP_UPDATE_WAKE_MS: '20', ERRAND_APP_UPDATE_RETRY_MS: '50' });
delete process.env.ERRAND_NO_APP_UPDATE;
delete process.env.ERRAND_NO_AUTO_APP_UPDATE;
const updater = require('../src/appupdater.js');
const core = require('../src/appupdate-core.js');

const key = `${process.platform === 'darwin' ? 'darwin' : 'win32'}-${process.arch}`;
const body = crypto.randomBytes(1024 * 1024);
const sha256 = crypto.createHash('sha256').update(body).digest('hex');
let version = '2.0.0', failJson = 2, cut = 1, hits = 0;
const ranges = [];
const srv = http.createServer((req, res) => {
  if (req.url === '/releases/app/latest.json') {
    hits++;
    if (failJson-- > 0) return req.socket.destroy(); // 刚唤醒，网还没好
    return res.end(JSON.stringify({ version, files: { [key]: { file: `Awen-${version}.zip`, sha256, size: body.length } } }));
  }
  ranges.push(req.headers.range || '');
  const from = Number(/^bytes=(\d+)-$/.exec(req.headers.range || '')?.[1] || 0);
  res.writeHead(from ? 206 : 200, { 'content-length': body.length - from, ...(from ? { 'content-range': `bytes ${from}-${body.length - 1}/${body.length}` } : {}) });
  if (cut-- > 0) return res.write(body.subarray(from, from + 300 * 1024), () => setTimeout(() => res.destroy(), 80)); // 服务器部署重启，掐断
  res.end(body.subarray(from));
});
const until = async (fn, what) => { for (let i = 0; i < 300; i++) { if (fn()) return; await new Promise((r) => setTimeout(r, 20)); } assert.fail('没等到：' + what + ' ' + JSON.stringify(updater.state())); };
before(async () => {
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  updater.init({ serverUrl: `http://127.0.0.1:${srv.address().port}/`, log: () => {}, onChange: () => {}, idle: () => true, stopAgent: async () => {} });
});
after(() => { process.env.ERRAND_NO_AUTO_APP_UPDATE = '1'; srv.closeAllConnections(); srv.close(); fs.rmSync(userData, { recursive: true, force: true }); Module._load = orig; });
const skip = process.platform === 'win32'; // Windows 上取决于是不是安装包装的

test('没查成很快再试；下载断了接着下，不从头来；人在用时不装', { skip }, async () => {
  await until(() => updater.state().phase === 'ready', '下好');
  assert.ok(hits >= 4);
  assert.equal(ranges[0], '');
  assert.match(ranges[1], /^bytes=[1-9]\d*-$/);
  assert.equal(core.cmpVer(updater.state().version, '2.0.0'), 0);
  assert.equal(opened.length, 0);
});
test('已经下好旧的：自动检查会换成更新的版本', { skip }, async () => {
  version = '2.1.0';
  assert.equal((await updater.check(false)).version, '2.1.0');
  failJson = 1;
  assert.equal((await updater.check(false)).phase, 'ready'); // 查不到不丢
  assert.equal(updater.state().version, '2.1.0');
});
test('上次没查成：唤醒后马上补查', { skip }, async () => {
  const n = hits;
  updater.wake();
  await until(() => hits > n, '补查');
});
test('窗口停在前台、但人走开 5 分钟以上：自动装', { skip }, async () => {
  idleTime = 301;
  await until(() => updater.state().phase === 'manual', '开始装'); // 测试进程不在 .app 里，自动装会走到“只能去下载页”
});
test('几个检查一起点：同一时间只下一份；装了 3 次还没换上的版本，自动检查不再装', { skip }, async () => {
  idleTime = 0; version = '2.2.0'; failJson = 0; ranges.length = 0;
  await Promise.all([updater.check(false), updater.check(true), updater.check(true)]);
  assert.equal(updater.state().version, '2.2.0');
  assert.equal(ranges.length, 1);
  fs.writeFileSync(path.join(userData, 'updates', 'tries.json'), JSON.stringify({ version: '2.3.0', count: 3 }));
  version = '2.3.0';
  assert.equal((await updater.check(false)).version, '2.2.0');
  assert.equal((await updater.check(true)).version, '2.3.0'); // 手动还能装
});
