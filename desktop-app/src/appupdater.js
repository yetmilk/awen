// App 本身（外壳）的更新：不靠 Squirrel / electron-updater（那个在 Mac 上要求开发者签名）。
// 从自己的服务器 /releases/app/latest.json 查新版本 → 下载 → 校验 sha256 → 等接活程序空闲 → 换掉再重开：
//   macOS：下载 zip，App 退出后由一个小脚本把 Errand.app 整个换掉再打开（App 自己下载的文件没有“来自网络”的隔离标记，
//          换上去的新 App 打开时不会被系统拦截）。App 所在的文件夹写不进去（比如直接在 dmg 里运行）时，改为打开下载页。
//   Windows：下载 NSIS 安装包（Awen-Setup-<版本>-x64.exe）→ 校验 → 接活程序空闲时 App 退出，由一个 PowerShell 脚本静默覆盖安装
//          （按用户安装、不提权，没有 UAC；App 自己下载的文件没有“来自网络”标记，不弹 SmartScreen）→ 核对版本 → 打开新版本。
//          装不上：重开原来的版本，记下这个版本不再自动装。不是安装包装的（免安装目录 / 开发运行）：退回“打开下载页”。
//          细节见 appupdate-core.js 的 winUpdateScript。
// 检查失败（网络不通、服务器没有 latest.json）只显示“暂时没查到更新”，不弹窗、不影响使用。
// 接活程序（agent）的更新不走这里，见 agent/src/pkgmode.ts；这里只管很少变的外壳。
'use strict';

const { app, shell } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const cp = require('node:child_process');
const core = require('./appupdate-core');

// 测试用的环境变量可以缩短等待（正式使用都是默认值）
const envMs = (k, d) => (Number(process.env[k]) > 0 ? Number(process.env[k]) : d);
const CHECK_EVERY_MS = envMs('ERRAND_APP_UPDATE_EVERY_MS', 6 * 3600_000);
const FIRST_CHECK_MS = envMs('ERRAND_APP_UPDATE_DELAY_MS', 60_000);
// 自动检查没查成 / 没下完（网络不通、下载断了）：很快再试，越试越慢，不等 6 小时。笔记本每次只醒十几分钟到几小时，
// 而且一醒来过期的定时检查马上就跑、那时网络常常还没好——失败了等 6 小时，等于一直更新不上。
const BACKOFF_MS = process.env.ERRAND_APP_UPDATE_BACKOFF_MS
  ? process.env.ERRAND_APP_UPDATE_BACKOFF_MS.split(',').map(Number)
  : [1, 2, 5, 15, 30].map((m) => m * 60_000);
const WAKE_CHECK_MS = envMs('ERRAND_APP_UPDATE_WAKE_MS', 15_000); // 唤醒 / 网络恢复后多久补查
const AWAY_S = 5 * 60; // 键盘鼠标这么久没动：人不在，窗口停在前台也能装
const RETRY_MS = envMs('ERRAND_APP_UPDATE_RETRY_MS', 5 * 60_000); // 正在用时过一会儿再试
const OK_AFTER_MS = envMs('ERRAND_APP_OK_DELAY_MS', 10_000); // 新版本活过这么久才算“起来了”
const OK_WAIT_S = Math.round(envMs('ERRAND_APP_OK_WAIT_S', 90)); // 更新脚本最多等新版本这么久
// 刚被更新脚本拉起来：它要等我们活过 OK_AFTER_MS、写了 ok 文件才收工，这之前又去装下一版会和它互相踩（它以为没起来，反复重开）
let okWritten = 0; // ok 文件什么时候写的；脚本 1 秒看一次，多留几秒
const settling = () => (process.argv.some((a) => /^--(hidden|updated|app-update-failed)/.test(a)) ? (okWritten ? Math.max(0, okWritten + 5000 - Date.now()) : 2000) : 0);
let c = null;
// idle | checking | latest | unknown（暂时没查到）| downloading | ready | failed | applying | manual（只能去下载页）
// ready 时 waitIdle = 用户点了安装、但还有工人在跑：等做完自动装
let st = { phase: 'idle' };
let dlAbort = null; // 正在下载时的 AbortController
let cancelled = null; // 用户取消下载的版本：自动检查不再下它，手动检查才下
let timer = null; // 下一次自动检查
let autoTimer = null; // 下一次看能不能自动装
let running = null; // 正在进行的检查（同一时间只跑一个，免得两个写同一个 .part）
let fails = 0; // 连续没查成 / 没下完几次
let slow = false; // 这次失败不用快速重试
let okAt = 0; // 上次查成的时间
let asked = null; // 用户在网页上点了“更新”的版本：能不断活地换就马上换，不等空闲、不等窗口收起
let waitLogged = null; // 报过“在等空闲”的版本
let installWhenReady = false; // 用户点了“立即更新”：下完直接装（不看窗口在不在前台）

