// 本机接活：配对、首次向导、“本机”页、托盘状态。main.js 只做接线（init / trayItems / onSecondInstance）。
// 模式（userData/local.json 的 mode）：
//   agent  这台电脑用 App 接活（App 里跑接活程序，见 agenthost.js）
//   view   只用来看网页（以前的桌面版就是这样；检测到这台电脑已经用 git 方式接入时自动选这个，不动它）
//   未定    首次打开：弹向导
'use strict';

const { app, BrowserWindow, dialog, ipcMain, shell, Notification } = require('electron');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFile, spawn } = require('node:child_process');
const QR = require('qrcode-generator');
const { AgentHost } = require('./agenthost');
const updater = require('./appupdater');
const autostartMod = require('./autostart');

const IS_MAC = process.platform === 'darwin';
const IS_WIN = process.platform === 'win32';

let ctx = null; // { serverUrl: URL, log, rebuildTray, showMain }
let host = null;
let localWin = null;
let status = null;
let lastEvent = null;
let pairing = null; // { secret, code, url, expiresAt, timer }

const userData = () => app.getPath('userData');
const homeDir = () => process.env.ERRAND_AGENT_HOME || path.join(userData(), 'agent-home');
const localFile = () => path.join(userData(), 'local.json');
function readLocal() { try { return JSON.parse(fs.readFileSync(localFile(), 'utf8')); } catch { return {}; } }
function writeLocal(patch) {
  const v = { ...readLocal(), ...patch };
  fs.mkdirSync(userData(), { recursive: true });
  fs.writeFileSync(localFile(), JSON.stringify(v, null, 2));
  return v;
}
const configFile = () => path.join(homeDir(), 'config.json');
const configured = () => fs.existsSync(configFile());
const bundledDir = () => (app.isPackaged ? path.join(process.resourcesPath, 'agent') : path.join(__dirname, '..', 'build', 'agent', `${process.platform}-${process.arch}`));

/** 这台电脑是不是已经用 git 方式（命令行 agent）接入了：是就别再起一个，免得两个接活程序抢 */
function gitAgentDetected() {
  if (process.env.ERRAND_IGNORE_GIT_AGENT === '1') return false;
  // 命令行 agent 的数据目录可以用 ERRAND_HOME 挪到别的盘（见 agent/src/datahome.ts）
  const homes = [process.env.ERRAND_HOME, path.join(os.homedir(), '.errand')].filter(Boolean);
  if (homes.some((h) => fs.existsSync(path.join(h, 'wt'))) && !configured()) return true;
  if (IS_MAC) {
    try {
      const dir = path.join(os.homedir(), 'Library', 'LaunchAgents');
      if (fs.readdirSync(dir).some((f) => /^com\.errand\..*\.plist$/.test(f))) return true;
    } catch {}
  }
  return false;
}

// 给 agent 的 PATH：用户登录 shell 的 PATH 优先，常见目录兜底（见 agentpath.js）
const { agentPath } = require('./agentpath');

// ---------------- 状态 ----------------

function summary() {
  const s = status;
  if (!host || host.stopped) return { text: readLocal().mode === 'view' ? '只看网页（不接活）' : '还没设置接活', dot: 'off' };
  if (!s) return { text: '接活程序启动中…', dot: 'off' };
  if (!s.online) return { text: '连不上服务器，自动重连中', dot: 'off' };
  // 连着服务器、但用到的模型引擎都调不通（没开 VPN 等）：服务器按离线处理，不派活
  if (s.net && s.net.ok === false) return { text: `网络不可用：${s.net.reason || '连不上模型引擎'}`, dot: 'off' };
  return s.running ? { text: `在线 · 正在干 ${s.running} 件事`, dot: 'busy' } : { text: '在线 · 空闲', dot: 'on' };
}

function pushState() {
  if (localWin && !localWin.isDestroyed()) localWin.webContents.send('local:state', viewState());
  if (ctx) ctx.rebuildTray();
}

