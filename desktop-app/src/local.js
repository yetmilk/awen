// 本机接活：配对、首次向导、“本机”页、托盘状态。main.js 只做接线（init / trayItems / onSecondInstance）。
// 模式（userData/local.json 的 mode）：
//   agent  这台电脑用 App 接活（App 里跑接活程序，见 agenthost.js）
//   git    这台电脑用源码方式（git 仓库里的 agent）接活，由 App 启动、管着（见 gitagent.js）：以前它单独开机自启、隐藏运行，
//          App 打开时发现它就接管过来（停掉单独跑的、卸掉旧的隐藏自启），之后只有 App 在跑它，托盘里看得见
//   view   只用来看网页（没找到 git 接活程序，或者 local.json 里 gitHost: false 不让 App 接管）
//   未定    首次打开：弹向导
'use strict';

const { app, BrowserWindow, dialog, ipcMain, shell, Notification, clipboard } = require('electron');
const account = require('./local-account-main');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFile, spawn } = require('node:child_process');
const QR = require('qrcode-generator');
const { AgentHost } = require('./agenthost');
const updater = require('./appupdater');
const { trayUpdateItems, checkResultNote } = require('./update-menu');
const autostartMod = require('./autostart');
const gitagent = require('./gitagent');
const datadir = require('./datadir');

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
/** 数据目录（工人的工作目录、secrets 等）：用户选过就用选的，没选 = agent-home（和以前一样），见 datadir.js */
const dataDir = () => readLocal().dataDir || homeDir();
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
  if (!host || host.stopped) return { text: readLocal().mode === 'view' ? '只看网页（不干活）' : '还没设置好', dot: 'off' };
  if (!s && takeover) return { text: '正在接管原来单独运行的 Awen 电脑端…', dot: 'off' };
  // 旧版源码接活程序不报状态（没有本地通道）：进程在就算在跑
  if (!s && host.child && host instanceof gitagent.GitAgentHost && Date.now() - host.startedAt > 20_000) return { text: 'Awen 电脑端在运行（源码版）', dot: 'on' };
  if (!s) return { text: 'Awen 电脑端启动中…', dot: 'off' };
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
    applied: readLocal().applied || null, // 第 1 步“申请使用”交过了（local-account-main.js）
    username: readLocal().username || null, // “模型”区：找人共享时告诉对方的用户名
    hostname: os.hostname().replace(/\.local$/i, ''),
    platform: process.platform,
    appVersion: app.getVersion(),
    agentVersion: host && host.running ? (host.running.version === 'git' ? '源码版（git）' : host.running.version) : null,
    gitDir: readLocal().mode === 'git' ? (readLocal().gitAgent || {}).dir || null : null,
    // 更新后起不来、被自动退回的版本：本机页不把它当“最新”
    badVersions: host ? host.state().bad : [],
    status,
    summary: summary(),
    lastEvent,
    update: updater.state(),
    autostart: autostart.enabled(),
    // 首次设置时要不要先选数据目录（安装包版、Windows、新装的电脑）；本机页“数据目录”一栏
    askDataDir: askDataDir(),
    dataDir: { dir: dataDir(), isDefault: !readLocal().dataDir, free: (datadir.diskSpace(dataDir()) || {}).free ?? null, pendingRestart: dataRestartPending },
  };
}

// ---------------- 数据目录（datadir.js） ----------------

let dataRestartPending = false; // 换了数据目录、等手头的活干完再重启 Awen 电脑端
let pendingPairCode = null; // 安装码（--pair-code）启动、但要先选数据目录：选好再兑换

const askDataDir = () => readLocal().mode !== 'git' && datadir.needsAsk({ local: readLocal(), home: homeDir() });

/** 给接活程序的环境变量：选了别的目录才传（默认位置和以前一模一样）；以前的目录里还有工作目录的一起传，老工人接着用 */
function dataDirEnv() {
  const l = readLocal();
  const prev = (l.prevDataDirs || []).filter((d) => fs.existsSync(d) && datadir.countWorkdirs(d) > 0);
  return {
    ...(l.dataDir ? { ERRAND_DATA_DIR: l.dataDir } : {}),
    ...(prev.length ? { ERRAND_PREV_DATA_DIRS: prev.join(path.delimiter) } : {}),
  };
}