// 每天最多自动换一次（接活程序换新版也算，local.js 收到 switched 时记）；用户点的、服务器说不限的（管理员选了“立即更新”）不受限
const autoFile = () => path.join(app.getPath('userData'), 'updates', 'last-auto.json');
let free = null; // 服务器说这个版本不受每天一次限制
function noteAuto() { try { fs.mkdirSync(path.dirname(autoFile()), { recursive: true }); fs.writeFileSync(autoFile(), JSON.stringify({ at: Date.now() })); } catch {} }
function doneToday() { try { return new Date(JSON.parse(fs.readFileSync(autoFile(), 'utf8')).at).toDateString() === new Date().toDateString(); } catch { return false; } }

const key = () => (process.platform === 'darwin' ? `darwin-${process.arch}` : `win32-${process.arch}`);
const set = (v) => { st = { ...v, at: Date.now() }; try { c.onChange(); } catch {} };

/** 有没有开着（没收进托盘、没最小化）的窗口：更新完要把它开回来 */
function windowOpen() {
  const { BrowserWindow } = require('electron');
  return BrowserWindow.getAllWindows().some((w) => w.isFocused() || (!!w.isVisible?.() && !w.isMinimized?.()));
}

const badFile = () => path.join(app.getPath('userData'), 'updates', 'bad.json');
function badList() { try { return JSON.parse(fs.readFileSync(badFile(), 'utf8')); } catch { return []; } }

// 每个版本装过几次（装之前记，装上了清掉）：装完回来还是旧版本（磁盘满、没权限换不掉）时不能一空闲就又退出重装
const MAX_TRIES = 3;
const triesFile = () => path.join(app.getPath('userData'), 'updates', 'tries.json');
function tries(v) { try { const t = JSON.parse(fs.readFileSync(triesFile(), 'utf8')); return t.version === v ? Number(t.count) || 0 : 0; } catch { return 0; } }
function addTry(v) { try { fs.writeFileSync(triesFile(), JSON.stringify({ version: v, count: tries(v) + 1 })); } catch {} }

function state() { return { ...st, current: app.getVersion(), autoInstall: installWhenReady }; }

function ulog(...a) {
  try { c.log('appupdate', ...a); } catch {}
  try {
    const dir = path.join(app.getPath('userData'), 'updates');
    fs.mkdirSync(dir, { recursive: true });
    fs.appendFileSync(path.join(dir, 'update.log'), `[${new Date().toISOString()}] ${a.join(' ')}\n`);
  } catch {}
}

function reportLog(phase, version, detail) {
  try {
    if (c && typeof c.onUpdateLog === 'function') {
      c.onUpdateLog({
        phase,
        ...(version ? { version } : {}),
        current: app.getVersion(),
        ...(detail ? { detail: String(detail).slice(0, 300) } : {}),
      });
    }
  } catch {}
}

async function check(manual = false) {
  if (st.phase === 'downloading' || st.phase === 'applying') return state();
  while (running) { // while：几个检查一起等的，也只放一个进去
    await running.catch(() => {});
    if (!manual || st.phase === 'downloading' || st.phase === 'applying') return state();
  }
  running = doCheck(manual);
  try { return await running; } finally { running = null; }
}