function viewState() {
  return {
    mode: readLocal().mode || null,
    configured: configured(),
    gitAgent: gitAgentDetected(),
    server: ctx.serverUrl.origin,
    hostname: os.hostname().replace(/\.local$/i, ''),
    platform: process.platform,
    appVersion: app.getVersion(),
    agentVersion: host && host.running ? host.running.version : null,
    // 更新后起不来、被自动退回的版本：本机页不把它当“最新”
    badVersions: host ? host.state().bad : [],
    status,
    summary: summary(),
    lastEvent,
    update: updater.state(),
    autostart: autostart.enabled(),
  };
}

// ---------------- 接活程序 ----------------

function startHost() {
  if (host && !host.stopped) return;
  host = new AgentHost({
    home: homeDir(),
    bundledDir: bundledDir(),
    execPath: process.execPath,
    env: { PATH: agentPath() },
    onStatus: (s) => {
      const was = status;
      status = s;
      if (!was || !s || was.online !== s.online || was.running !== s.running || (was.net && was.net.ok) !== (s.net && s.net.ok)) pushState();
      else if (localWin && !localWin.isDestroyed()) localWin.webContents.send('local:state', viewState());
    },
    onEvent: (e) => {
      ctx.log('agent', JSON.stringify(e));
      if (e.t === 'reverted') {
        lastEvent = { ...e, at: Date.now() };
        notify('Awen 更新失败，已退回', e.reason);
      }
      pushState();
    },
  });
  try {
    host.start();
  } catch (err) {
    ctx.log('agent start failed', err.message);
  }
}

function notify(title, body) {
  if (Notification.isSupported()) new Notification({ title, body: String(body || '').slice(0, 300) }).show();
}

// ---------------- 配对 ----------------

async function api(p, body) {
  const res = await fetch(new URL(p, ctx.serverUrl), {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body || {}),
    signal: AbortSignal.timeout(20_000),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `服务器返回 ${res.status}`);
  return data;
}

function deviceInfo(machineName) {
  const prev = (() => { try { return JSON.parse(fs.readFileSync(configFile(), 'utf8')).machineId; } catch { return readLocal().machineId; } })();
  return {
    hostname: os.hostname(),
    machineName: String(machineName || '').trim() || os.hostname().replace(/\.local$/i, ''),
    os: `${IS_MAC ? 'macOS' : IS_WIN ? 'Windows' : process.platform} ${os.release()}`,
    ...(prev ? { machineId: prev } : {}),
  };
}

/** 拿到令牌：写 agent 配置、切到接活模式、启动接活程序 */
function finishPairing(r) {
  fs.mkdirSync(homeDir(), { recursive: true });
  let old = {};
  try { old = JSON.parse(fs.readFileSync(configFile(), 'utf8')); } catch {}
  const cfg = { ...old, relayUrl: r.relayUrl, agentToken: r.agentToken, machineId: r.machineId, machineName: r.machineName, projects: old.projects || [] };
  fs.writeFileSync(configFile(), JSON.stringify(cfg, null, 2), { mode: 0o600 });
  writeLocal({ mode: 'agent', machineId: r.machineId, username: r.username, pairedAt: Date.now() });
  stopPairing();
  if (host && !host.stopped) host.restart();
  else startHost();
  // 开机自启不在这里悄悄打开：向导最后一步（项目页）有“开机自动启动”勾选框，用户点“完成”时按他选的设（local-ui.js finish）
  pushState();
  return { machineId: r.machineId, machineName: r.machineName, username: r.username };
}

function stopPairing() {
  if (pairing) clearTimeout(pairing.timer);
  pairing = null;
}

