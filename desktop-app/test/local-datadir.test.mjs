// 本机接活（src/local.js）里数据目录的接线：首次启动判定、老用户不弹、选目录写配置、换目录时重启接活程序（有活就等干完）、
// 安装码启动时先选目录。Electron 和接活程序守护都用假的（不起真进程），按 Windows 跑判定。用法：cd desktop-app && node --test test/
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Module, { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const SRC = path.resolve(path.dirname(new URL(import.meta.url).pathname), '../src');

Object.defineProperty(process, 'platform', { value: 'win32' }); // 首次启动只在 Windows 问
Object.assign(process.env, { ERRAND_NO_APP_UPDATE: '1', ERRAND_FAKE_LOGIN_ITEM: '1', ERRAND_NO_GIT_HOST: '1', ERRAND_IGNORE_GIT_AGENT: '1' });
delete process.env.ERRAND_AGENT_HOME;

// ---- 假 Electron ----
const E = { userData: '', handlers: new Map(), windows: [], sent: [] };
class FakeWin {
  constructor() { this.webContents = { send: (ch, v) => E.sent.push([ch, v]), setWindowOpenHandler() {}, on() {} }; this.destroyed = false; E.windows.push(this); }
  loadFile(_f, o) { this.page = o && o.hash; }
  once() {} on() {} show() {} focus() {}
  isDestroyed() { return this.destroyed; }
}
const electron = {
  app: { getPath: () => E.userData, isPackaged: false, getVersion: () => '1.0.0', getLoginItemSettings: () => ({ openAtLogin: false }), setLoginItemSettings() {} },
  BrowserWindow: FakeWin,
  dialog: { showOpenDialog: async () => ({ canceled: true }), showMessageBox: async () => ({ response: 0 }) },
  ipcMain: { handle: (ch, fn) => E.handlers.set(ch, fn) },
  shell: { openPath() {}, openExternal() {} },
  Notification: class { static isSupported() { return false; } show() {} },
};
const origLoad = Module._load;
Module._load = function (req, parent, ...rest) {
  if (req === 'electron') return electron;
  if (req === 'qrcode-generator') return () => ({ addData() {}, make() {}, createDataURL: () => '' });
  return origLoad.call(this, req, parent, ...rest);
};

// ---- 假守护：记下启动参数，测试里手动推状态 ----
const H = { all: [] };
class FakeHost {
  constructor(o) { this.o = o; this.stopped = true; this.child = null; this.running = { version: '1' }; H.all.push(this); }
  start() { this.stopped = false; }
  stop() { this.stopped = true; return Promise.resolve(); }
  restart() {}
  state() { return { bad: [] }; }
  request() { return Promise.resolve(null); }
  push(s) { this.o.onStatus(s); }
}
require.cache[path.join(SRC, 'agenthost.js')] = { id: 'x', filename: 'x', loaded: true, exports: { AgentHost: FakeHost, cmpVer: () => 0, buildOf: () => null } };

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'local-dd-'));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** 新起一个 local.js（模块状态清零）：userData 里按 local / files 布置好再 init */
function boot({ local, files = {}, argv } = {}) {
  E.userData = tmp(); E.handlers.clear(); E.windows.length = 0; E.sent.length = 0; H.all.length = 0;
  if (local) fs.writeFileSync(path.join(E.userData, 'local.json'), JSON.stringify(local));
  for (const [rel, body] of Object.entries(files)) {
    const f = path.join(E.userData, rel);
    fs.mkdirSync(path.dirname(f), { recursive: true });
    if (body !== null) fs.writeFileSync(f, body);
  }
  for (const k of Object.keys(require.cache)) if (k.startsWith(SRC) && !k.endsWith('agenthost.js')) delete require.cache[k];
  const oldArgv = process.argv;
  if (argv) process.argv = [...oldArgv, ...argv];
  const local_ = require('../src/local.js');
  local_.setSafety({ system: true }); // Electron 和 AgentHost 都已替换成桩
  const r = local_.init({ serverUrl: new URL('http://127.0.0.1:9'), log() {}, rebuildTray() {}, showMain() {} });
  process.argv = oldArgv;
  const opened = E.windows.length;
  const win = E.windows[0] || local_.openLocal();
  const call = (ch, ...a) => E.handlers.get(ch)({ sender: win.webContents }, ...a);
  const readLocal = () => JSON.parse(fs.readFileSync(path.join(E.userData, 'local.json'), 'utf8'));
  return { local: local_, r, opened, call, readLocal, home: path.join(E.userData, 'agent-home') };
}

