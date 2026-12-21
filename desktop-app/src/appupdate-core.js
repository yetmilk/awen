// App 外壳更新里不依赖 Electron 的部分（appupdater.js 用；单独拆出来好在 Node 里测，见 test/appupdate-core.test.mjs）：
//   pickUpdate      读服务器的 /releases/app/latest.json，挑出本机该装的文件（版本按数字逐段比较，不用字符串比较）
//   download        下载到 .part → 校验大小和 sha256 → 改名；可看进度、可取消；校验不对就删掉
//   winUpdateScript Windows 安装用的 PowerShell 脚本：等旧 App 退出 → 静默覆盖安装（NSIS /S --updated /D=原目录）
//                   → 核对装上的版本 → 打开新版本 → 把结果写进 win-result.json（下次启动读，失败的版本记成坏版本不再自动装）
//   winInstallDir   当前是不是“安装包装的”（目录里有卸载程序）；免安装目录 / 开发运行不能自己覆盖安装，退回“打开下载页”
'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { Readable, Transform } = require('node:stream');
const { pipeline } = require('node:stream/promises');

/** 版本比较：按前三段数字比（1.10.0 > 1.9.0；2026.1215.3 > 2026.1215.10 为假），返回正数 = a 更新 */
function cmpVer(a, b) {
  // 不足三段的补 0（'1.0' 和 '1.0.0' 一样）；不是数字的段当 0
  const p = (v) => { const a = String(v || '').split(/[.+-]/).slice(0, 3).map((x) => Number(x) || 0); while (a.length < 3) a.push(0); return a; };
  const [x, y] = [p(a), p(b)];
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] - y[i];
  return 0;
}

const FILE_RE = /^[\w][\w.+-]{0,120}\.(zip|exe)$/;

/**
 * 从 latest.json 挑本机的更新。返回 null = 没有要装的（已是最新 / 没有本平台的包 / 是坏版本）；
 * latest.json 本身不对（缺字段、文件名或哈希格式不对）抛错。
 */
function pickUpdate(latest, { current, key, bad = [] }) {
  if (!latest || typeof latest !== 'object' || typeof latest.version !== 'string' || !/^\d+\.\d+\.\d+/.test(latest.version)) {
    throw new Error('latest.json 内容不对');
  }
  const f = latest.files && latest.files[key];
  if (!f) return null;
  if (cmpVer(latest.version, current) <= 0 || bad.includes(latest.version)) return null;
  if (!FILE_RE.test(String(f.file)) || !/^[0-9a-f]{64}$/.test(String(f.sha256))) throw new Error('latest.json 内容不对');
  const size = Number(f.size);
  return { version: latest.version, file: f.file, sha256: f.sha256, size: Number.isFinite(size) && size > 0 ? size : 0 };
}

function sha256File(file) {
  return new Promise((resolve, reject) => {
    const h = crypto.createHash('sha256');
    fs.createReadStream(file).on('data', (d) => h.update(d)).on('error', reject).on('end', () => resolve(h.digest('hex')));
  });
}

/** 已经下好、校验对的文件就不用再下 */
async function alreadyHave(file, want) {
  try {
    const st = fs.statSync(file);
    if (want.size && st.size !== want.size) return false;
    return (await sha256File(file)) === want.sha256;
  } catch {
    return false;
  }
}

/**
 * 下载 url 到 dest（先写 dest.part），边下边算 sha256；完了核对大小和哈希，对了才改名成 dest。
 * opts.signal 取消（抛 AbortError，.part 删掉）；opts.onProgress(received, total) 最多每 300ms 调一次。
 */
async function download(url, dest, want, opts = {}) {
  const { signal, onProgress, fetchImpl = fetch } = opts;
  const part = dest + '.part';
  try {
    const res = await fetchImpl(url, { signal });
    if (!res.ok || !res.body) throw new Error(`下载失败 HTTP ${res.status}`);
    const total = want.size || Number(res.headers.get('content-length')) || 0;
    const h = crypto.createHash('sha256');
    let received = 0;
    let last = 0;
    // pipeline：磁盘写不进（满了、没权限、被占用）、网络断、取消，都会让整个下载失败（不会卡住或让主进程崩掉）
    const meter = new Transform({
      transform(chunk, _enc, cb) {
        h.update(chunk);
        received += chunk.length;
        if (want.size && received > want.size) return cb(new Error('下载的安装包比说好的大，已停止'));
        const now = Date.now();
        if (onProgress && now - last >= 300) { last = now; onProgress(received, total); }
        cb(null, chunk);
      },
    });
    await pipeline(Readable.fromWeb(res.body), meter, fs.createWriteStream(part), ...(signal ? [{ signal }] : []));
    if (onProgress) onProgress(received, total);
    if (want.size && received !== want.size) throw new Error(`下载不完整（${received}/${want.size} 字节）`);
    if (h.digest('hex') !== want.sha256) throw new Error('下载的安装包校验不对');
    fs.renameSync(part, dest);
    return dest;
  } catch (err) {
    try { fs.rmSync(part, { force: true }); } catch {}
    throw err;
  }
}

/** Windows：App 是不是 NSIS 安装包装的（目录里有“Uninstall <产品名>.exe”）。是 → 返回安装目录；免安装 / 开发运行 → null */
function winInstallDir(execPath, exists = fs.existsSync) {
  const dir = path.win32.dirname(execPath);
  if (!/\.exe$/i.test(execPath) || /[\\/]node_modules[\\/]electron[\\/]/i.test(execPath)) return null;
  const name = path.win32.basename(execPath, '.exe');
  return exists(path.win32.join(dir, `Uninstall ${name}.exe`)) ? dir : null;
}

