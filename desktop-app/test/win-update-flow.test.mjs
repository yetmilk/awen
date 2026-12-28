// Windows 外壳更新流程状态机与执行顺序单测（模拟 win32 平台与启动安装脚本，无 Win 真机也可验证关键时序）。
// 重点验证：
// 1. apply() 严格先停 agent（stopAgent 完成），再起 PowerShell 安装脚本，最后 app.quit()，避免撞单实例锁；
// 2. PowerShell 启动失败时：不退出、状态回 failed、调用 restartAgent 恢复 agent，并上报 apply_failed 日志；
// 3. markStarted() 读取 win-result.json 成功/失败均上报对应外壳更新日志。
// 用法：cd desktop-app && node --test test/win-update-flow.test.mjs
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import Module, { createRequire } from 'node:module';
const require = createRequire(import.meta.url);

const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'winupd-ud-'));
const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'winupd-tmp-'));
const installDir = 'C:\\Users\\tester\\AppData\\Local\\Programs\\Errand';
const fakeWinExe = `${installDir}\\Errand.exe`;

Object.defineProperty(process, 'platform', { value: 'win32' });
Object.defineProperty(process, 'execPath', { value: fakeWinExe });

const events = [];
const updateLogs = [];
let spawnShouldFail = false;
let lastSpawnedScript = null;

const fakeElectron = {
  app: {
    getVersion: () => '1.0.0',
    getPath: (k) => (k === 'temp' ? tempDir : userData),
    quit: () => events.push('app:quit'),
  },
  shell: { openExternal: () => events.push('shell:openExternal') },
  BrowserWindow: { getAllWindows: () => [] },
};

const origCore = require('../src/appupdate-core.js');
const fakeCore = {
  ...origCore,
  winInstallDir: () => installDir,
  launchWinScript: async (script) => {
    events.push('spawn:powershell.exe');
    lastSpawnedScript = script;
    if (spawnShouldFail) throw new Error('ENOENT powershell');
  },
};

const origLoad = Module._load;
Module._load = function (req, parent, ...rest) {
  if (req === 'electron') return fakeElectron;
  if (req === './appupdate-core') return fakeCore;
  return origLoad.call(this, req, parent, ...rest);
};

process.env.ERRAND_NO_APP_UPDATE = '1';
process.env.ERRAND_NO_AUTO_APP_UPDATE = '1';
const updater = require('../src/appupdater.js');

const body = crypto.randomBytes(64 * 1024);
const key = `win32-${process.arch}`;
const file = 'Awen-Setup-2.0.0-x64.exe';
const srv = http.createServer((req, res) => {
  if (req.url === '/releases/app/latest.json') {
    res.writeHead(200, { 'content-type': 'application/json' });
    return res.end(JSON.stringify({ version: '2.0.0', files: { [key]: { file, sha256: crypto.createHash('sha256').update(body).digest('hex'), size: body.length } } }));
  }
  if (req.url === `/releases/app/${file}`) {
    res.writeHead(200, { 'content-length': body.length });
    return res.end(body);
  }
  res.writeHead(404);
  res.end();
});

before(async () => {
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  // 写入一条模拟上次安装失败的 win-result.json，验证 init/markStarted 会上报日志
  const udir = path.join(userData, 'updates');
  fs.mkdirSync(udir, { recursive: true });
  fs.writeFileSync(path.join(udir, 'win-result.json'), JSON.stringify({ version: '1.5.0', code: 2, installed: '1.0.0' }));

  updater.init({
    serverUrl: `http://127.0.0.1:${srv.address().port}/`,
    log: () => {},
    onChange: () => {},
    onUpdateLog: (ev) => {
      updateLogs.push(ev);
      events.push(`log:${ev.phase}`);
    },
    idle: () => true,
    stopAgent: async () => {
      events.push('stopAgent:start');
      await new Promise((r) => setTimeout(r, 40));
      events.push('stopAgent:done');
    },
    restartAgent: () => events.push('restartAgent'),
  });
});

after(() => {
  srv.closeAllConnections();
  srv.close();
  fs.rmSync(userData, { recursive: true, force: true });
  fs.rmSync(tempDir, { recursive: true, force: true });
  Module._load = origLoad;
});

test('启动读到上次 win-result.json 失败结果时上报 install_failed 日志', () => {
  assert.ok(updateLogs.some((x) => x.phase === 'install_failed' && x.version === '1.5.0'));
});

test('Windows apply：严格先 stopAgent 完成，再 spawn powershell.exe，最后 app.quit()', async () => {
  const ready = await updater.check(true);
  assert.equal(ready.phase, 'ready');
  assert.ok(updateLogs.some((x) => x.phase === 'downloading' && x.version === '2.0.0'));
  assert.ok(updateLogs.some((x) => x.phase === 'downloaded' && x.version === '2.0.0'));

  events.length = 0;
  spawnShouldFail = false;
  lastSpawnedScript = null;
  const st = await updater.apply({ force: true });
  assert.equal(st.phase, 'applying');
  assert.deepEqual(events, [
    'log:applying',
    'stopAgent:start',
    'stopAgent:done',
    'spawn:powershell.exe',
    'app:quit',
  ]);
  assert.ok(lastSpawnedScript && fs.existsSync(lastSpawnedScript), '生成了 .ps1 安装脚本');
  const scriptBuf = fs.readFileSync(lastSpawnedScript);
  assert.deepEqual([...scriptBuf.subarray(0, 3)], [0xef, 0xbb, 0xbf], '带 UTF-8 BOM 兼容 PowerShell 5.1');
  const text = scriptBuf.toString('utf8');
  assert.match(text, /function DirProcs/);
  assert.match(text, /\$MaxLaunch = 3/);
});

test('Windows apply：PowerShell 启动失败时不退出，调用 restartAgent 恢复并上报 apply_failed', async () => {
  // 重新 check 回到 ready（文件已下好不会重下）
  // 先把 phase 从 applying 恢复：通过新的 require 或模拟 failed -> check
  // 上一轮进入 applying 后需要重置，这里通过读取脚本失败分支测试：重起独立模块验证
  for (const k of Object.keys(require.cache)) if (k.endsWith('appupdater.js')) delete require.cache[k];
  const updater2 = require('../src/appupdater.js');
  const ev2 = [];
  updater2.init({
    serverUrl: `http://127.0.0.1:${srv.address().port}/`,
    log: () => {},
    onChange: () => {},
    onUpdateLog: (e) => ev2.push(`log:${e.phase}`),
    idle: () => true,
    stopAgent: async () => {
      ev2.push('stopAgent:start');
      await new Promise((r) => setTimeout(r, 10));
      ev2.push('stopAgent:done');
    },
    restartAgent: () => ev2.push('restartAgent'),
  });
  const ready = await updater2.check(true);
  assert.equal(ready.phase, 'ready');
  ev2.length = 0;
  spawnShouldFail = true;
  const res = await updater2.apply({ force: true });
  assert.equal(res.phase, 'failed');
  assert.match(res.error, /没能启动安装脚本/);
  assert.deepEqual(ev2, [
    'log:applying',
    'stopAgent:start',
    'stopAgent:done',
    'restartAgent',
    'log:apply_failed',
  ]);
});