async function startPairing(machineName) {
  stopPairing();
  const r = await api('/api/pair/start', deviceInfo(machineName));
  const q = QR(0, 'M');
  q.addData(r.url);
  q.make();
  pairing = { secret: r.secret, code: r.code, url: r.url, expiresAt: r.expiresAt };
  const poll = async () => {
    if (!pairing || pairing.secret !== r.secret) return;
    try {
      const p = await api('/api/pair/poll', { secret: r.secret });
      if (!pairing || pairing.secret !== r.secret) return;
      if (p.status === 'approved') {
        const done = finishPairing(p);
        return send('local:paired', done);
      }
      if (p.status === 'rejected') { stopPairing(); return send('local:pairFailed', '手机上点了“不是我的电脑”，配对已取消'); }
      if (p.status === 'expired') { stopPairing(); return send('local:pairFailed', '配对码过期了，点“换一个”重新生成'); }
    } catch (err) {
      ctx.log('poll', err.message);
    }
    if (pairing) pairing.timer = setTimeout(poll, 2000);
  };
  pairing.timer = setTimeout(poll, 2000);
  return { code: r.code, url: r.url, expiresAt: r.expiresAt, qr: q.createDataURL(5, 8) };
}

function send(ch, v) {
  if (localWin && !localWin.isDestroyed()) localWin.webContents.send(ch, v);
}

async function redeem(code, machineName) {
  const r = await api('/api/pair/redeem', { ...deviceInfo(machineName), code });
  return finishPairing(r);
}

// ---------------- 环境检查 ----------------

function run(cmd, args, opts = {}) {
  return new Promise((resolve) => {
    execFile(cmd, args, { timeout: 15_000, windowsHide: true, env: { ...process.env, PATH: agentPath() }, ...opts }, (err, stdout, stderr) =>
      resolve({ ok: !err, out: String(stdout || '').trim(), err: String(stderr || (err && err.message) || '').trim() }));
  });
}

function claudePath() {
  const p = path.join(os.homedir(), '.local', 'bin', IS_WIN ? 'claude.exe' : 'claude');
  return fs.existsSync(p) ? p : null;
}

async function checkEnv() {
  const out = {};
  const cp = claudePath();
  const c = await run(cp || 'claude', ['--version']);
  out.claude = c.ok ? { ok: true, text: `${c.out.split('\n')[0]}${cp ? '' : '（在 PATH 里）'}` } : { ok: false, text: '没找到 Claude Code' };
  if (IS_MAC) {
    const x = await run('/usr/bin/xcode-select', ['-p']);
    const g = x.ok ? await run('/usr/bin/git', ['--version']) : await run('git', ['--version']);
    out.git = g.ok ? { ok: true, text: g.out } : { ok: false, text: '没装（要装苹果的“命令行开发工具”）' };
  } else {
    const g = await run('git', ['--version']);
    out.git = g.ok ? { ok: true, text: g.out } : { ok: false, text: '没找到 Git' };
  }
  out.runtime = { ok: true, text: `内置（Electron ${process.versions.electron} / Node ${process.versions.node}）` };
  return out;
}