// PowerShell 单引号字符串：' 写成 ''
// PowerShell 把 ‘ ’ ‚ ‛ 也当单引号，一样要双写
const psq = (s) => `'${String(s).replace(/['\u2018\u2019\u201A\u201B]/g, '$&$&')}'`;

/**
 * Windows 安装脚本（PowerShell，隐藏窗口运行，和 App 脱离）。
 * NSIS 安装包（electron-builder，按用户安装、不提权）参数：/S 静默；--updated 告诉它是升级（旧卸载器保留用户数据、
 * 跳过界面、会自己结束还在跑的 Errand.exe）；/D=<目录> 装回原来的目录（必须放最后、不能加引号）。
 * 结果在打开 App 之前写进 resultFile：{ version, code, installed, at }（App 启动时读）；新版本有没有起来（okFile）只记进日志。
 */
function winUpdateScript({ pid, installer, dir, exeName = 'Errand.exe', version, resultFile, okFile, okWaitS = 90, log }) {
  return `# Awen 外壳更新（Windows）：等旧 App 退出 → 静默覆盖安装 ${version} → 打开新版本；结果写进 win-result.json
$ErrorActionPreference = 'Continue'
$Installer = ${psq(installer)}
$Dir = ${psq(dir)}
$Exe = Join-Path $Dir ${psq(exeName)}
$Version = ${psq(version)}
$Result = ${psq(resultFile)}
$Ok = ${psq(okFile)}
$Log = ${psq(log)}
function Say($m) { try { Add-Content -LiteralPath $Log -Value ("[" + (Get-Date -Format s) + "] " + $m) -Encoding UTF8 } catch {} }
function Done($code, $installed) {
  $o = [ordered]@{ version = $Version; code = $code; installed = $installed; at = [DateTimeOffset]::Now.ToUnixTimeMilliseconds() }
  try { ($o | ConvertTo-Json -Compress) | Set-Content -LiteralPath $Result -Encoding UTF8 } catch {}
}
Say "开始更新到 $Version"
# 1. 等旧 App 退出（最多 30 秒；安装器自己也会结束还在跑的 Errand.exe）
for ($i = 0; $i -lt 60; $i++) { if (-not (Get-Process -Id ${Number(pid)} -ErrorAction SilentlyContinue)) { break }; Start-Sleep -Milliseconds 500 }
# 2. 静默安装（参数作为一整个字符串传，/D= 不能带引号）
$code = -1
try {
  $p = Start-Process -FilePath $Installer -ArgumentList ("--updated /S /D=" + $Dir) -Wait -PassThru
  $code = $p.ExitCode
} catch { Say ("安装器没能运行：" + $_.Exception.Message) }
Say "安装器退出码 $code"
# 3. 核对装上的版本（exe 的产品版本），不对就当失败
$installed = ''
try { $installed = (Get-Item -LiteralPath $Exe).VersionInfo.ProductVersion } catch {}
Say "装上的版本 $installed"
# electron-builder 写的产品版本是 "<版本>.0"（实测 2026.1215.7 → 2026.1215.7.0）；不能只比前缀（2026.1215.1 会误认 2026.1215.10）
$okInstall = ($code -eq 0) -and (($installed -eq $Version) -or ($installed -like "$Version.*"))
# 4. 先写结果（App 一启动就读它），再打开 App（装好了是新版本，没装上就是原来的版本）；失败时带上 --app-update-failed，App 会记下这个版本不再自动装
try { Remove-Item -LiteralPath $Ok -Force -ErrorAction SilentlyContinue } catch {}
Done $code $installed
if (Test-Path -LiteralPath $Exe) {
  if ($okInstall) { Start-Process -FilePath $Exe -ArgumentList '--hidden' }
  else { Start-Process -FilePath $Exe -ArgumentList ('--hidden --app-update-failed=' + $Version) }
} else {
  # 旧版本已被卸掉、新版本又没装上：打开安装界面（不静默）让用户自己装完，别让 Awen 就这么没了
  Say "找不到 $Exe，打开安装界面"
  try { Start-Process -FilePath $Installer -ArgumentList ("--updated /D=" + $Dir) } catch {}
}
$started = $false
if ($okInstall) {
  for ($i = 0; $i -lt ${Math.max(1, Math.round(okWaitS))}; $i++) { if (Test-Path -LiteralPath $Ok) { $started = $true; break }; Start-Sleep -Seconds 1 }
}
Say "新版本起来了：$started"
if ($okInstall) { try { Remove-Item -LiteralPath $Installer -Force -ErrorAction SilentlyContinue } catch {} }
try { Remove-Item -LiteralPath $PSCommandPath -Force -ErrorAction SilentlyContinue } catch {}
`;
}

/**
 * 启动时读上一次 Windows 安装的结果（读完删掉）。返回 { failed: 版本 | null, message } 或 null（没有结果文件）。
 * 装上了但新版本没在限定时间里起来：只记一条说明，不当坏版本（它现在可能就是起来了的这个进程）。
 */
function readWinResult(file, currentVersion) {
  let r;
  try { r = JSON.parse(fs.readFileSync(file, 'utf8').replace(/^﻿/, '')); } catch { return null; }
  try { fs.rmSync(file, { force: true }); } catch {}
  if (!r || typeof r.version !== 'string') return null;
  if (cmpVer(currentVersion, r.version) >= 0) return { failed: null, message: `已更新到 ${r.version}` };
  return { failed: r.version, message: `新版本 ${r.version} 没装上（安装器退出码 ${r.code}${r.installed ? `，装上的是 ${r.installed}` : ''}），还在用 ${currentVersion}，不再自动装这个版本` };
}

module.exports = { cmpVer, pickUpdate, download, alreadyHave, sha256File, winInstallDir, winUpdateScript, readWinResult, psq };