async function doCheck(manual) {
  const prev = st;
  // 已经下好一个、在等空闲：自动检查照样看有没有更新的（不然会一直停在旧的那个上），界面不闪“正在检查”
  const quiet = prev.phase === 'ready' && !manual;
  if (!quiet) set({ phase: 'checking' });
  // 没查到：已经下好的新版本不丢（手动再查一次时网络不通，还是可以装）
  const notFound = (reason) => {
    fails++;
    if (quiet) return state();
    if (prev.phase === 'ready') { set(prev); maybeAuto(); } else set({ phase: 'unknown', reason });
    return state();
  };
  let r;
  try {
    const res = await fetch(new URL('/releases/app/latest.json', c.serverUrl), { signal: AbortSignal.timeout(20_000), cache: 'no-store' });
    if (res.status === 404) return notFound('服务器上还没有发布版本信息');
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    r = await res.json();
  } catch (err) {
    // 网络不通 / 服务器出错：不算失败，只是暂时没查到，下次定时检查再试
    ulog('check failed', err.message);
    return notFound(err.name === 'TimeoutError' ? '连接服务器超时' : '连不上服务器');
  }
  let u;
  try {
    u = core.pickUpdate(r, { current: app.getVersion(), key: key(), bad: badList() });
  } catch (err) {
    ulog('bad latest.json', err.message);
    return notFound('服务器上的版本信息不对');
  }
  okAt = Date.now();
  if (u && !manual && tries(u.version) >= MAX_TRIES) {
    ulog('gave up on', u.version, 'after', tries(u.version), 'tries');
    reportLog('gave_up', u.version, `装了 ${MAX_TRIES} 次都没换上`);
    u = null;
  }
  if (quiet && (st.phase !== 'ready' || !u || u.version === prev.version)) { fails = 0; return state(); }
  const waitIdle = () => prev.phase === 'ready' && !!(quiet ? live : prev).waitIdle;
  const live = st; // 等查询时用户可能点了“空闲时装”，以现在的为准
  if (!u) fails = 0;
  if (!u) { set({ phase: 'latest', version: r.version, note: prev.note }); return state(); }
  if (!manual && cancelled === u.version) { fails = 0; set({ phase: 'latest', version: r.version, available: u.version, note: '下载已取消，点“检查更新”重新下载' }); return state(); }
  // Windows 不是安装包装的（免安装目录 / 开发运行）：没法自己覆盖安装，只能去下载页
  if (process.platform === 'win32' && !core.winInstallDir(process.execPath)) {
    fails = 0;
    reportLog('manual', u.version, '不是安装包装的，只能手动更新');
    set({ phase: 'manual', version: u.version });
    return state();
  }
  cancelled = null;
  const dir = path.join(app.getPath('userData'), 'updates');
  const file = path.join(dir, u.file);
  let installNow = false;
  try {
    fs.mkdirSync(dir, { recursive: true });
    if (!(await core.alreadyHave(file, u))) {
      dlAbort = new AbortController();
      ulog('downloading', u.version, u.file, `size=${u.size}`);
      reportLog('downloading', u.version, `${u.file}${u.size ? ` (${u.size}B)` : ''}`);
      set({ phase: 'downloading', version: u.version, received: 0, total: u.size });
      await core.download(new URL(`/releases/app/${encodeURIComponent(u.file)}`, c.serverUrl).href, file, u, {
        signal: AbortSignal.any([dlAbort.signal, AbortSignal.timeout(60 * 60_000)]),
        onProgress: (received, total) => set({ phase: 'downloading', version: u.version, received, total }),
      });
      for (const old of fs.readdirSync(dir)) {
        if (old !== u.file && !/^(ok-|bad\.json|tries\.json|last-auto\.json|update\.log|win-result\.json)/.test(old)) fs.rmSync(path.join(dir, old), { force: true, recursive: true });
      }
    }
    fails = 0;
    ulog('downloaded', u.version, u.file);
    reportLog('downloaded', u.version, u.file);
    if (cancelled === u.version) { cancelled = null; } // 取消晚了一步（已经下完）：照常 ready
    set({ phase: 'ready', version: u.version, file, size: u.size, waitIdle: waitIdle() });
    if (installWhenReady) { installWhenReady = false; installNow = true; } else maybeAuto();
  } catch (err) {
    installWhenReady = false;
    if (dlAbort && dlAbort.signal.aborted) {
      ulog('download cancelled', u.version);
      set({ phase: 'latest', version: r.version, available: u.version, note: '下载已取消，点“检查更新”重新下载' });
    } else {
      ulog('download failed', err.message);
      reportLog('download_failed', u.version, err.message);
      fails++;
      if (err.integrity) slow = true; // 内容不对：马上重下多半还是不对，别反复下 120MB
      // 旧的那个已经下好了：新的没下成就还装旧的
      if (prev.phase === 'ready' && fs.existsSync(prev.file)) { set({ ...prev, waitIdle: waitIdle() }); maybeAuto(); } else set({ phase: 'failed', version: u.version, error: err.message });
    }
  } finally {
    dlAbort = null;
  }
  if (installNow) return apply(); // 用户点过“立即更新”：下完直接装
  return state();
}