let installing = null;
function install(what) {
  if (installing) throw new Error('正在安装别的，等它装完');
  let cmd, args;
  if (what === 'claude') {
    // Anthropic 官方安装器：装到 ~/.local/bin，不随 Awen 分发 Claude Code
    if (IS_WIN) { cmd = 'powershell.exe'; args = ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', 'irm https://claude.ai/install.ps1 | iex']; }
    else { cmd = '/bin/bash'; args = ['-c', 'curl -fsSL https://claude.ai/install.sh | bash']; }
  } else if (what === 'git') {
    if (IS_MAC) { cmd = '/usr/bin/xcode-select'; args = ['--install']; }
    else { cmd = 'winget'; args = ['install', '--id', 'Git.Git', '-e', '--source', 'winget', '--scope', 'user', '--accept-package-agreements', '--accept-source-agreements']; }
  } else throw new Error('不认识的安装项');
  installing = what;
  send('local:install', { what, phase: 'start' });
  const child = spawn(cmd, args, { windowsHide: true, env: { ...process.env, PATH: agentPath() } });
  const onOut = (d) => send('local:install', { what, phase: 'log', text: String(d) });
  child.stdout && child.stdout.on('data', onOut);
  child.stderr && child.stderr.on('data', onOut);
  child.on('error', (err) => {
    installing = null;
    // Windows 没有 winget：打开 Git 官网下载页
    if (what === 'git' && IS_WIN) shell.openExternal('https://git-scm.com/download/win');
    send('local:install', { what, phase: 'fail', text: what === 'git' && IS_WIN ? '这台电脑没有 winget，已打开 Git 官网下载页，装好后点“重新检查”' : err.message });
  });
  child.on('exit', (code) => {
    if (installing !== what) return;
    installing = null;
    const macGit = what === 'git' && IS_MAC;
    send('local:install', { what, phase: code === 0 ? 'done' : 'fail', text: macGit ? '已弹出系统的安装窗口：点“安装”，装完回来点“重新检查”' : code === 0 ? '装好了' : `安装没成功（退出码 ${code}）` });
    if (what === 'claude' && code === 0 && host && !host.stopped) host.restart(); // 让接活程序用上刚装的 Claude Code
  });
  return true;
}

// ---------------- 开机自启（autostart.js；托盘菜单和“本机”页共用这一个开关） ----------------

const autostart = autostartMod.create({ app, readLocal, writeLocal, userData, log: (...a) => ctx && ctx.log(...a) });

/** 开 / 关开机自动启动；打开时把旧的 git 方式自启（启动文件夹快捷方式、计划任务、launchd）迁过来，免得开机起两个 */
async function setAutostart(on) {
  const r = await autostart.set(!!on, readLocal().mode);
  pushState();
  if (r.left.length) notify('有旧的开机自启没能停用', r.left.map((x) => x.path).join('、') + '：可能要管理员权限，请手动停用，免得开机起两个接活程序');
  return !!on;
}

// ---------------- 窗口 ----------------

function openLocal(page) {
  if (localWin && !localWin.isDestroyed()) {
    localWin.show();
    localWin.focus();
    if (page) localWin.webContents.send('local:goto', page);
    return localWin;
  }
  localWin = new BrowserWindow({
    width: 480, height: 720, minWidth: 380, minHeight: 560,
    title: 'Awen · 本机', show: false, autoHideMenuBar: true,
    backgroundColor: '#F4EFE4',
    webPreferences: { preload: path.join(__dirname, 'local-preload.js'), contextIsolation: true, nodeIntegration: false, sandbox: true },
  });
  localWin.loadFile(path.join(__dirname, 'local.html'), page ? { hash: page } : undefined);
  localWin.once('ready-to-show', () => localWin.show());
  localWin.on('closed', () => { localWin = null; stopPairing(); });
  localWin.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  localWin.webContents.on('will-navigate', (e) => e.preventDefault());
  return localWin;
}

function fromLocal(e) {
  return localWin && !localWin.isDestroyed() && e.sender === localWin.webContents;
}

function handle(ch, fn) {
  ipcMain.handle(ch, async (e, ...args) => {
    if (!fromLocal(e)) throw new Error('forbidden');
    return fn(...args);
  });
}

function registerIpc() {
  handle('local:get', () => viewState());
  handle('local:pairStart', (name) => startPairing(name));
  handle('local:pairStop', () => stopPairing());
  handle('local:redeem', (code, name) => redeem(String(code || ''), name));
  handle('local:login', async (u, p, name) => finishPairing(await api('/api/pair/login', { ...deviceInfo(name), username: u, password: p })));
  handle('local:setMode', (mode) => {
    if (mode !== 'view' && mode !== 'agent') throw new Error('bad mode');
    writeLocal({ mode });
    if (mode === 'view' && host) host.stop();
    if (mode === 'agent' && configured()) startHost();
    // 换了模式：旧自启按新模式再迁一次（改成接活时，git 方式的自启要停掉）
    if (autostart.enabled()) void autostart.migrate(mode).catch(() => {});
    pushState();
    return viewState();
  });
  handle('local:checkEnv', () => checkEnv());
  handle('local:install', (what) => install(what));
  handle('local:agent', (req) => {
    const allowed = ['add_project', 'remove_project', 'claude', 'claude_select', 'update_now', 'status'];
    if (!req || !allowed.includes(req.t)) throw new Error('bad request');
    if (!host || host.stopped) throw new Error('接活程序没在运行');
    return host.request(req, req.t === 'claude' ? 30_000 : 15_000);
  });
  handle('local:pickFolder', async () => {
    const r = await dialog.showOpenDialog(localWin, { title: '选择项目文件夹', properties: ['openDirectory', 'createDirectory'] });
    return r.canceled ? null : r.filePaths[0];
  });
  handle('local:autostart', (on) => setAutostart(!!on));
  handle('local:openLogs', () => shell.openPath(path.join(homeDir(), 'logs')));
  handle('local:openWeb', () => ctx.showMain());
  handle('local:checkUpdate', () => updater.check(true));
  handle('local:applyUpdate', () => updater.apply());
  handle('local:unpair', async () => {
    if (host) await host.stop();
    host = null;
    status = null;
    try { fs.rmSync(configFile(), { force: true }); } catch {}
    writeLocal({ mode: null });
    pushState();
    return viewState();
  });
}

// ---------------- 对外 ----------------

function pairCodeArg(argv) {
  const a = (argv || []).find((x) => /^--pair-code=/.test(x));
  return a ? a.slice('--pair-code='.length).trim() : null;
}

async function handlePairArg(argv) {
  const code = pairCodeArg(argv);
  if (!code) return false;
  const w = openLocal('pairing');
  try {
    const r = await redeem(code);
    w.webContents.send('local:paired', r);
  } catch (err) {
    w.webContents.send('local:pairFailed', `安装码兑换失败：${err.message}`);
  }
  return true;
}

function init(c) {
  ctx = c;
  registerIpc();
  updater.init({ serverUrl: c.serverUrl, log: c.log, onChange: pushState, idle: () => !host || host.stopped || (status && status.running === 0), stopAgent: () => (host ? host.stop() : Promise.resolve()) });
  const st = readLocal();
  if (!st.mode) {
    if (configured()) writeLocal({ mode: 'agent' });
    else if (gitAgentDetected()) writeLocal({ mode: 'view', autoView: true });
  }
  const mode = readLocal().mode;
  if (mode === 'agent' && configured()) startHost();
  // 开机自启开着：旧的自启（后来又装上的）迁过来；只看网页模式开机启动时替 git 方式的接活程序启动
  if (c.atLogin) autostart.launchGitAgent(mode);
  if (mode && autostart.enabled()) void autostart.migrate(mode).catch((err) => ctx.log('autostart migrate failed', err.message));
  if (pairCodeArg(process.argv)) void handlePairArg(process.argv);
  else if (!mode) openLocal('welcome');
  return { firstRun: !mode };
}

function trayItems() {
  const s = summary();
  const u = updater.state();
  const mode = readLocal().mode;
  const items = [{ label: `${s.dot === 'on' ? '🟢' : s.dot === 'busy' ? '🟠' : '⚪️'} ${s.text}`, enabled: false }];
  if (status && status.machineName) items.push({ label: `　${status.machineName}`, enabled: false });
  items.push({ label: mode === 'agent' ? '本机设置…' : '用这台电脑接活…', click: () => openLocal(mode === 'agent' ? 'home' : 'welcome') });
  if (u.phase === 'manual') items.push({ label: `有新版本 ${u.version}：去下载安装…`, click: () => updater.apply() });
  else if (u.phase === 'ready') items.push({ label: `安装新版本 ${u.version}（会重启 Awen）`, click: () => updater.apply() });
  else if (u.phase === 'downloading') items.push({ label: `正在下载新版本 ${u.version}…`, enabled: false });
  return items;
}

async function beforeQuit() {
  stopPairing();
  if (host) await host.stop();
}

module.exports = { init, trayItems, openLocal, handlePairArg, beforeQuit, pairCodeArg, autostartEnabled: () => autostart.enabled(), setAutostart };
