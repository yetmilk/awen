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
const { spawn } = require('node:child_process');
const core = require('./appupdate-core');

// 测试用的环境变量可以缩短等待（正式使用都是默认值）
const envMs = (k, d) => (Number(process.env[k]) > 0 ? Number(process.env[k]) : d);
const CHECK_EVERY_MS = envMs('ERRAND_APP_UPDATE_EVERY_MS', 6 * 3600_000);
const FIRST_CHECK_MS = envMs('ERRAND_APP_UPDATE_DELAY_MS', 60_000);
const RETRY_MS = envMs('ERRAND_APP_UPDATE_RETRY_MS', 5 * 60_000); // 正在用时过一会儿再试
const OK_AFTER_MS = envMs('ERRAND_APP_OK_DELAY_MS', 10_000); // 新版本活过这么久才算“起来了”
const OK_WAIT_S = Math.round(envMs('ERRAND_APP_OK_WAIT_S', 90)); // 更新脚本最多等新版本这么久
let c = null;
// idle | checking | latest | unknown（暂时没查到）| downloading | ready | failed | applying | manual（只能去下载页）
// ready 时 waitIdle = 用户点了安装、但还有工人在跑：等做完自动装
let st = { phase: 'idle' };
let dlAbort = null; // 正在下载时的 AbortController
let cancelled = null; // 用户取消下载的版本：自动检查不再下它，手动检查才下
let timer = null;
let installWhenReady = false; // 用户点了“立即更新”：下完直接装（不看窗口在不在前台）

const key = () => (process.platform === 'darwin' ? `darwin-${process.arch}` : `win32-${process.arch}`);
const set = (v) => { st = { ...v, at: Date.now() }; try { c.onChange(); } catch {} };

const badFile = () => path.join(app.getPath('userData'), 'updates', 'bad.json');
function badList() { try { return JSON.parse(fs.readFileSync(badFile(), 'utf8')); } catch { return []; } }

function state() { return { ...st, current: app.getVersion(), autoInstall: installWhenReady }; }

function ulog(...a) {
  try { c.log('appupdate', ...a); } catch {}
  try {
    const dir = path.join(app.getPath('userData'), 'updates');
    fs.mkdirSync(dir, { recursive: true });
    fs.appendFileSync(path.join(dir, 'update.log'), `[${new Date().toISOString()}] ${a.join(' ')}\n`);
  } catch {}
}