/** 取消正在进行的下载（下了一半的文件删掉；这个版本自动检查不再下，手动检查才下） */
function cancel() {
  installWhenReady = false;
  if (st.phase === 'downloading' && dlAbort) {
    cancelled = st.version;
    dlAbort.abort();
  } else if (st.phase === 'ready' && st.waitIdle) {
    set({ ...st, waitIdle: false });
  }
  return state();
}

/** 键盘鼠标多久没动（秒）；取不到当 0 */
function idleSeconds() {
  try { return require('electron').powerMonitor.getSystemIdleTime(); } catch { return 0; }
}

/** 自动安装：接活程序空闲（用户点更新时可以交接）、没人在看窗口（窗口都收起来了，或者人已经走开）时 */
function maybeAuto() {
  if (st.phase !== 'ready' || process.env.ERRAND_NO_AUTO_APP_UPDATE === '1') return;
  clearTimeout(autoTimer);
  if (settling()) return void (autoTimer = setTimeout(maybeAuto, settling())).unref();
  const now = asked === st.version;
  const open = !now && windowOpen() && idleSeconds() < AWAY_S;
  // c.holdAuto()：还没配对、配对窗口开着（可能正去拿配对码）：不自动重启，等用户点“立即更新”
  const hold = !st.waitIdle && typeof c.holdAuto === 'function' && c.holdAuto();
  const capped = !now && !st.waitIdle && free !== st.version && doneToday();
  const idle = c.idle() || (now && typeof c.handoff === 'function' && c.handoff());
  if (idle && (!open || st.waitIdle) && !hold && !capped) { noteAuto(); return void apply({ force: true, auto: true }); }
  if (waitLogged !== st.version) { waitLogged = st.version; reportLog('waiting', st.version, capped ? '今天已经自动更新过，明天' : idle ? '等窗口收起或人走开' : '等手上的活做完'); }
  (autoTimer = setTimeout(maybeAuto, RETRY_MS)).unref();
}

/**
 * 用户点的“立即更新”（配对页、托盘）：已下载好就马上装；还没下就现在查、下完直接装；正在下载就等下完直接装。
 * 是用户主动点的，不看窗口在不在前台；还有执行 AI 在跑时和“安装”一样，改成等做完自动装。免安装版打开下载页。
 */
async function updateNow() {
  if (st.phase === 'ready' || st.phase === 'manual') return apply();
  if (st.phase === 'applying') return state();
  // 自动检查正在查：等它查完再看（免得两个检查同时下载同一个文件）
  if (st.phase === 'checking') {
    await new Promise((r) => { const t = setInterval(() => { if (st.phase !== 'checking') { clearInterval(t); r(); } }, 100); });
    return updateNow();
  }
  installWhenReady = true;
  if (st.phase === 'downloading') { set({ ...st }); return state(); }
  try { await check(true); } finally { installWhenReady = false; }
  if (st.phase === 'manual') return apply();
  return state();
}

/** 打开下载页，你下载后自己装（覆盖安装，设置和配对都保留） */
function openDownload() {
  shell.openExternal(new URL(process.platform === 'darwin' ? '/download/mac' : '/download/win', c.serverUrl).href);
  return state();
}

/**
 * 安装已下载的新版本（会退出并重开 Awen）。
 * 还有工人在跑、又没带 force：不打断它们，改成“等做完自动装”（waitIdle）；带 force（“现在就装”）才马上装，
 * 在跑的工人会被报成被打断，新版本连上后自动接着做（和退出 App 一样）。
 */
