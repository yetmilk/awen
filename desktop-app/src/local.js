// 本机接活：配对、首次向导、“本机”页、托盘状态。main.js 只做接线（init / trayItems / onSecondInstance）。
// 模式（userData/local.json 的 mode）：
//   agent  这台电脑用 App 接活（App 里跑接活程序，见 agenthost.js）
//   git    这台电脑用源码方式（git 仓库里的 agent）接活，由 App 启动、管着（见 gitagent.js）：以前它单独开机自启、隐藏运行，
//          App 打开时发现它就接管过来（停掉单独跑的、卸掉旧的隐藏自启），之后只有 App 在跑它，托盘里看得见
//   view   只用来看网页（没找到 git 接活程序，或者 local.json 里 gitHost: false 不让 App 接管）
//   未定    首次打开：不弹本机页，就是网页的登录页；登录后点“接上这台电脑”（pairHere），或从登录页 / 托盘进本机页用 6 位数
'use strict';

const { app, BrowserWindow, dialog, ipcMain, shell, Notification, clipboard, powerSaveBlocker, powerMonitor } = require('electron');
const account = require('./local-account-main');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFile, spawn } = require('node:child_process');
const QR = require('qrcode-generator');
const { AgentHost, buildOf } = require('./agenthost');
const updater = require('./appupdater');
const { trayUpdateItems, checkResultNote } = require('./update-menu');
const autostartMod = require('./autostart');
const powerkeepMod = require('./powerkeep');
const gitagent = require('./gitagent');
const gitconvert = require('./gitconvert');
const datadir = require('./datadir');
const { embed } = require('./local-embed');
const binding = require('./binding');

const IS_MAC = process.platform === 'darwin';
const IS_WIN = process.platform === 'win32';

let safety = {};
function setSafety(policy) { safety = policy; }
const gitAllowed = (spec) => safety.system || (safety.git && spec?.dir === safety.git && !spec.plist);
let ctx = null; // { serverUrl: URL, log, rebuildTray, showMain }
let host = null;
let localWin = null;
let status = null;
let lastEvent = null;
let pairing = null; // { secret, name, view: { code, url, expiresAt, qr }, timer }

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
/** 接着账号：配置里有令牌（断开账号以后配置还在，只是没令牌） */
const configured = () => !!binding.read(configFile()).agentToken;
/** 真正在用的那份配置：源码版在它自己的目录里 */
const activeConfig = () => { const l = readLocal(); return l.mode === 'git' && l.gitAgent ? path.join(l.gitAgent.dir, 'config.json') : configFile(); };
/** 断开了账号、等着接到别的账号 */
const unbound = () => ['agent', 'git'].includes(readLocal().mode) && fs.existsSync(activeConfig()) && !binding.read(activeConfig()).agentToken;
/** 数据目录（工人的工作目录、secrets 等）：用户选过就用选的，没选 = agent-home（和以前一样），见 datadir.js */
const dataDir = () => readLocal().dataDir || homeDir();
const bundledDir = () => (app.isPackaged ? path.join(process.resourcesPath, 'agent') : path.join(__dirname, '..', 'build', 'agent', `${process.platform}-${process.arch}`));