async function check(manual = false) {
  if (st.phase === 'downloading' || st.phase === 'applying') return state();
  if (st.phase === 'ready' && !manual) return state();
  const prev = st;
  set({ phase: 'checking' });
  // 没查到：已经下好的新版本不丢（手动再查一次时网络不通，还是可以装）
  const notFound = (reason) => {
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
  if (!u) { set({ phase: 'latest', version: r.version, note: prev.note }); return state(); }
  if (!manual && cancelled === u.version) { set({ phase: 'latest', version: r.version, available: u.version, note: '下载已取消，点“检查更新”重新下载' }); return state(); }
  // Windows 不是安装包装的（免安装目录 / 开发运行）：没法自己覆盖安装，只能去下载页
  if (process.platform === 'win32' && !core.winInstallDir(process.execPath)) { set({ phase: 'manual', version: u.version }); return state(); }
  cancelled = null;
  const dir = path.join(app.getPath('userData'), 'updates');
  const file = path.join(dir, u.file);
  let installNow = false;
  try {
    fs.mkdirSync(dir, { recursive: true });
    if (!(await core.alreadyHave(file, u))) {
      dlAbort = new AbortController();
      set({ phase: 'downloading', version: u.version, received: 0, total: u.size });
      await core.download(new URL(`/releases/app/${encodeURIComponent(u.file)}`, c.serverUrl).href, file, u, {
        signal: AbortSignal.any([dlAbort.signal, AbortSignal.timeout(60 * 60_000)]),
        onProgress: (received, total) => set({ phase: 'downloading', version: u.version, received, total }),
      });
      for (const old of fs.readdirSync(dir)) {
        if (old !== u.file && !/^(ok-|bad\.json|update\.log|win-result\.json)/.test(old)) fs.rmSync(path.join(dir, old), { force: true, recursive: true });
      }
    }
    ulog('downloaded', u.version, u.file);
    if (cancelled === u.version) { cancelled = null; } // 取消晚了一步（已经下完）：照常 ready
    set({ phase: 'ready', version: u.version, file, size: u.size, waitIdle: prev.phase === 'ready' && prev.version === u.version && !!prev.waitIdle });
    if (installWhenReady) { installWhenReady = false; installNow = true; } else maybeAuto();
  } catch (err) {
    installWhenReady = false;
    if (dlAbort && dlAbort.signal.aborted) {
      ulog('download cancelled', u.version);
      set({ phase: 'latest', version: r.version, available: u.version, note: '下载已取消，点“检查更新”重新下载' });
    } else {
      ulog('download failed', err.message);
      set({ phase: 'failed', version: u.version, error: err.message });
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

/** 自动安装：接活程序空闲、没人在用窗口（窗口都没在前台）时 */
function maybeAuto() {
  if (st.phase !== 'ready' || process.env.ERRAND_NO_AUTO_APP_UPDATE === '1') return;
  const { BrowserWindow } = require('electron');
  const focused = BrowserWindow.getAllWindows().some((w) => w.isFocused());
  // c.holdAuto()：还没配对、配对窗口开着（可能正去拿配对码）：不自动重启，等用户点“立即更新”
  const hold = !st.waitIdle && typeof c.holdAuto === 'function' && c.holdAuto();
  if (c.idle() && (!focused || st.waitIdle) && !hold) void apply({ force: true });
  else setTimeout(maybeAuto, RETRY_MS).unref();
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

/** Mac：App 所在的 .app 和它的上一级目录（要能写） */
function macBundle() {
  const bundle = path.resolve(process.execPath, '..', '..', '..');
  if (!bundle.endsWith('.app')) return null;
  try { fs.accessSync(path.dirname(bundle), fs.constants.W_OK); } catch { return null; }
  if (bundle.startsWith('/Volumes/')) return null; // 在 dmg 里直接运行
  return bundle;
}

/** Windows：打开下载页，你下载后自己运行安装包（安装包会覆盖安装，设置和配对都保留） */
function openDownload() {
  shell.openExternal(new URL('/download/win', c.serverUrl).href);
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
  if (!opts.force && !c.idle()) {
    set({ ...st, waitIdle: true });
    setTimeout(maybeAuto, Math.min(RETRY_MS, 30_000)).unref();
    return state();
  }
  const file = st.file;
  if (process.platform === 'darwin') {
    const bundle = macBundle();
    if (!bundle) {
      shell.openExternal(new URL('/download/mac', c.serverUrl).href);
      set({ ...st, phase: 'failed', error: 'Awen 不在可以写入的文件夹里（先拖进“应用程序”文件夹），已打开下载页' });
      return state();
    }
    const script = path.join(app.getPath('temp'), `errand-update-${Date.now()}.sh`);
    const ok = path.join(app.getPath('userData'), 'updates', `ok-${st.version}`);
    try { fs.rmSync(ok, { force: true }); } catch {}
    const q = JSON.stringify;
    fs.writeFileSync(script, `#!/bin/bash
# Awen 外壳更新：等旧 App 退出 → 解压新版本 → 换掉 → 打开；新版本 ${OK_WAIT_S} 秒内没起来（没写 ok 文件）就换回旧版本。
# 直接运行 App 里的可执行文件（不用 open）：环境变量原样传下去（独立数据目录的测试也不会跑到真实的设置目录）
PID=${process.pid}
APP=${q(bundle)}
OLD=${q(bundle + '.old')}
OK=${q(ok)}
for i in $(seq 1 60); do kill -0 $PID 2>/dev/null || break; sleep 0.5; done
NEW=$(mktemp -d)
if ditto -x -k ${q(file)} "$NEW" && [ -d "$NEW/Errand.app" ]; then
  rm -rf "$OLD"
  mv "$APP" "$OLD" && mv "$NEW/Errand.app" "$APP"
  [ -d "$APP" ] || mv "$OLD" "$APP"
fi
rm -rf "$NEW"
nohup "$APP/Contents/MacOS/Errand" --hidden >/dev/null 2>&1 &
if [ -d "$OLD" ]; then
  for i in $(seq 1 ${OK_WAIT_S}); do [ -f "$OK" ] && break; sleep 1; done
  if [ ! -f "$OK" ]; then
    pkill -f "$APP/Contents/MacOS/" ; sleep 2
    rm -rf "$APP" && mv "$OLD" "$APP"
    nohup "$APP/Contents/MacOS/Errand" --hidden --app-update-failed=${st.version} >/dev/null 2>&1 &
  else
    rm -rf "$OLD"
  fi
fi
rm -f "$0"
`, { mode: 0o755 });
    set({ ...st, phase: 'applying' });
    await c.stopAgent();
    spawn('/bin/bash', [script], { detached: true, stdio: 'ignore' }).unref();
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
    });
    try { fs.rmSync(path.join(udir, `ok-${st.version}`), { force: true }); } catch {}
    // 带 BOM 的 UTF-8：Windows PowerShell 5.1 才能读对脚本里的中文
    fs.writeFileSync(script, '﻿' + body, 'utf8');
    ulog('installing', st.version, 'into', dir);
    const before = st;
    set({ ...st, phase: 'applying' }); // 马上占住，免得同时再点一次装两遍
    // 先确认脚本跑起来了再停接活程序、退出（PowerShell 起不来就留在原地报错，不白白退出）；脚本会等本进程退出（最多 30 秒）
    try {
      const ch = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-WindowStyle', 'Hidden', '-File', script], {
        detached: true, stdio: 'ignore', windowsHide: true,
      });
      await new Promise((resolve, reject) => { ch.once('spawn', resolve); ch.once('error', reject); });
      ch.unref();
    } catch (err) {
      ulog('powershell failed', err.message);
      set({ ...before, phase: 'failed', error: `没能启动安装脚本：${err.message}` });
      return state();
    }
    await c.stopAgent();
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
  }, OK_AFTER_MS).unref();
  if (process.platform === 'win32') {
    const r = core.readWinResult(path.join(dir, 'win-result.json'), app.getVersion());
    if (r) {
      ulog('last install:', r.message);
      if (r.failed) {
        try { fs.writeFileSync(badFile(), JSON.stringify([...new Set([...badList(), r.failed])])); } catch {}
        set({ phase: 'failed', error: r.message });
        return;
      }
      set({ phase: 'latest', version: app.getVersion(), note: r.message });
    }
  }
  const failed = (argv || []).find((a) => a.startsWith('--app-update-failed='));
  if (failed && failed.split('=')[1] !== app.getVersion()) {
    const v = failed.split('=')[1];
    try { fs.writeFileSync(badFile(), JSON.stringify([...new Set([...badList(), v])])); } catch {}
    set({ phase: 'failed', error: `新版本 ${v} 打不开，已换回 ${app.getVersion()}，不再自动装这个版本` });
  }
}

/** ctx.firstCheckMs：第一次检查等多久（还没配对的电脑开起来就查，好在配对页直接提示新版本；环境变量优先） */
function init(ctx) {
  c = ctx;
  markStarted(process.argv);
  if (process.env.ERRAND_NO_APP_UPDATE === '1') return;
  const first = process.env.ERRAND_APP_UPDATE_DELAY_MS ? FIRST_CHECK_MS : ctx.firstCheckMs ?? FIRST_CHECK_MS;
  setTimeout(() => void check(false), first).unref();
  timer = setInterval(() => void check(false), CHECK_EVERY_MS);
  timer.unref();
}

module.exports = { init, check, apply, cancel, updateNow, state };