async function apply(opts = {}) {
  if (st.phase === 'manual') return openDownload();
  if (st.phase !== 'ready' || !st.file) return state();
  if (settling()) {
    set({ ...st, waitIdle: true });
    clearTimeout(autoTimer);
    (autoTimer = setTimeout(() => void apply(opts), settling())).unref(); // 原样再来，“现在就装”还是现在就装
    return state();
  }
  if (!opts.force && !c.idle()) {
    set({ ...st, waitIdle: true });
    clearTimeout(autoTimer);
    (autoTimer = setTimeout(maybeAuto, Math.min(RETRY_MS, 30_000))).unref();
    return state();
  }
  const file = st.file;
  const hidden = !windowOpen();
  if (process.platform === 'darwin') {
    const bundle = core.macBundle(process.execPath);
    if (!bundle && opts.auto) {
      // 自动装时不打开网页（每次推送、重连都会走到这）：记成“只能去下载页”，你点了才打开
      reportLog('manual', st.version, 'Awen 不在可以写入的文件夹里，先拖进“应用程序”文件夹');
      set({ phase: 'manual', version: st.version });
      return state();
    }
    if (!bundle) {
      shell.openExternal(new URL('/download/mac', c.serverUrl).href);
      set({ ...st, phase: 'failed', error: 'Awen 不在可以写入的文件夹里（先拖进“应用程序”文件夹），已打开下载页' });
      return state();
    }
    const script = path.join(app.getPath('temp'), `errand-update-${Date.now()}.sh`);
    const ok = path.join(app.getPath('userData'), 'updates', `ok-${st.version}`);
    try { fs.rmSync(ok, { force: true }); } catch {}
    fs.writeFileSync(script, core.macUpdateScript({ pid: process.pid, app: bundle, zip: file, okFile: ok, okWaitS: OK_WAIT_S, version: st.version, hidden }), { mode: 0o755 });
    addTry(st.version);
    set({ ...st, phase: 'applying' });
    ulog('installing', st.version, 'darwin');
    reportLog('applying', st.version, 'darwin');
    await c.stopAgent();
    cp.spawn('/bin/bash', [script], { detached: true, stdio: 'ignore' }).unref();
  } else {
    const dir = core.winInstallDir(process.execPath);
    if (!dir) return openDownload();
    const udir = path.join(app.getPath('userData'), 'updates');
    const script = path.join(app.getPath('temp'), `errand-update-${Date.now()}.ps1`);
    const body = core.winUpdateScript({
      pid: process.pid,
      installer: file,
      dir,
      exeName: path.basename(process.execPath),
      version: st.version,
      resultFile: path.join(udir, 'win-result.json'),
      okFile: path.join(udir, `ok-${st.version}`),
      okWaitS: OK_WAIT_S,
      log: path.join(udir, 'update.log'),
      hidden,
    });
    try { fs.rmSync(path.join(udir, `ok-${st.version}`), { force: true }); } catch {}
    // 带 BOM 的 UTF-8：Windows PowerShell 5.1 才能读对脚本里的中文
    fs.writeFileSync(script, '\uFEFF' + body, 'utf8');
    ulog('installing', st.version, 'into', dir);
    reportLog('applying', st.version, `win32 dir=${dir}`);
    addTry(st.version);
    const before = st;
    set({ ...st, phase: 'applying' }); // 马上占住，免得同时再点一次装两遍
    // 先停接活程序（避免 stopAgent 占掉安装脚本的等待窗口，导致旧 Errand.exe 未退净就开装、撞单实例锁），再起安装脚本
    await c.stopAgent();
    try {
      await core.launchWinScript(script);
      ulog('spawned win update script', script);
    } catch (err) {
      ulog('powershell failed', err.message);
      set({ ...before, phase: 'failed', error: `没能启动安装脚本：${err.message}` });
      try { typeof c.restartAgent === 'function' && c.restartAgent(); } catch {}
      reportLog('apply_failed', before.version, err.message);
      return state();
    }
  }
  app.quit();
  return state();
}

