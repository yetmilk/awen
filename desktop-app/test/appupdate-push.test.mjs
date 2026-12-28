// 外壳自更新：服务器推来新版本马上查；开着窗口、人在用时不装；一直有活在干时，能交接的（Mac）到点交接着装，不能的等空闲；用户点“更新”重试装失败过的。
// electron 换成假的。用法：cd desktop-app && node --test test/appupdate-push.test.mjs
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import Module, { createRequire } from 'node:module';
const require = createRequire(import.meta.url);

const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'appupdate-push-'));
const opened = [], logs = [];
let visible = true, idle = false, handoff = false;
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

test('推来的不比现在新：不查；新的：马上查、下好，报“在等什么”', { skip }, async () => {
  await updater.pushed({ version: '1.0.0' });
  assert.equal(hits, 0);
  await updater.pushed({ version: '2.0.0' });
  assert.equal(updater.state().phase, 'ready');
  assert.deepEqual(logs.filter((l) => l.phase === 'waiting').map((l) => l.detail), ['等手上的活做完']);
});
test('一直有活在干、不能交接（Windows）：过多久都不装', { skip }, async () => {
  visible = false;
  await quiet(500);
  assert.equal(opened.length, 0);
});
test('能交接，但窗口开着人在用：不装；窗口收起来也等空闲再装', { skip }, async () => {
  handoff = true; visible = true;
  await quiet(200);
  assert.equal(opened.length, 0);
  visible = false;
  await quiet(300);
  assert.equal(updater.state().phase, 'ready');
  idle = true;
  // 测试进程不在 .app 里，“装”会走到“只能去下载页”：自动装的不弹网页，用户点了才打开
  await until(() => updater.state().phase === 'manual', '空闲后安装');
  assert.equal(opened.length, 0);
  assert.ok(logs.some((l) => l.phase === 'manual'));
  await updater.apply();
  assert.match(opened[0], /\/download\/mac$/);
});
test('装失败过、试满次数的：推送不再装，用户点了才再试', { skip }, async () => {
  idle = false; handoff = false; version = '3.0.0';
  fs.writeFileSync(path.join(userData, 'updates', 'bad.json'), '["3.0.0"]');
  fs.writeFileSync(path.join(userData, 'updates', 'tries.json'), JSON.stringify({ version: '3.0.0', count: 3 }));
  await updater.pushed({ version });
  assert.notEqual(updater.state().version === '3.0.0' && updater.state().phase, 'ready');
  await updater.pushed({ version, retry: true });
  assert.equal(updater.state().phase, 'ready');
  assert.equal(updater.state().version, '3.0.0');
});