/** 设置页 / 首次选择页要的信息：各个盘、建议、当前目录 */
async function dataDirInfo() {
  const def = homeDir();
  const drives = (await datadir.listDrives()).map((d) => ({ ...d, dir: datadir.dirOnDrive(d, def) }));
  const sug = datadir.suggestDrive(drives);
  const cur = dataDir();
  return {
    current: cur, isDefault: !readLocal().dataDir, defaultDir: def, free: (datadir.diskSpace(cur) || {}).free ?? null,
    drives, suggested: sug ? sug.dir : def, ask: askDataDir(), pendingRestart: dataRestartPending,
    hosted: readLocal().mode === 'git' ? 'git' : null, warnFree: datadir.WARN_FREE,
    oldWorkdirs: (readLocal().prevDataDirs || []).map((d) => ({ dir: d, count: datadir.countWorkdirs(d) })).filter((x) => x.count > 0),
  };
}

/**
 * 选定数据目录（首次选择 / 设置里改）：校验 → 记进 local.json → 接活程序在跑就重启（有活在干就等干完）。
 * 旧目录：wt / wtpool 不搬、不删（老工人接着用原处那份）；secrets 等小文件复制到新目录（重启时、接活程序停下后再复制）。
 */
async function setDataDir(dir) {
  if (readLocal().mode === 'git') throw new Error('源码版 Awen 电脑端的数据目录在它自己的 config.json（dataDir）里改');
  const def = homeDir();
  const want = dir && !datadir.same(dir, def) ? datadir.atRoot(dir) : null; // 选回默认位置：不记路径；选了整个盘就用盘上的 AwenData
  const from = dataDir();
  if (want && !datadir.same(from, want) && (datadir.nested(from, want) || datadir.nested(want, from))) throw new Error('新目录不能在原来的数据目录里面（或反过来）：选一个不相干的文件夹');
  const v = datadir.validate(want || def, { create: true });
  if (!v.ok) throw new Error(v.error);
  const to = want ? v.dir : def;
  const changed = !datadir.same(from, to);
  const prevDataDirs = changed ? datadir.nextPrevDirs(readLocal().prevDataDirs, from, to) : readLocal().prevDataDirs || [];
  writeLocal({ dataDir: want ? v.dir : null, dataDirChosen: true, prevDataDirs });
  ctx.log('dataDir', `${from} -> ${to}`);
  let restart = 'none';
  if (changed) {
    if (host && !host.stopped && !(host instanceof gitagent.GitAgentHost)) {
      if (status && status.running > 0) { dataRestartPending = true; restart = 'pending'; }
      else { await restartForDataDir(from); restart = 'done'; }
    } else {
      try { datadir.copySmall(from, to); } catch (err) { ctx.log('dataDir copy failed', err.message); }
    }
  }
  pushState();
  const r = { dir: to, warn: v.warn || null, free: v.free, restart, oldWorkdirs: changed ? datadir.countWorkdirs(from) : 0, from };
  if (pendingPairCode) {
    const code = pendingPairCode;
    pendingPairCode = null;
    r.redeeming = true;
    redeem(code).then((x) => send('local:paired', x), (err) => send('local:pairFailed', `安装码兑换失败：${err.message}`));
  }
  return r;
}

/**
 * 接活程序把数据目录整个迁移到了 dir（设置页 → 迁移，agent/src/datamove.ts）：记进 local.json，不用重启（agent 已经切过去了）。
 * 旧目录已经搬空，不再算“以前的数据目录”。返回给接活程序的环境变量改动（null = 删掉），守护之后重启它时用。源码版自己写 config.json，返回 null。
 */
function dataDirSwitched(dir) {
  if (readLocal().mode === 'git' || !dir) return null;
  const from = dataDir();
  const isDef = datadir.same(dir, homeDir());
  const prevDataDirs = (readLocal().prevDataDirs || []).filter((d) => !datadir.same(d, from) && !datadir.same(d, dir));
  writeLocal({ dataDir: isDef ? null : path.resolve(dir), dataDirChosen: true, prevDataDirs });
  dataRestartPending = false;
  ctx.log('dataDir migrated', `${from} -> ${dir}`);
  pushState();
  const env = dataDirEnv();
  return { ERRAND_DATA_DIR: env.ERRAND_DATA_DIR || null, ERRAND_PREV_DATA_DIRS: env.ERRAND_PREV_DATA_DIRS || null };
}