/** 新版本起来了（活过 10 秒）：写 ok 文件（更新脚本据此决定要不要换回旧版本）；上次更新失败被换回的，提示一下 */
function markStarted(argv) {
  const dir = path.join(app.getPath('userData'), 'updates');
  setTimeout(() => {
    try {
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(path.join(dir, `ok-${app.getVersion()}`), String(Date.now()));
    } catch {}
    okWritten = Date.now();
  }, OK_AFTER_MS).unref();
  if (process.platform === 'win32') {
    const r = core.readWinResult(path.join(dir, 'win-result.json'), app.getVersion());
    if (r) {
      ulog('last install:', r.message);
      if (r.failed) {
        try { fs.writeFileSync(badFile(), JSON.stringify([...new Set([...badList(), r.failed])])); } catch {}
        reportLog('install_failed', r.failed, r.message);
        set({ phase: 'failed', error: r.message });
        return;
      }
      reportLog('installed', app.getVersion(), r.message);
      set({ phase: 'latest', version: app.getVersion(), note: r.message });
    }
  }
  const failed = (argv || []).find((a) => a.startsWith('--app-update-failed='));
  if (failed && failed.split('=')[1] !== app.getVersion()) {
    const v = failed.split('=')[1];
    try { fs.writeFileSync(badFile(), JSON.stringify([...new Set([...badList(), v])])); } catch {}
    const msg = `新版本 ${v} 打不开，已换回 ${app.getVersion()}，不再自动装这个版本`;
    reportLog('install_failed', v, msg);
    set({ phase: 'failed', error: msg });
  }
}

/** 排下一次自动检查：查成了隔 6 小时，没查成 / 没下完按 BACKOFF_MS 很快再试 */
function schedule(ms) {
  clearTimeout(timer);
  timer = setTimeout(() => void autoCheck(), ms);
  timer.unref();
}
async function autoCheck() {
  slow = false;
  try { await check(false); } catch (err) { fails++; ulog('check crashed', err.message); }
  schedule(fails && !slow ? BACKOFF_MS[Math.min(fails, BACKOFF_MS.length) - 1] : CHECK_EVERY_MS);
}

/** 系统唤醒 / 解锁 / 网络恢复（local.js 的 onWake）：上次没查成，或者早该查了，就过一会儿补查（等网络稳下来） */
function wake() {
  if (!timer || st.phase === 'downloading' || st.phase === 'applying') return;
  if (fails || Date.now() - okAt >= CHECK_EVERY_MS) schedule(WAKE_CHECK_MS);
}

/** 刚干完活（local.js 看到变空闲）：下好的新版本马上看能不能装，不等下一次轮询 */
function idleNow() {
  if (st.phase !== 'ready') return;
  clearTimeout(autoTimer);
  (autoTimer = setTimeout(maybeAuto, Math.min(RETRY_MS, 5000))).unref(); // 稍等：常常紧接着又来一件
}

/**
 * 服务器说有新外壳了（relay 发布后、电脑连上时推来，经接活程序转达）：马上查，不等 6 小时。
 * retry：用户在网页上点了“更新”——取消过的、装失败过的、试满次数的都再来一次。
 */
async function pushed({ version, retry, free: unlimited } = {}) {
  if (process.env.ERRAND_NO_APP_UPDATE === '1' || core.cmpVer(version, app.getVersion()) <= 0) return;
  ulog('server says', version, retry ? '(retry)' : '');
  if (unlimited) free = version;
  if (retry) {
    cancelled = null;
    try { fs.rmSync(triesFile(), { force: true }); } catch {}
    try { fs.writeFileSync(badFile(), JSON.stringify(badList().filter((v) => v !== version))); } catch {}
    waitLogged = null;
    asked = version;
  }
  if (st.phase === 'ready' && core.cmpVer(st.version, version) >= 0) return maybeAuto();
  await autoCheck();
}

/** ctx.firstCheckMs：第一次检查等多久（还没配对的电脑开起来就查，好在配对页直接提示新版本；环境变量优先） */
function init(ctx) {
  c = ctx;
  markStarted(process.argv);
  if (process.env.ERRAND_NO_APP_UPDATE === '1') return;
  const first = process.env.ERRAND_APP_UPDATE_DELAY_MS ? FIRST_CHECK_MS : ctx.firstCheckMs ?? FIRST_CHECK_MS;
  schedule(first);
}

module.exports = { init, wake, pushed, noteAuto, idleNow, check, apply, cancel, updateNow, state };