test('新装的电脑：首次启动不弹本机页（停在网页的登录页），状态里 askDataDir=true；选好目录后写进 local.json，不再问', async () => {
  const b = boot();
  assert.equal(b.opened, 0);
  assert.equal((await b.call('local:get')).askDataDir, true);
  const target = path.join(tmp(), 'AwenData');
  const r = await b.call('local:setDataDir', target);
  assert.equal(r.dir, target);
  assert.equal(r.restart, 'none', '还没配对、接活程序没在跑');
  assert.equal(fs.existsSync(target), true);
  const l = b.readLocal();
  assert.equal(l.dataDir, target);
  assert.equal(l.dataDirChosen, true);
  const st = await b.call('local:get');
  assert.equal(st.askDataDir, false);
  assert.equal(st.dataDir.dir, target);
});

test('首次选默认位置（系统盘）：不记路径，只记“选过了”，接活程序不传 ERRAND_DATA_DIR', async () => {
  const b = boot();
  await b.call('local:setDataDir', b.home);
  assert.equal(b.readLocal().dataDir, null);
  assert.equal(b.readLocal().dataDirChosen, true);
  assert.equal((await b.call('local:get')).askDataDir, false);
});

test('老用户（agent-home 里已有配置）：不弹、不问，沿用原目录，环境变量和以前一样', async () => {
  const b = boot({ local: { mode: 'agent' }, files: { 'agent-home/config.json': '{"relayUrl":"x","agentToken":"y"}' } });
  assert.equal(E.windows[0].page, undefined, '没自动打开任何页面');
  const st = await b.call('local:get');
  assert.equal(st.askDataDir, false);
  assert.equal(st.dataDir.dir, b.home);
  assert.equal(st.dataDir.isDefault, true);
  assert.equal(H.all.length, 1);
  assert.equal(H.all[0].o.home, b.home);
  assert.equal(H.all[0].o.env.ERRAND_DATA_DIR, undefined);
  assert.equal(b.readLocal().dataDir, undefined, '没往 local.json 里写数据目录');
});

test('设置里改目录、有活在干：先不重启，活干完自动重启，新进程用新目录；老 worktree 记进以前的目录，secrets 复制过去', async () => {
  const b = boot({ local: { mode: 'agent' }, files: { 'agent-home/config.json': '{"agentToken":"t"}', 'agent-home/secrets/openai': 'k', 'agent-home/wt/p1/s1/a.txt': 'x' } });
  const h1 = H.all[0];
  h1.push({ online: true, running: 1 });
  const target = path.join(tmp(), 'D', 'AwenData');
  const r = await b.call('local:setDataDir', target);
  assert.equal(r.restart, 'pending');
  assert.equal(r.oldWorkdirs, 1);
  assert.equal(h1.stopped, false, '有活在干：没停');
  assert.equal((await b.call('local:get')).dataDir.pendingRestart, true);
  assert.deepEqual(b.readLocal().prevDataDirs, [b.home]);
  h1.push({ online: true, running: 0 });
  await sleep(50);
  assert.equal(h1.stopped, true, '活干完：旧进程停了');
  assert.equal(H.all.length, 2);
  const h2 = H.all[1];
  assert.equal(h2.stopped, false);
  assert.equal(h2.o.home, b.home, 'config.json、版本还在 agent-home');
  assert.equal(h2.o.env.ERRAND_DATA_DIR, target);
  assert.equal(h2.o.env.ERRAND_PREV_DATA_DIRS, b.home);
  assert.equal(fs.readFileSync(path.join(target, 'secrets', 'openai'), 'utf8'), 'k');
  assert.equal(fs.existsSync(path.join(b.home, 'wt', 'p1', 's1', 'a.txt')), true, '旧目录的工作目录原样留着');
  assert.equal((await b.call('local:get')).dataDir.pendingRestart, false);
});

