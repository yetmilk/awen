// 外壳每天最多自动换一次：今天换过（接活程序换新版也算）的等明天；服务器说不限的、用户点的照样装。electron 换成假的。
// 用法：cd desktop-app && node --test test/appupdate-daily.test.mjs
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import Module, { createRequire } from 'node:module';
const require = createRequire(import.meta.url);

const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'appupdate-daily-'));
const opened = [], logs = [];
let visible = false, idle = true, handoff = false;
const orig = Module._load;
Module._load = function (req, ...rest) {
  return req === 'electron' ? {
    app: { getVersion: () => '1.0.0', getPath: (k) => (k === 'temp' ? os.tmpdir() : userData), quit: () => {} },
    shell: { openExternal: (u) => opened.push(u) },
    BrowserWindow: { getAllWindows: () => [{ isFocused: () => false, isVisible: () => visible, isMinimized: () => false }] },
    powerMonitor: { getSystemIdleTime: () => 0 },
  } : orig.call(this, req, ...rest);
};
Object.assign(process.env, { ERRAND_APP_UPDATE_DELAY_MS: '1000000', ERRAND_APP_UPDATE_EVERY_MS: '1000000', ERRAND_APP_UPDATE_RETRY_MS: '30', ERRAND_APP_UPDATE_BUSY_MS: '300' });
delete process.env.ERRAND_NO_APP_UPDATE;
delete process.env.ERRAND_NO_AUTO_APP_UPDATE;
const updater = require('../src/appupdater.js');
const key = `${process.platform === 'darwin' ? 'darwin' : 'win32'}-${process.arch}`;
const body = crypto.randomBytes(50_000);
let version = '2.0.0', hits = 0;
const srv = http.createServer((req, res) => {
  if (req.url !== '/releases/app/latest.json') return res.end(body);
  hits++;
  res.end(JSON.stringify({ version, files: { [key]: { file: `Awen-${version}.zip`, sha256: crypto.createHash('sha256').update(body).digest('hex'), size: body.length } } }));
});
const until = async (fn, what) => { for (let i = 0; i < 300; i++) { if (fn()) return; await new Promise((r) => setTimeout(r, 20)); } assert.fail('没等到：' + what + ' ' + JSON.stringify(updater.state())); };
const quiet = (ms) => new Promise((r) => setTimeout(r, ms));
before(async () => {
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  updater.init({ serverUrl: `http://127.0.0.1:${srv.address().port}/`, log: () => {}, onChange: () => {}, onUpdateLog: (e) => logs.push(e), idle: () => idle, handoff: () => handoff, stopAgent: async () => {} });
});
after(() => { srv.closeAllConnections(); srv.close(); fs.rmSync(userData, { recursive: true, force: true }); Module._load = orig; });
const skip = process.platform === 'win32';

const stamp = path.join(userData, 'updates', 'last-auto.json');
const yesterday = () => fs.writeFileSync(stamp, JSON.stringify({ at: Date.now() - 24 * 3600_000 }));

test('今天接活程序刚换过新版：没活、没开窗口也不装；到第二天自动装', { skip }, async () => {
  updater.noteAuto();
  await updater.pushed({ version });
  await quiet(400);
  assert.equal(updater.state().phase, 'ready');
  assert.ok(logs.some((l) => l.phase === 'waiting' && /明天/.test(l.detail)));
  yesterday();
  await until(() => updater.state().phase === 'manual', '第二天自动装'); // 测试进程不在 .app 里，“装”会走到 manual
  assert.equal(new Date(JSON.parse(fs.readFileSync(stamp, 'utf8')).at).toDateString(), new Date().toDateString());
});
test('服务器说不限的（管理员选了立即更新）：今天换过也照样装', { skip }, async () => {
  version = '3.0.0';
  await updater.pushed({ version, free: true });
  await until(() => updater.state().phase === 'manual' && updater.state().version === '3.0.0', '照样装');
});
test('用户点的：今天换过也照样装', { skip }, async () => {
  version = '4.0.0';
  await updater.pushed({ version });
  await quiet(300);
  assert.equal(updater.state().phase, 'ready');
  await updater.apply();
  await until(() => opened.length === 1, '点了就装（测试进程不在 .app 里，会改成打开下载页）');
});