/** 这台电脑是不是已经用 git 方式（命令行 agent）接入了：是就别再起一个，免得两个接活程序抢 */
function gitAgentDetected() {
  if (!safety.system) return false;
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
  if (unbound()) return { text: '没有接到账号', dot: 'off' };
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
    // 断开了账号的安装包版：和还没接过一样，从“让 Awen 用这台电脑干活”重新走
    mode: (readLocal().mode === 'agent' && unbound() ? null : readLocal().mode) || null,
    unbound: unbound(),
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
    keepAwake: powerKeep.enabled(),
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

let loopLock = null;
let announceConverted = false; // 刚从源码版转过来：连上服务器了才告诉用户
let takeover = false; // 正在接管单独跑着的 Awen 电脑端

/** kind：agent 安装包版（App 自带的接活程序）；git 源码版（spec 是 local.json 的 gitAgent，见 gitagent.js） */
function startHost(kind = 'agent', spec = null) {
  if (kind === 'git' && !gitAllowed(spec)) return;
  if (kind !== 'git' && !safety.system) {
    if (!safety.bundled) return;
    const url = JSON.parse(fs.readFileSync(configFile(), 'utf8')).relayUrl;
    if (!require('./runtime-safety').loopback(url) || new URL(url).host !== ctx.serverUrl.host) return;
  }
  if (host && !host.stopped) return;
  // 源码版转过来的 Windows 电脑：一直拿着 start.ps1 的互斥锁，停不掉的旧计划任务也起不来第二个
  if (kind !== 'git' && IS_WIN && safety.system && readLocal().convertedFrom && !loopLock) {
    loopLock = gitagent.holdMutex().then((h) => { if (!h.held) loopLock = null; return h; });
  }
  if (kind !== 'git') dataRestartPending = false; // 新进程按 local.json 现在的数据目录起，不用再等重启
  const opts = kind === 'git'
    ? { dir: spec.dir, node: spec.node, env: { ...(spec.env || {}), ERRAND_APP_VERSION: app.getVersion(), ERRAND_APP_PUSH: '1', PATH: [spec.env && spec.env.PATH, agentPath()].filter(Boolean).join(path.delimiter) }, takeover: () => stopStandalone(spec) }
    : { home: homeDir(), bundledDir: bundledDir(), execPath: process.execPath, env: { ...(readLocal().agentEnv || {}), ERRAND_APP_VERSION: app.getVersion(), ERRAND_APP_PUSH: '1', PATH: agentPath(), ...dataDirEnv() } };
  host = new (kind === 'git' ? gitagent.GitAgentHost : AgentHost)({
    ...opts,
    onStatus: (s) => {
      const was = status;
      status = s;
      // 在别处断开 / 接到了别的账号（电脑端自己换的令牌）：跟着改记下的账号
      if (s && s.online && s.username && s.username !== readLocal().username) writeLocal({ username: s.username, machineId: s.machineId });
      if (s && s.online) flushPendingUpdateLogs();
      if (s && s.online && announceConverted) {
        announceConverted = false;
        notify('这台电脑已改用 Awen App 干活', '原来的源码版电脑端已停用，项目、账号和在做的事项都保留。');
      }
      if (was && s && !agentIdle(was) && agentIdle(s)) updater.idleNow();
      if (dataRestartPending && s && s.running === 0) void restartForDataDir();
      if (!was || !s || was.online !== s.online || was.running !== s.running || (was.net && was.net.ok) !== (s.net && s.net.ok)) pushState();
      else if (localWin && !localWin.isDestroyed()) localWin.webContents.send('local:state', viewState());
    },
    onDataDirSwitched: (dir) => dataDirSwitched(dir),
    onAppRelease: (m) => void updater.pushed({ version: String(m.version || ''), retry: m.retry === true, free: m.free === true }).catch((err) => ctx.log('app release push failed', err.message)),
    onDataDirProgress: (p) => { if (localWin && !localWin.isDestroyed()) localWin.webContents.send('local:dataDirProgress', p); },
    onEvent: (e) => {
      ctx.log('agent', JSON.stringify(e));
      if (e.t === 'switched') updater.noteAuto(); // 接活程序刚换了新版：外壳今天不再自动重启一次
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
  const cfg = binding.read(activeConfig());
  const l = readLocal();
  const prev = cfg.machineId || l.machineId;
  return {
    hostname: os.hostname(),
    machineName: String(machineName || '').trim() || os.hostname().replace(/\.local$/i, ''),
    os: `${IS_MAC ? 'macOS' : IS_WIN ? 'Windows' : process.platform} ${os.release()}`,
    ...(prev ? { machineId: prev } : {}),
    homes: binding.homes(cfg, l.mode === 'git' ? {} : l),
  };
}

/** 拿到令牌：写 agent 配置、切到接活模式、启动接活程序。原来接在别的账号上的：把那边的收掉（relay 的 unbind.ts），不留一台连不上的电脑 */
async function finishPairing(r) {
  stopPairing();
  const git = readLocal().mode === 'git';
  const file = activeConfig();
  const old = binding.read(file);
  const l = readLocal();
  let was;
  // 趁旧的还连着先收掉原来那边（在干的事项停好、暂停），再停进程、写新令牌：反过来的话旧进程可能把刚写的清掉
  if (old.agentToken && old.agentToken !== r.agentToken)
    was = await binding.release(old, { to: r.agentToken }).catch((err) => { if (err.status !== 401) ctx.log('release old account failed', err.message); });
  if (host) await host.stop();
  binding.bind(file, r, git ? {} : l, was); // 源码版的账号只认它自己配置里写的
  writeLocal({ ...(git ? {} : { mode: 'agent' }), machineId: r.machineId, username: r.username, pairedAt: Date.now() });
  powerKeep.sync();
  if (git) startGitHost();
  else startHost();
  // 开机自启不在这里悄悄打开：向导最后一步（项目页）有“开机自动启动”勾选框，用户点“完成”时按他选的设（local-ui.js finish）
  pushState();
  return { machineId: r.machineId, machineName: r.machineName, username: r.username };
}

function stopPairing() {
  if (pairing) clearTimeout(pairing.timer);
  pairing = null;
}

/**
 * 要一个 6 位数。手上那个还能用就接着用它（收起配对页去网页填数、再回来看，数字不变）；fresh = 点了“换一个”，一定换新的。
 * 排队执行：同时要两次时，页面上显示的和这里在等的始终是同一个。
 */
let pairQueue = Promise.resolve();
function startPairing(machineName, fresh) {
  const p = pairQueue.then(() => {
    const name = deviceInfo(machineName).machineName;
    if (!fresh && pairing && pairing.name === name && pairing.view.expiresAt - Date.now() > 60_000) return pairing.view;
    return requestPairing(machineName);
  });
  pairQueue = p.catch(() => {});
  return p;
}

async function requestPairing(machineName) {
  stopPairing();
  const r = await api('/api/pair/start', deviceInfo(machineName));
  const q = QR(0, 'M');
  q.addData(r.url);
  q.make();
  const view = { code: r.code, url: r.url, expiresAt: r.expiresAt, qr: q.createDataURL(5, 8) };
  pairing = { secret: r.secret, name: deviceInfo(machineName).machineName, view };
  const poll = async () => {
    if (!pairing || pairing.secret !== r.secret) return;
    try {
      const p = await api('/api/pair/poll', { secret: r.secret });
      if (!pairing || pairing.secret !== r.secret) return;
      if (p.status === 'approved') {
        const auto = pairing.autostart;
        const done = await finishPairing(p);
        if (auto) void setAutostart(true).catch((err) => ctx.log('autostart failed', err.message));
        // 本机页开着（在那儿出的 6 位数）就接着第 2 步；没开着（网页里点的“接上这台电脑”）就留在网页，接模型等在聊天里引导
        return send('local:paired', done);
      }
      if (p.status === 'rejected') { stopPairing(); return send('local:pairRenew', '刚才那个数被点了“不是我的”，已换新的'); }
      if (p.status === 'expired') { stopPairing(); return send('local:pairRenew', '刚才那个数过期了，已换新的'); }
    } catch (err) {
      ctx.log('poll', err.message);
    }
    if (pairing) pairing.timer = setTimeout(poll, 2000);
  };
  pairing.timer = setTimeout(poll, 2000);
  return view;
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

const autostart = autostartMod.create({ policy: () => safety, app, readLocal, writeLocal, userData, log: (...a) => ctx && ctx.log(...a) });

/** 开 / 关开机自动启动；打开时把旧的 git 方式自启（启动文件夹快捷方式、计划任务、launchd）迁过来，免得开机起两个 */
async function setAutostart(on) {
  const r = await autostart.set(!!on, readLocal().mode);
  pushState();
  if (r.left.length) notify('有旧的开机自启没能停用', r.left.map((x) => x.path).join('、') + '：可能要管理员权限，请手动停用，免得开机起两个 Awen 电脑端');
  return !!on;
}

// ---------------- 防休眠与唤醒立连（powerkeep.js；托盘、本机页、网页设置页共用） ----------------

const powerKeep = powerkeepMod.create({
  powerSaveBlocker,
  powerMonitor,
  readLocal,
  writeLocal,
  shouldHold: () => {
    const m = readLocal().mode;
    return m === 'agent' || m === 'git';
  },
  onWake: (reason) => {
    updater.wake();
    if (host && !host.stopped && typeof host.reconnect === 'function') host.reconnect(reason);
  },
  log: (...a) => ctx && ctx.log(...a),
});

function setKeepAwake(on) {
  const val = powerKeep.setEnabled(!!on);
  pushState();
  return val;
}

function notifyOnline() {
  powerKeep.triggerWake('online');
}

// ---------------- 外壳更新日志上报（通过 agent 转 relay 落日志，方便排查更新/掉线） ----------------

const pendingUpdateLogs = [];
function sendUpdateLogToAgent(ev) {
  if (!host || host.stopped || !status || !status.online) return false;
  void host.request({ t: 'app_update_log', ...ev }, 5000).catch(() => {});
  return true;
}
function reportShellUpdateLog(ev) {
  if (!ev || typeof ev !== 'object') return;
  if (!sendUpdateLogToAgent(ev)) {
    pendingUpdateLogs.push(ev);
    if (pendingUpdateLogs.length > 5) pendingUpdateLogs.shift();
  }
}
function flushPendingUpdateLogs() {
  while (pendingUpdateLogs.length && sendUpdateLogToAgent(pendingUpdateLogs[0])) {
    pendingUpdateLogs.shift();
  }
}

// ---------------- 接管源码版（git）接活程序（gitagent.js） ----------------

/** 能不能接管这台电脑上真的接活程序：用户 / 环境变量不让就不动；测试（假登录项）里只在明确要求时才动 */
function mayAdopt() {
  if (!safety.system && !safety.git) return false;
  if (process.env.ERRAND_NO_GIT_HOST === '1' || readLocal().gitHost === false) return false;
  if (process.env.ERRAND_FAKE_LOGIN_ITEM === '1' && process.env.ERRAND_GIT_HOST_TEST !== '1') return false;
  return IS_WIN || IS_MAC;
}

function stopStandalone(spec, handoff = false) {
  if (!gitAllowed(spec)) throw Error('禁止接管');
  return gitagent.stopStandalone({ policy: safety, handoff, dirs: [spec.dir], plists: spec.plist ? [spec.plist] : [], log: (...a) => ctx.log(...a) });
}

/**
 * 源码版转成安装包版（gitconvert.js）：App 启动时发现源码版，或者以前接管过源码版的，都转。以后这台电脑只跑 App 带的电脑端。
 * 先写好新配置 → 请源码版交接退出（在跑的执行不停，新的接回去）→ 记下源码版不再跑、挪走旧的开机自启 → 起安装包版。
 * 源码版的配置读不出来就什么都不动，返回 false。
 */
async function convertGitAgent(spec) {
  let p;
  try {
    if (!buildOf(bundledDir())) throw new Error('App 自带的电脑端坏了，重新安装 Awen');
    p = gitconvert.plan(spec);
    gitconvert.writeConfig(configFile(), p.config);
  } catch (err) {
    ctx.log('convert git agent failed', err.message);
    notify('没能换成安装包版的 Awen 电脑端', err.message);
    return false;
  }
  takeover = true;
  pushState();
  try {
    const r = await stopStandalone(spec, true);
    if (r.left) {
      fs.rmSync(configFile(), { force: true });
      ctx.log('convert git agent: 源码版停不掉', JSON.stringify(r));
      notify('没能换成安装包版的 Awen 电脑端', '原来的源码版还在运行、停不掉。重启电脑后再打开 Awen 会再试。');
      return false;
    }
    gitconvert.markMoved(spec.dir);
    writeLocal(p.local);
    const moved = await autostart.migrate('agent', { force: true }).catch((err) => ({ left: [{ path: err.message }] }));
    if (moved.left.length) notify('有旧的开机自启没能停用', `${moved.left.map((x) => x.path).join('、')}：可能要管理员权限，请手动停用`);
    if (!readLocal().autostartAsked) {
      writeLocal({ autostartAsked: true });
      await autostart.set(true, 'agent').catch(() => {});
    }
  } finally {
    takeover = false;
  }
  announceConverted = true;
  startHost();
  powerKeep.sync();
  pushState();
  ctx.log('converted git agent', spec.dir);
  return true;
}

function startGitHost() {
  const spec = readLocal().gitAgent;
  if (!mayAdopt() || !gitAllowed(spec)) return false;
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
  if (!spec || !gitAllowed(spec)) return false;
  if (safety.system) return ['agent', 'git'].includes(readLocal().mode) ? false : convertGitAgent(spec);
  const node = gitagent.findNode(spec, agentPath());
  if (!node) {
    ctx.log('adopt: 找不到 node，不接管', spec.dir);
    return false;
  }
  if (readLocal().mode === 'agent' || readLocal().mode === 'git') return false; // 这期间配了对 / 已经接管了
  writeLocal({ mode: 'git', gitAgent: { dir: spec.dir, node, env: spec.env || {}, ...(spec.plist ? { plist: spec.plist } : {}), from: spec.from }, adoptedAt: Date.now(), modeBeforeAdopt: readLocal().mode || null });
  powerKeep.sync();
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
  // 收进主窗口：在主窗口里铺一层（local-embed.js），不再弹第二个独立窗口；主窗口没有时（极少）才退回独立小窗
  if (ctx && ctx.mainWin) {
    ctx.showMain();
    const main = ctx.mainWin();
    if (main && !main.isDestroyed()) {
      localWin = embed({
        win: main, preload: path.join(__dirname, 'local-preload.js'), file: path.join(__dirname, 'local.html'), hash: page, isMac: IS_MAC,
        onClosed: () => { localWin = null; }, // 不停配对：用户收起来多半就是去网页上填这个数
      });
      return localWin;
    }
  }
  localWin = new BrowserWindow({
    width: 480, height: 720, minWidth: 380, minHeight: 560,
    title: 'Awen · 本机', show: false, autoHideMenuBar: true,
    backgroundColor: '#F4EFE4',
    webPreferences: { preload: path.join(__dirname, 'local-preload.js'), contextIsolation: true, nodeIntegration: false, sandbox: true },
  });
  localWin.loadFile(path.join(__dirname, 'local.html'), page ? { hash: page } : undefined);
  localWin.once('ready-to-show', () => localWin.show());
  localWin.on('closed', () => { localWin = null; });
  localWin.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  localWin.webContents.on('will-navigate', (e) => e.preventDefault());
  return localWin;
}

/** 登录页的“用 6 位数接这台电脑”：已经接上的（刚用 6 位数接完又点）就看本机页，别再问要不要干活 */
const openPair = () => openLocal(['agent', 'git'].includes(readLocal().mode) && !unbound() ? 'home' : 'welcome');

/** 收起“本机”页（主窗口里的那一层），回到网页 */
function closeLocal() {
  if (!localWin || localWin.isDestroyed()) return;
  localWin.close();
}
/** 选文件夹对话框挂在哪个窗口上 */
const dialogParent = () => (localWin && localWin.window) || localWin;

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
  handle('local:pairStart', (name, fresh) => startPairing(name, fresh === true));
  handle('local:pairStop', () => stopPairing());
  handle('local:redeem', (code, name) => redeem(String(code || ''), name));
  handle('local:login', async (u, p, name) => finishPairing(await api('/api/pair/login', { ...deviceInfo(name), username: u, password: p })));
  // 第 1 步分流：凭邀请注册并接上这台电脑 / 申请使用（local-account-main.js）
  account.register(handle, { api, apiGet, deviceInfo, finishPairing, readLocal, writeLocal, clipboard });
  handle('local:setMode', (mode) => {
    if (mode !== 'view' && mode !== 'agent') throw new Error('bad mode');
    writeLocal({ mode });
    if (readLocal().mode === 'git' && mode === 'agent') throw new Error('这台电脑已经在用源码版干活（由 Awen 管理）');
    if (mode === 'view') stopPairing();
    if (mode === 'view' && host) host.stop();
    if (mode === 'agent' && configured()) startHost();
    powerKeep.sync();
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
    const r = await dialog.showOpenDialog(dialogParent(), { title: '选择项目文件夹', properties: ['openDirectory', 'createDirectory'] });
    return r.canceled ? null : r.filePaths[0];
  });
  handle('local:autostart', (on) => setAutostart(!!on));
  handle('local:keepAwake', (on) => setKeepAwake(!!on));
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
    const r = await dialog.showOpenDialog(dialogParent(), { title: '选择数据目录（执行 AI 的工作目录放这里）', defaultPath: dataDir(), properties: ['openDirectory', 'createDirectory'] });
    return r.canceled ? null : r.filePaths[0];
  });
  handle('local:openLogs', openLogs);
  // “模型”区：Codex 设备码登录页、Google 登录页在默认浏览器里打开（只放行 https）
  handle('local:openUrl', (u) => {
    const url = new URL(String(u || ''));
    if (url.protocol !== 'https:') throw new Error('bad url');
    return shell.openExternal(url.href);
  });
  handle('local:openWeb', () => { closeLocal(); ctx.showMain(); });
  handle('local:close', () => closeLocal());
  handle('local:checkUpdate', () => updater.check(true));
  handle('local:applyUpdate', (force) => updater.apply({ force: force === true }));
  handle('local:cancelUpdate', () => updater.cancel());
  handle('local:updateNow', () => updater.updateNow());
  handle('local:unpair', () => unpair());
}

/**
 * 在这台电脑上断开当前账号，不用原账号同意：告诉服务器收尾（从原账号里拿掉、在干的事项停下）→ 停下电脑端 → 清掉本机令牌。
 * 服务器连不上也照样断开，返回 offline。源码版接着由 App 管着，等接到新账号。
 */
async function unpair() {
  const file = activeConfig();
  const git = readLocal().mode === 'git';
  const old = binding.read(file);
  stopPairing();
  let offline = false;
  const was = old.agentToken ? await binding.release(old).catch((err) => { offline = err.status !== 401; ctx.log('release failed', err.message); }) : undefined;
  if (host) await host.stop();
  host = null;
  status = null;
  binding.unbind(file, git ? {} : readLocal(), was);
  writeLocal({ username: null, ...(git ? {} : { mode: null }) });
  if (git) startGitHost();
  powerKeep.sync();
  pushState();
  return { ...viewState(), offline };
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

/** 接活程序手上没活、也没在迁移数据目录；老接活程序不报 idle，只看在跑几件 */
const agentIdle = (s) => s.running === 0 && s.idle !== false;

function init(c) {
  ctx = c;
  const startedAt = Date.now();
  registerIpc();
  // 还没配对的电脑：开起来几秒就查一次更新（不等 60 秒），配对页好直接提示新版本
  updater.init({
    serverUrl: c.serverUrl,
    log: c.log,
    onChange: pushState,
    onUpdateLog: reportShellUpdateLog,
    firstCheckMs: configured() || readLocal().mode === 'git' ? undefined : 3000,
    // 还没接上：本机页开着，或者第一次用、刚打开半小时内窗口开着（可能正切出去复制邀请链接），都不自动重启
    holdAuto: () => !configured() && readLocal().mode !== 'git' && ((!!localWin && !localWin.isDestroyed() && localWin.isVisible()) || (!readLocal().mode && Date.now() - startedAt < 30 * 60_000 && !!c.mainWin?.()?.isVisible())),
    idle: () => !takeover && (!host || host.stopped || (status && agentIdle(status))),
    // 在跑的执行能不能交给会话服务、换完外壳再接回来：Mac 上换掉 .app 不影响已经在跑的进程；Windows 上安装时要结束安装目录里的所有进程，只能等空闲
    handoff: () => IS_MAC && !takeover && !!(status && status.online && status.handoff),
    stopAgent: () => (host ? host.stop({ handoff: true }) : Promise.resolve()),
    restartAgent: () => {
      const m = readLocal().mode;
      if (m === 'agent' && (configured() || unbound())) startHost();
      else if (m === 'git') startGitHost();
    },
  });
  const st = readLocal();
  if (!st.mode) {
    if (configured()) writeLocal({ mode: 'agent' });
    else if (gitAgentDetected()) writeLocal({ mode: 'view', autoView: true });
  }
  // 改了主意不让 App 管源码版接活程序（gitHost: false / ERRAND_NO_GIT_HOST=1）：回到只看网页
  if (readLocal().mode === 'git' && !mayAdopt()) writeLocal({ mode: 'view' });
  const mode = readLocal().mode;
  if (mode === 'agent' && (configured() || unbound())) startHost();
  if (mode === 'git') {
    const spec = readLocal().gitAgent;
    // 以前接管了源码版的：正式环境里转成安装包版；转不了（配置坏了）才照旧跑源码版
    if (safety.system && spec && gitagent.isAgentDir(spec.dir)) void convertGitAgent(spec).then((ok) => { if (!ok) startGitHost(); }, (err) => ctx.log('convert failed', err.message));
    else startGitHost();
  }
  powerKeep.start();
  // 开机自启开着：旧的自启（后来又装上的）迁过来；只看网页模式（不让 App 接管时）开机启动时替 git 方式的接活程序启动。
  // 源码版由 App 管着（git）：旧的隐藏自启不管开关都停掉（幂等，已经挪走的找不到）
  if (c.atLogin) autostart.launchGitAgent(mode);
  // 正在转成安装包版（上面的 convertGitAgent）时由它挪，这里不抢先停掉源码版
  if (mode && (autostart.enabled() || mode === 'git') && !(mode === 'git' && safety.system)) void autostart.migrate(mode, { force: mode === 'git' }).catch((err) => ctx.log('autostart migrate failed', err.message));
  // 不是 App 在接活：有单独跑的源码版接活程序就接管过来（git 方式的电脑装上 / 升级到这个版本的 App 时走这里）
  if (mode !== 'agent' && mode !== 'git') void adoptGitAgent().catch((err) => ctx.log('adopt git agent failed', err.message));
  if (pairCodeArg(process.argv)) void handlePairArg(process.argv);
  // 第一次打开也不弹本机页：就是网页的登录页，登录 / 凭邀请注册后点“接上这台电脑”（relay/public/pairhere.js、apply.js）
}

function trayItems() {
  const s = summary();
  const u = updater.state();
  const mode = readLocal().mode;
  const items = [{ label: `${s.dot === 'on' ? '🟢' : s.dot === 'busy' ? '🟠' : '⚪️'} ${s.text}`, enabled: false }];
  if (status && status.machineName) items.push({ label: `　${status.machineName}`, enabled: false });
  if (mode === 'git') items.push({ label: '　源码版 Awen 电脑端，由 Awen 管理', enabled: false });
  const on = (mode === 'agent' || mode === 'git') && !unbound();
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
  powerKeep.dispose();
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

/** 网页里点“接上这台电脑”（main.js errand:pairThis）前，确认框里要说明白的事 */
async function pairHerePlan() {
  const l = readLocal();
  const dir = askDataDir() ? (await dataDirInfo()).suggested : null;
  const notes = [];
  if (['agent', 'git'].includes(l.mode) && !unbound()) notes.push(`它现在接在${l.username ? `账号「${l.username}」` : '别的账号'}上，换过来以后那个账号就不能再用它${status && status.running ? `，正在干的 ${status.running} 件事会被打断` : ''}。`);
  if (dir) notes.push(`执行 AI 的工作目录会放在 ${dir}，以后能在「本机设置」里改。`);
  return { dir, notes, askAutostart: !autostart.enabled(), autostartOn: !l.mode }; // 默认勾上只限第一次接：以前自己关掉的不替他打开
}
/** 确认框点了“接上”：出一个新的配对码，之后和填 6 位数走同一条路（startPairing 等着取结果） */
async function pairHere({ dir }, autostartOn) {
  pendingPairCode = null; // 改用当前登录的账号接：没兑换的安装码作废，免得两边抢着接
  if (dir) await setDataDir(dir);
  const { code } = await startPairing('', true);
  if (pairing) pairing.autostart = autostartOn === true; // 真接上了才打开开机自启
  return code;
}

// 外部网页无需、也不能读取本机配置、令牌或本地路径。
function settingsInfo(username) {
  const cfg = readLocal();
  if (unbound()) return { version: app.getVersion(), mode: null, rebind: true, autostart: autostart.enabled(), keepAwake: powerKeep.enabled() };
  const machineId = cfg.mode === 'git' ? status?.machineId :
    cfg.mode === 'agent' && (!cfg.username || cfg.username === username) ? status?.machineId || cfg.machineId : undefined;
  return { machineId, version: app.getVersion(), mode: cfg.mode, rebind: true, autostart: autostart.enabled(), keepAwake: powerKeep.enabled() };
}
const openLogs = () => shell.openPath(readLocal().mode === 'git' && readLocal().gitAgent ? path.join(readLocal().gitAgent.dir, '.local') : path.join(homeDir(), 'logs'));

module.exports = { setSafety, pairHerePlan, pairHere, settingsInfo, openLogs, init, trayItems, openLocal, openPair, closeLocal, handlePairArg, beforeQuit, pairCodeArg, autostartEnabled: () => autostart.enabled(), setAutostart, keepAwakeEnabled: () => powerKeep.enabled(), setKeepAwake, notifyOnline, agentInfo, once };
