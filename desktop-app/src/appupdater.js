// App 本身（外壳）的更新：不靠 Squirrel / electron-updater（那个在 Mac 上要求开发者签名）。
// 从自己的服务器 /releases/app/latest.json 查新版本 → 下载 → 校验 sha256 → 等接活程序空闲 → 换掉再重开：
//   macOS：下载 zip，App 退出后由一个小脚本把 Errand.app 整个换掉再打开（App 自己下载的文件没有“来自网络”的隔离标记，
//          换上去的新 App 打开时不会被系统拦截）。App 所在的文件夹写不进去（比如直接在 dmg 里运行）时，改为打开下载页。
//   Windows：只提示“有新版本”，点了打开下载页手动安装（静默重装没法在 Windows 上验证、也做不到失败退回，所以不做）。
// 接活程序（agent）的更新不走这里，见 agent/src/pkgmode.ts；这里只管很少变的外壳。
'use strict';

const { app, shell } = require('electron');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { Readable } = require('node:stream');
const { pipeline } = require('node:stream/promises');
const { cmpVer } = require('./agenthost');

// 测试用的环境变量可以缩短等待（正式使用都是默认值）
const envMs = (k, d) => (Number(process.env[k]) > 0 ? Number(process.env[k]) : d);
const CHECK_EVERY_MS = envMs('ERRAND_APP_UPDATE_EVERY_MS', 6 * 3600_000);
const FIRST_CHECK_MS = envMs('ERRAND_APP_UPDATE_DELAY_MS', 60_000);
const RETRY_MS = envMs('ERRAND_APP_UPDATE_RETRY_MS', 5 * 60_000); // 正在用时过一会儿再试
const OK_AFTER_MS = envMs('ERRAND_APP_OK_DELAY_MS', 10_000); // 新版本活过这么久才算“起来了”
const OK_WAIT_S = Math.round(envMs('ERRAND_APP_OK_WAIT_S', 90)); // 更新脚本最多等新版本这么久
let c = null;
let st = { phase: 'idle' }; // idle | checking | latest | downloading | ready | failed | applying
let timer = null;

const key = () => (process.platform === 'darwin' ? `darwin-${process.arch}` : `win32-${process.arch}`);
const set = (v) => { st = { ...v, at: Date.now() }; try { c.onChange(); } catch {} };

const badFile = () => path.join(app.getPath('userData'), 'updates', 'bad.json');
function badList() { try { return JSON.parse(fs.readFileSync(badFile(), 'utf8')); } catch { return []; } }

function state() { return { ...st, current: app.getVersion() }; }

function sha256(file) {
  return new Promise((resolve, reject) => {
    const h = crypto.createHash('sha256');
    fs.createReadStream(file).on('data', (d) => h.update(d)).on('error', reject).on('end', () => resolve(h.digest('hex')));
  });
}

async function check(manual = false) {
  if (st.phase === 'downloading' || st.phase === 'applying') return state();
  if (st.phase === 'ready' && !manual) return state();
  set({ phase: 'checking' });
  try {
    const res = await fetch(new URL('/releases/app/latest.json', c.serverUrl), { signal: AbortSignal.timeout(20_000), cache: 'no-store' });
    if (res.status === 404) { set({ phase: 'latest' }); return state(); }
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const r = await res.json();
    const f = r.files && r.files[key()];
    if (!f || cmpVer(r.version, app.getVersion()) <= 0 || badList().includes(r.version)) { set({ phase: 'latest', version: r.version }); return state(); }
    // Windows：不静默重装（没法在 Windows 上验证、也没有失败退回），只提示有新版本，点了打开下载页让你手动安装
    if (process.platform === 'win32') { set({ phase: 'manual', version: r.version }); return state(); }
    if (!/^[\w.+-]+\.(zip|exe)$/.test(f.file) || !/^[0-9a-f]{64}$/.test(f.sha256)) throw new Error('latest.json 内容不对');
    const dir = path.join(app.getPath('userData'), 'updates');
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, f.file);
    if (!(fs.existsSync(file) && (await sha256(file)) === f.sha256)) {
      set({ phase: 'downloading', version: r.version });
      const dl = await fetch(new URL(`/releases/app/${encodeURIComponent(f.file)}`, c.serverUrl), { signal: AbortSignal.timeout(30 * 60_000) });
      if (!dl.ok || !dl.body) throw new Error(`下载失败 HTTP ${dl.status}`);
      await pipeline(Readable.fromWeb(dl.body), fs.createWriteStream(file + '.part'));
      if ((await sha256(file + '.part')) !== f.sha256) throw new Error('下载的安装包校验不对');
      fs.renameSync(file + '.part', file);
      for (const old of fs.readdirSync(dir)) if (old !== f.file && !/^(ok-|bad\.json)/.test(old)) fs.rmSync(path.join(dir, old), { force: true, recursive: true });
    }
    set({ phase: 'ready', version: r.version, file });
    maybeAuto();
  } catch (err) {
    c.log('appupdate', err.message);
    set({ phase: 'failed', error: err.message });
  }
  return state();
}

/** 自动安装：接活程序空闲、没人在用窗口（窗口都没在前台）时 */
function maybeAuto() {
  if (st.phase !== 'ready' || process.env.ERRAND_NO_AUTO_APP_UPDATE === '1') return;
  const { BrowserWindow } = require('electron');
  const focused = BrowserWindow.getAllWindows().some((w) => w.isFocused());
  if (c.idle() && !focused) void apply();
  else setTimeout(maybeAuto, RETRY_MS).unref();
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

async function apply() {
  if (st.phase === 'manual') return openDownload();
  if (st.phase !== 'ready' || !st.file) return state();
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
    return openDownload();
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
  const failed = (argv || []).find((a) => a.startsWith('--app-update-failed='));
  if (failed) {
    const v = failed.split('=')[1];
    try { fs.writeFileSync(badFile(), JSON.stringify([...new Set([...badList(), v])])); } catch {}
    set({ phase: 'failed', error: `新版本 ${v} 打不开，已换回 ${app.getVersion()}，不再自动装这个版本` });
  }
}

function init(ctx) {
  c = ctx;
  markStarted(process.argv);
  if (process.env.ERRAND_NO_APP_UPDATE === '1') return;
  setTimeout(() => void check(false), FIRST_CHECK_MS).unref();
  timer = setInterval(() => void check(false), CHECK_EVERY_MS);
  timer.unref();
}

module.exports = { init, check, apply, state };