test('设置里改目录、空闲：马上重启；改回原来的目录又能回去', async () => {
  const b = boot({ local: { mode: 'agent' }, files: { 'agent-home/config.json': '{"agentToken":"t"}' } });
  H.all[0].push({ online: true, running: 0 });
  const target = path.join(tmp(), 'AwenData');
  assert.equal((await b.call('local:setDataDir', target)).restart, 'done');
  assert.equal(H.all.length, 2);
  assert.equal(H.all[1].o.env.ERRAND_DATA_DIR, target);
  assert.equal(H.all[1].o.env.ERRAND_PREV_DATA_DIRS, undefined, '旧目录没工作目录：不用传');
  H.all[1].push({ online: true, running: 0 });
  assert.equal((await b.call('local:setDataDir', b.home)).restart, 'done');
  assert.equal(H.all[2].o.env.ERRAND_DATA_DIR, undefined);
  assert.equal(b.readLocal().dataDir, null);
});

test('选的目录不行：报错、配置不动', async () => {
  const b = boot({ local: { mode: 'agent' }, files: { 'agent-home/config.json': '{"agentToken":"t"}' } });
  await assert.rejects(b.call('local:setDataDir', 'relative\\dir'), /盘符/);
  await assert.rejects(b.call('local:setDataDir', path.join(b.home, 'sub')), /里面/);
  assert.equal(fs.existsSync(path.join(b.home, 'sub')), false, '被拒的目录没建出来');
  assert.equal(b.readLocal().dataDir, undefined);
  assert.equal(H.all.length, 1, '没重启');
});

test('安装码启动的新电脑：先打开选目录页，选好再兑换安装码', async () => {
  const b = boot({ argv: ['--pair-code=ABCD-EFGH-JK'] });
  await sleep(20);
  assert.ok(E.windows.some((w) => w.page === 'datadir'), '打开了数据目录页');
  assert.equal(E.sent.length, 0, '还没兑换');
  const r = await b.call('local:setDataDir', path.join(tmp(), 'AwenData'));
  assert.equal(r.redeeming, true);
  await sleep(300);
  assert.ok(E.sent.some(([ch]) => ch === 'local:pairFailed' || ch === 'local:paired'), '选好后接着兑换了（这里连不上假服务器，报兑换失败）');
});

test('网页本机设置只返回展示字段，按配对账号识别电脑，敏感操作仅打开本机窗口', () => {
  const b = boot({ local: { mode: 'agent', username: 'alice', machineId: 'mac' },
    files: { 'agent-home/config.json': '{"agentToken":"secret"}' } });
  assert.deepEqual(b.local.settingsInfo('alice'), { mode: 'agent', machineId: 'mac', rebind: true, autostart: false, keepAwake: true, version: '1.0.0' });
  assert.equal(H.all[0].o.env.ERRAND_APP_VERSION, '1.0.0', '启动 agent 时传入桌面外壳版本');
  assert.equal(b.local.settingsInfo('bob').machineId, undefined);
  for (const page of ['key', 'env', 'update', 'unpair']) {
    b.local.openLocal(page);
    assert.deepEqual(E.sent.at(-1), ['local:goto', page]);
  }
  assert.equal(b.readLocal().mode, 'agent');
  assert.equal(H.all[0].stopped, false);
});