/** 换了数据目录：停接活程序 → 把 secrets 等小文件复制到新目录 → 用新目录重新启动 */
let restarting = null;
function restartForDataDir(fromDir) {
  if (restarting) return restarting;
  dataRestartPending = false;
  restarting = (async () => {
    const was = host;
    const from = fromDir || (was && was.o && was.o.env && was.o.env.ERRAND_DATA_DIR) || homeDir();
    if (was) await was.stop();
    if (host === was) { host = null; status = null; }
    try { datadir.copySmall(from, dataDir()); } catch (err) { ctx.log('dataDir copy failed', err.message); }
    if (readLocal().mode === 'agent' && configured()) startHost();
    pushState();
  })().finally(() => { restarting = null; });
  return restarting;
}

// ---------------- 接活程序 ----------------

let takeover = false; // 正在接管单独跑着的 Awen 电脑端

/** kind：agent 安装包版（App 自带的接活程序）；git 源码版（spec 是 local.json 的 gitAgent，见 gitagent.js） */
function startHost(kind = 'agent', spec = null) {
  if (host && !host.stopped) return;
  if (kind !== 'git') dataRestartPending = false; // 新进程按 local.json 现在的数据目录起，不用再等重启
  const opts = kind === 'git'
    ? { dir: spec.dir, node: spec.node, env: { ...(spec.env || {}), PATH: [spec.env && spec.env.PATH, agentPath()].filter(Boolean).join(path.delimiter) }, takeover: () => stopStandalone(spec) }
    : { home: homeDir(), bundledDir: bundledDir(), execPath: process.execPath, env: { PATH: agentPath(), ...dataDirEnv() } };
  host = new (kind === 'git' ? gitagent.GitAgentHost : AgentHost)({
    ...opts,
    onStatus: (s) => {
      const was = status;
      status = s;
      if (dataRestartPending && s && s.running === 0) void restartForDataDir();
      if (!was || !s || was.online !== s.online || was.running !== s.running || (was.net && was.net.ok) !== (s.net && s.net.ok)) pushState();
      else if (localWin && !localWin.isDestroyed()) localWin.webContents.send('local:state', viewState());
    },
    onDataDirSwitched: (dir) => dataDirSwitched(dir),
    onDataDirProgress: (p) => { if (localWin && !localWin.isDestroyed()) localWin.webContents.send('local:dataDirProgress', p); },
    onEvent: (e) => {
      ctx.log('agent', JSON.stringify(e));
      if (e.t === 'takeover') {
        takeover = e.phase === 'start';
        if (e.phase === 'failed') notify('没能接管原来的 Awen 电脑端', '原来单独运行的 Awen 电脑端还占着（start.ps1 循环没停掉），Awen 过一分钟再试；也可以在任务管理器里结束它');
      }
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

async function apiGet(p) {
  const res = await fetch(new URL(p, ctx.serverUrl), { signal: AbortSignal.timeout(20_000) });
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
    if (what === 'claude' && code === 0 && host && !host.stopped) host.restart(); // 让 Awen 电脑端用上刚装的 Claude Code
  });
  return true;
}

// ---------------- 开机自启（autostart.js；托盘菜单和“本机”页共用这一个开关） ----------------

const autostart = autostartMod.create({ app, readLocal, writeLocal, userData, log: (...a) => ctx && ctx.log(...a) });

/** 开 / 关开机自动启动；打开时把旧的 git 方式自启（启动文件夹快捷方式、计划任务、launchd）迁过来，免得开机起两个 */
async function setAutostart(on) {
  const r = await autostart.set(!!on, readLocal().mode);
  pushState();
  if (r.left.length) notify('有旧的开机自启没能停用', r.left.map((x) => x.path).join('、') + '：可能要管理员权限，请手动停用，免得开机起两个 Awen 电脑端');
  return !!on;
}

// ---------------- 接管源码版（git）接活程序（gitagent.js） ----------------

/** 能不能接管这台电脑上真的接活程序：用户 / 环境变量不让就不动；测试（假登录项）里只在明确要求时才动 */
function mayAdopt() {
  if (process.env.ERRAND_NO_GIT_HOST === '1' || readLocal().gitHost === false) return false;
  if (process.env.ERRAND_FAKE_LOGIN_ITEM === '1' && process.env.ERRAND_GIT_HOST_TEST !== '1') return false;
  return IS_WIN || IS_MAC;
}

function stopStandalone(spec) {
  return gitagent.stopStandalone({ dirs: [spec.dir], plists: spec.plist ? [spec.plist] : [], log: (...a) => ctx.log(...a) });
}

function startGitHost() {
  const spec = readLocal().gitAgent;
  if (!spec || !gitagent.isAgentDir(spec.dir)) {
    notify('找不到源码版 Awen 电脑端', `${(spec && spec.dir) || '?'} 不在了：这台电脑现在没在干活。打开“本机设置”看看`);
    return false;
  }
  const node = gitagent.findNode(spec, agentPath());
  if (!node) {
    notify('找不到 node', '源码版 Awen 电脑端要用系统装的 Node.js，没找到：这台电脑现在没在干活');
    return false;
  }
  startHost('git', { ...spec, node });
  return true;
}

/**
 * 发现单独跑的源码版接活程序就接管过来（只看网页 / 还没设置的电脑，App 每次启动时看一次；幂等）：
 * 记下怎么跑它 → 停用旧的隐藏自启（启动文件夹快捷方式、计划任务、launchd）→ 开机自启改由 App 负责 → App 启动它
 * （单独跑着的那个在启动前由 GitAgentHost 请它收尾退出，见 gitagent.stopStandalone）→ 第一次弹一个说明。
 */
async function adoptGitAgent() {
  if (!mayAdopt()) return false;
  const legacy = await autostart.legacy();
  const spec = await gitagent.discover({ legacy, gitStarter: readLocal().gitStarter });
  if (!spec) return false;
  const node = gitagent.findNode(spec, agentPath());
  if (!node) {
    ctx.log('adopt: 找不到 node，不接管', spec.dir);
    return false;
  }
  if (readLocal().mode === 'agent' || readLocal().mode === 'git') return false; // 这期间配了对 / 已经接管了
  writeLocal({ mode: 'git', gitAgent: { dir: spec.dir, node, env: spec.env || {}, ...(spec.plist ? { plist: spec.plist } : {}), from: spec.from }, adoptedAt: Date.now(), modeBeforeAdopt: readLocal().mode || null });
  const moved = await autostart.migrate('git', { force: true }).catch((err) => ({ moved: [], left: [{ path: '?', error: err.message }] }));
  // 以前它是开机就接活的：开机自启默认打开，改由 App 负责（用户以后关掉的就以用户为准，不再动）
  const firstAuto = !readLocal().autostartAsked;
  if (firstAuto) {
    writeLocal({ autostartAsked: true });
    await autostart.set(true, 'git').catch(() => {});
  }
  startGitHost();
  pushState();
  if (localWin && !localWin.isDestroyed()) localWin.webContents.send('local:goto', 'home');
  if (!readLocal().adoptNoticeShown) {
    writeLocal({ adoptNoticeShown: true });
    const lines = [
      '· 托盘（Mac 是菜单栏）里的 Awen 图标会一直在，点开能看到干活状态。',
      '· 关掉窗口不会停止干活；在托盘菜单里点“退出”才会停。',
      `· 开机自动启动：${autostart.enabled() ? '已打开' : '关着'}（托盘菜单里随时可以改）。`,
      ...(moved.moved.length ? [`· 已停用原来的隐藏自启：${moved.moved.map((m) => path.basename(m.path)).join('、')}（备份在 ${path.join(userData(), 'autostart-backup')}）。`] : []),
      ...(moved.left.length ? [`· 这些没能停用，请手动停用：${moved.left.map((m) => m.path).join('、')}`] : []),
      `· 程序目录：${spec.dir}，数据目录和配置都不变。`,
    ];
    void dialog.showMessageBox({ type: 'info', title: 'Awen', message: 'Awen 现在接管这台电脑的电脑端', detail: `原来在后台单独运行、开机隐藏自启的 Awen 电脑端，现在由 Awen 启动和管理。\n\n${lines.join('\n')}`, buttons: ['知道了', '打开本机设置'], defaultId: 0, noLink: true })
      .then((r) => { if (r.response === 1) openLocal('home'); }).catch(() => {});
  }
  return true;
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
  // 第 1 步分流：凭邀请注册并接上这台电脑 / 申请使用（local-account-main.js）
  account.register(handle, { api, apiGet, deviceInfo, finishPairing, readLocal, writeLocal, clipboard });
  handle('local:setMode', (mode) => {
    if (mode !== 'view' && mode !== 'agent') throw new Error('bad mode');
    writeLocal({ mode });
    if (readLocal().mode === 'git' && mode === 'agent') throw new Error('这台电脑已经在用源码版干活（由 Awen 管理）');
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
    // connect：“模型”区里点的 Codex / Gemini 安装、登录（电脑端 localmodels.ts 再按名单查一遍）
    const allowed = ['add_project', 'remove_project', 'claude', 'claude_select', 'update_now', 'status', 'connect'];
    if (!req || !allowed.includes(req.t)) throw new Error('bad request');
    if (!host || host.stopped) throw new Error('Awen 电脑端没在运行');
    return host.request(req, req.t === 'claude' ? 30_000 : req.t === 'connect' ? 120_000 : 15_000).catch((err) => {
      if (req.t === 'connect' && /未知请求/.test(err.message)) throw new Error('电脑端是旧版，还不能在这里接：等它自动更新，或在手机「设置 › AI 模型」里接');
      throw err;
    });
  });
  handle('local:pickFolder', async () => {
    const r = await dialog.showOpenDialog(localWin, { title: '选择项目文件夹', properties: ['openDirectory', 'createDirectory'] });
    return r.canceled ? null : r.filePaths[0];
  });
  handle('local:autostart', (on) => setAutostart(!!on));
  handle('local:dataDirInfo', () => dataDirInfo());
  handle('local:checkDataDir', (dir) => datadir.validate(dir && datadir.atRoot(String(dir))));
  handle('local:setDataDir', (dir) => setDataDir(dir == null ? null : String(dir)));
  // 迁移数据目录（整个搬到别的盘，agent 内置：等工人 → 复制 → 核对 → 修正 worktree → 切换 → 删旧；失败回滚）、清理半成品 worktree
  const agentReq = (req, ms) => {
    if (!host || host.stopped) throw new Error('Awen 电脑端没在运行');
    return host.request(req, ms);
  };
  handle('local:dataDirStatus', (sizes) => agentReq({ t: 'datadir_status', sizes: sizes !== false }, 10 * 60_000));
  handle('local:dataDirMigrate', (target, scope, waitMinutes) =>
    agentReq({ t: 'datadir_migrate', target: String(target || ''), scope: scope === 'worktrees' ? 'worktrees' : 'all', ...(typeof waitMinutes === 'number' ? { waitMinutes } : {}) }, 24 * 3600_000));
  handle('local:worktreeCleanup', () => agentReq({ t: 'worktree_cleanup' }, 10 * 60_000));
  handle('local:pickDataDir', async () => {
    const r = await dialog.showOpenDialog(localWin, { title: '选择数据目录（执行 AI 的工作目录放这里）', defaultPath: dataDir(), properties: ['openDirectory', 'createDirectory'] });
    return r.canceled ? null : r.filePaths[0];
  });
  handle('local:openLogs', openLogs);
  // “模型”区：Codex 设备码登录页、Google 登录页在默认浏览器里打开（只放行 https）
  handle('local:openUrl', (u) => {
    const url = new URL(String(u || ''));
    if (url.protocol !== 'https:') throw new Error('bad url');
    return shell.openExternal(url.href);
  });
  handle('local:openWeb', () => ctx.showMain());
  handle('local:checkUpdate', () => updater.check(true));
  handle('local:applyUpdate', (force) => updater.apply({ force: force === true }));
  handle('local:cancelUpdate', () => updater.cancel());
  handle('local:updateNow', () => updater.updateNow());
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
  // 新装的电脑还没选数据目录：先选（选好后 setDataDir 接着兑换安装码），免得接活程序先在默认位置跑起来
  if (askDataDir()) {
    pendingPairCode = code;
    openLocal('datadir');
    return true;
  }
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
  // 还没配对的电脑：开起来几秒就查一次更新（不等 60 秒），配对页好直接提示新版本
  updater.init({ serverUrl: c.serverUrl, log: c.log, onChange: pushState, firstCheckMs: configured() || readLocal().mode === 'git' ? undefined : 3000, holdAuto: () => !configured() && readLocal().mode !== 'git' && !!localWin && !localWin.isDestroyed() && localWin.isVisible(), idle: () => !host || host.stopped || (status && status.running === 0), stopAgent: () => (host ? host.stop() : Promise.resolve()) });
  const st = readLocal();
  if (!st.mode) {
    if (configured()) writeLocal({ mode: 'agent' });
    else if (gitAgentDetected()) writeLocal({ mode: 'view', autoView: true });
  }
  // 改了主意不让 App 管源码版接活程序（gitHost: false / ERRAND_NO_GIT_HOST=1）：回到只看网页
  if (readLocal().mode === 'git' && !mayAdopt()) writeLocal({ mode: 'view' });
  const mode = readLocal().mode;
  if (mode === 'agent' && configured()) startHost();
  if (mode === 'git') startGitHost();
  // 开机自启开着：旧的自启（后来又装上的）迁过来；只看网页模式（不让 App 接管时）开机启动时替 git 方式的接活程序启动。
  // 源码版由 App 管着（git）：旧的隐藏自启不管开关都停掉（幂等，已经挪走的找不到）
  if (c.atLogin) autostart.launchGitAgent(mode);
  if (mode && (autostart.enabled() || mode === 'git')) void autostart.migrate(mode, { force: mode === 'git' }).catch((err) => ctx.log('autostart migrate failed', err.message));
  // 不是 App 在接活：有单独跑的源码版接活程序就接管过来（git 方式的电脑装上 / 升级到这个版本的 App 时走这里）
  if (mode !== 'agent' && mode !== 'git') void adoptGitAgent().catch((err) => ctx.log('adopt git agent failed', err.message));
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
  if (mode === 'git') items.push({ label: '　源码版 Awen 电脑端，由 Awen 管理', enabled: false });
  const on = mode === 'agent' || mode === 'git';
  items.push({ label: on ? '本机设置…' : '让 Awen 用这台电脑干活…', click: () => openLocal(on ? 'home' : 'welcome') });
  items.push(...trayUpdateItems(u, {
    apply: () => void updater.apply(),
    updateNow: () => void updater.updateNow(),
    // 托盘里查完弹一条通知说结果（菜单关了看不到）
    check: () => void updater.check(true).then((r) => { const n = checkResultNote(r); if (n && ctx.notify) ctx.notify(n); }),
  }));
  return items;
}

async function beforeQuit() {
  stopPairing();
  if (host) await host.stop();
}

/** 一次性的提示：key 第一次问返回 true（记在 local.json 的 shown 里） */
function once(key) {
  const shown = readLocal().shown || {};
  if (shown[key]) return false;
  writeLocal({ shown: { ...shown, [key]: Date.now() } });
  return true;
}

/** 退出前提示用：现在在不在接活、在干几件事 */
function agentInfo() {
  return { running: !!(host && !host.stopped), busy: (status && status.running) || 0 };
}

// 外部网页无需、也不能读取本机配置、令牌或本地路径。
function settingsInfo(username) {
  const cfg = readLocal();
  const machineId = cfg.mode === 'git' ? status?.machineId :
    cfg.mode === 'agent' && cfg.username === username ? status?.machineId || cfg.machineId : undefined;
  return { machineId, version: app.getVersion(), mode: cfg.mode, autostart: autostart.enabled() };
}
const openLogs = () => shell.openPath(readLocal().mode === 'git' && readLocal().gitAgent ? path.join(readLocal().gitAgent.dir, '.local') : path.join(homeDir(), 'logs'));

module.exports = { settingsInfo, openLogs, init, trayItems, openLocal, handlePairArg, beforeQuit, pairCodeArg, autostartEnabled: () => autostart.enabled(), setAutostart, agentInfo, once };
