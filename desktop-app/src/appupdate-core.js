// App 外壳更新里不依赖 Electron 的部分（appupdater.js 用；单独拆出来好在 Node 里测，见 test/appupdate-core.test.mjs）：
//   pickUpdate      读服务器的 /releases/app/latest.json，挑出本机该装的文件（版本按数字逐段比较，不用字符串比较）
//   download        下载到 .part → 校验大小和 sha256 → 改名；可看进度、可取消；校验不对就删掉
//   winUpdateScript Windows 安装用的 PowerShell 脚本：等旧 App 退出 → 静默覆盖安装（NSIS /S --updated /D=原目录）
//                   → 核对装上的版本 → 打开新版本 → 把结果写进 win-result.json（下次启动读，失败的版本记成坏版本不再自动装）
//   winInstallDir   当前是不是“安装包装的”（目录里有卸载程序）；免安装目录 / 开发运行不能自己覆盖安装，退回“打开下载页”
'use strict';

const cp = require('node:child_process');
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

/** 内容不对（不是网络问题）：调用方别马上重下 */
const bad = (m) => Object.assign(new Error(m), { integrity: true });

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
 * 断点续传：网络断了 / 超时留着 .part，下次带 Range 接着下（安装包 120MB，慢网一次下不完、服务器部署重启也会掐断下载）；
 * 取消、内容不对（大小 / 哈希 / HTTP 错误）才删掉重来。
 * opts.signal 取消（抛 AbortError，.part 删掉；超时的 signal 不算取消）；opts.onProgress(received, total) 最多每 300ms 调一次。
 */
async function download(url, dest, want, opts = {}) {
  const { signal, onProgress, fetchImpl = fetch } = opts;
  const part = dest + '.part';
  let keep = false; // 这次失败后留不留 .part
  try {
    let have = 0;
    try { have = fs.statSync(part).size; } catch {}
    if (have && (!want.size || have >= want.size)) { fs.rmSync(part, { force: true }); have = 0; }
    keep = have > 0; // 连不上：已经下的那部分还有用
    const res = await fetchImpl(url, { signal, ...(have ? { headers: { range: `bytes=${have}-` } } : {}) });
    keep = have > 0 && (res.status >= 500 || res.status === 429); // 服务器正在部署重启：过会儿接着下
    if (!res.ok || !res.body) throw new Error(`下载失败 HTTP ${res.status}`);
    keep = false;
    // 服务器不认 Range（200）或给的不是接着的那一段：从头下
    const resumed = have > 0 && res.status === 206 && new RegExp(`^bytes ${have}-`).test(res.headers.get('content-range') || '');
    if (res.status === 206 && !resumed) throw new Error('服务器给的续传位置不对');
    const total = want.size || Number(res.headers.get('content-length')) || 0;
    const h = crypto.createHash('sha256');
    if (resumed) for await (const chunk of fs.createReadStream(part)) h.update(chunk);
    let received = resumed ? have : 0;
    let last = 0;
    // pipeline：磁盘写不进（满了、没权限、被占用）、网络断、取消，都会让整个下载失败（不会卡住或让主进程崩掉）
    const meter = new Transform({
      transform(chunk, _enc, cb) {
        h.update(chunk);
        received += chunk.length;
        if (want.size && received > want.size) return cb(bad('下载的安装包比说好的大，已停止'));
        const now = Date.now();
        if (onProgress && now - last >= 300) { last = now; onProgress(received, total); }
        cb(null, chunk);
      },
    });
    const src = Readable.fromWeb(res.body);
    src.once('error', () => { keep = received > 0; }); // 网络断的（不是内容不对、不是写不进磁盘）
    await pipeline(src, meter, fs.createWriteStream(part, resumed ? { flags: 'a' } : {}), ...(signal ? [{ signal }] : []));
    keep = false;
    if (onProgress) onProgress(received, total);
    if (want.size && received !== want.size) throw bad(`下载不完整（${received}/${want.size} 字节）`);
    if (h.digest('hex') !== want.sha256 || (resumed && !(await alreadyHave(part, want)))) throw bad('下载的安装包校验不对'); // 续传的再核对一遍盘上的整个文件
    fs.renameSync(part, dest);
    return dest;
  } catch (err) {
    if (signal && signal.aborted) keep = !!(signal.reason && signal.reason.name === 'TimeoutError');
    if (!keep) try { fs.rmSync(part, { force: true }); } catch {}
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
 * 加固点：
 * 1. 先等旧主进程退出，再等安装目录下所有同名 Errand.exe 彻底退净（超时强清），避免占文件或撞单实例锁；
 * 2. 静默安装后若 exe 丢失，自动静默重试一次（不在无人值守时弹交互式安装窗口）；
 * 3. 结果先写进 resultFile，再带存活检测与最多 launchRetries 次重试拉起 App（秒退立即重试），避免退出后起不来。
 * stopApp：调用方不是 App 自己（老外壳不会自更新，由接活程序代装，agent/src/shellassist.ts），先结束 App 再装；
 * hidden：装完只在托盘待命；更新前窗口开着的传 false，装完把窗口开回来。
 */
function winUpdateScript({ pid, installer, dir, exeName = 'Errand.exe', version, resultFile, okFile, okWaitS = 90, launchRetries = 3, log, stopApp = false, hidden = true }) {
  const maxLaunch = Math.max(1, Math.min(5, Math.round(Number(launchRetries) || 3)));
  const totalWait = Math.max(1, Math.round(Number(okWaitS) || 90));
  const perWait = Math.max(20, Math.ceil(totalWait / maxLaunch));
  const exeProc = path.win32.basename(exeName, '.exe');
  return `# Awen 外壳更新（Windows）：等旧进程退净 → 静默覆盖安装 ${version} → 带检测与重试拉起；结果写进 win-result.json
$ErrorActionPreference = 'Continue'
$Installer = ${psq(installer)}
$Dir = ${psq(dir)}
$Exe = Join-Path $Dir ${psq(exeName)}
$ExeProc = ${psq(exeProc)}
$Version = ${psq(version)}
$Result = ${psq(resultFile)}
$Ok = ${psq(okFile)}
$Log = ${psq(log)}
$MaxLaunch = ${maxLaunch}
$PerWait = ${perWait}
function Say($m) { try { Add-Content -LiteralPath $Log -Value ("[" + (Get-Date -Format s) + "] " + $m) -Encoding UTF8 } catch {} }
function Done($code, $installed) {
  $o = [ordered]@{ version = $Version; code = $code; installed = $installed; at = [DateTimeOffset]::Now.ToUnixTimeMilliseconds() }
  try { ($o | ConvertTo-Json -Compress) | Set-Content -LiteralPath $Result -Encoding UTF8 } catch {}
}
function DirProcs {
  $out = @()
  try {
    $dirNorm = $Dir.TrimEnd('\\').ToLowerInvariant()
    foreach ($p in @(Get-Process -Name $ExeProc -ErrorAction SilentlyContinue)) {
      try {
        $pPath = $p.Path
        if ($pPath -and $pPath.ToLowerInvariant().StartsWith($dirNorm + '\\')) { $out += $p }
      } catch {}
    }
  } catch {}
  return $out
}
function RunInstall {
  $c = -1
  try {
    $p = Start-Process -FilePath $Installer -ArgumentList ("--updated /S /D=" + $Dir) -Wait -PassThru
    $c = $p.ExitCode
  } catch { Say ("安装器没能运行：" + $_.Exception.Message) }
  return $c
}
Say "开始更新到 $Version（pid=${Number(pid)}）"
${stopApp ? `Stop-Process -Id ${Number(pid)} -Force -ErrorAction SilentlyContinue\n` : ''}# 1. 等旧 App 主进程退出（最多 45 秒），再等安装目录下所有 Errand.exe 彻底退净，避免占文件或撞单实例锁
for ($i = 0; $i -lt 90; $i++) { if (-not (Get-Process -Id ${Number(pid)} -ErrorAction SilentlyContinue)) { break }; Start-Sleep -Milliseconds 500 }
for ($i = 0; $i -lt 30; $i++) { if ((DirProcs).Count -eq 0) { break }; Start-Sleep -Milliseconds 500 }
$left = @(DirProcs)
if ($left.Count -gt 0) {
  Say ("仍有 " + $left.Count + " 个旧进程未退净，强制结束：" + (($left | ForEach-Object { $_.Id }) -join ','))
  foreach ($p in $left) { try { Stop-Process -Id $p.Id -Force -ErrorAction SilentlyContinue } catch {} }
  for ($i = 0; $i -lt 10; $i++) { if ((DirProcs).Count -eq 0) { break }; Start-Sleep -Milliseconds 500 }
}
Say ("静默安装前残留进程数：" + (DirProcs).Count)
# 2. 静默安装（参数作为一整个字符串传，/D= 不能带引号）
$code = RunInstall
Say "安装器退出码 $code"
# 3. 核对装上的版本（exe 的产品版本），不对就当失败；若旧版已卸掉但新版 exe 缺失，静默重试一次（无人值守不弹窗）
$installed = ''
try { $installed = (Get-Item -LiteralPath $Exe).VersionInfo.ProductVersion } catch {}
Say "装上的版本 $installed"
if (-not (Test-Path -LiteralPath $Exe)) {
  Say "找不到 $Exe，3 秒后静默重试安装"
  Start-Sleep -Seconds 3
  $code = RunInstall
  Say "重试安装器退出码 $code"
  $installed = ''
  try { $installed = (Get-Item -LiteralPath $Exe).VersionInfo.ProductVersion } catch {}
  Say "重试后装上的版本 $installed"
}
# electron-builder 写的产品版本是 "<版本>.0"（实测 2026.1215.7 → 2026.1215.7.0）；不能只比前缀（2026.1215.1 会误认 2026.1215.10）
$okInstall = ($code -eq 0) -and (($installed -eq $Version) -or ($installed -like "$Version.*"))
# 4. 先写结果（App 一启动就读它），再带存活检测与重试拉起 App；失败时带上 --app-update-failed，App 会记下这个版本不再自动装
try { Remove-Item -LiteralPath $Ok -Force -ErrorAction SilentlyContinue } catch {}
Done $code $installed
$started = $false
$attempts = 0
if (Test-Path -LiteralPath $Exe) {
  $launchArgs = if ($okInstall) { '${hidden ? '--hidden' : '--updated'}' } else { '${hidden ? '--hidden ' : ''}--app-update-failed=' + $Version }
  for ($attempt = 1; $attempt -le $MaxLaunch; $attempt++) {
    $attempts = $attempt
    $stale = @(DirProcs)
    if ($stale.Count -gt 0) {
      Say ("第 " + $attempt + " 次拉起前清理残留进程：" + (($stale | ForEach-Object { $_.Id }) -join ','))
      foreach ($p in $stale) { try { Stop-Process -Id $p.Id -Force -ErrorAction SilentlyContinue } catch {} }
      Start-Sleep -Seconds 1
    }
    Say ("第 " + $attempt + "/" + $MaxLaunch + " 次拉起 " + $Exe + "（参数：" + $launchArgs + "）")
    $lp = $null
    try { $lp = Start-Process -FilePath $Exe -ArgumentList $launchArgs -PassThru } catch { Say ("拉起异常：" + $_.Exception.Message) }
    $aliveSecs = 0
    for ($i = 0; $i -lt $PerWait; $i++) {
      Start-Sleep -Seconds 1
      if ($okInstall -and (Test-Path -LiteralPath $Ok)) { $started = $true; break }
      $runningNow = @(DirProcs)
      if ($runningNow.Count -gt 0) {
        $aliveSecs++
        if ((-not $okInstall) -and ($aliveSecs -ge 10)) { $started = $true; break }
      } else {
        $exited = $true
        if ($lp) { try { $exited = $lp.HasExited } catch {} }
        if ($exited) {
          Say ("第 " + $attempt + " 次拉起后进程提前退出（" + $i + "s），准备重试")
          break
        }
      }
    }
    if ($started) { break }
    if ($attempt -lt $MaxLaunch) {
      Say ("第 " + $attempt + " 次拉起未确认就绪，3 秒后重试")
      Start-Sleep -Seconds 3
    }
  }
} else {
  Say "重试安装后仍找不到 $Exe，保留安装包 $Installer 不弹窗"
}
Say ("新版本起来了：" + $started + "（尝试 " + $attempts + " 次，okInstall=" + $okInstall + "）")
if ($okInstall -and $started) { try { Remove-Item -LiteralPath $Installer -Force -ErrorAction SilentlyContinue } catch {} }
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

/**
 * Windows：启动安装脚本，它活得比我们久。中间隔一层马上退出的 PowerShell 用 Start-Process 起它：
 * - 不能用 spawn 的 detached：没有控制台的 powershell.exe 会直接以 0 退出、脚本一行都不跑（2026-12-23 在真 Windows 上实测），App 就退出了再也不回来；
 * - 接活程序收尾时会结束自己的整棵子进程树，隔一层就不在树里。
 */
function launchWinScript(script, env = process.env) {
  const args = `-NoProfile -NonInteractive -ExecutionPolicy Bypass -WindowStyle Hidden -File "${script}"`;
  return new Promise((resolve, reject) => {
    cp.execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', `$ErrorActionPreference = 'Stop'; Start-Process -FilePath powershell.exe -WindowStyle Hidden -ArgumentList ${psq(args)}`],
      { windowsHide: true, timeout: 60_000, env }, (err, _out, stderr) => (err ? reject(new Error(String(stderr || err.message).trim())) : resolve()));
  });
}

/** Mac：App 所在的 .app（上一级目录要能写）；换不了返回 null */
function macBundle(execPath) {
  const bundle = path.resolve(execPath, '..', '..', '..');
  if (!bundle.endsWith('.app') || bundle.startsWith('/Volumes/')) return null; // 不在 .app 里 / 在 dmg 里直接运行
  try { fs.accessSync(path.dirname(bundle), fs.constants.W_OK); } catch { return null; }
  return bundle;
}

/**
 * Mac 换外壳的脚本：等旧 App 退出 → 换掉 .app → 打开；新版本 okWaitS 秒内没起来（没写 ok 文件）就换回旧版本。
 * 直接运行 App 里的可执行文件（不用 open）：环境变量原样传下去（独立数据目录的测试也不会跑到真实的设置目录）。
 * agentPid / readyFile：接活程序替老外壳换（agent/src/shellassist.ts）。先解压好，再停住旧 App（免得它把接活程序又拉起来），写 readyFile；
 * 接活程序看到后把在跑的执行交接出去、自己退出，这里才结束旧 App。它 40 秒没退，就放开旧 App，什么都不换。
 */
function macUpdateScript({ pid, app, zip, okFile, okWaitS = 90, version, hidden = true, agentPid, readyFile }) {
  const q = (s) => "'" + String(s).replace(/'/g, "'\\''") + "'";
  return `#!/bin/bash
PID=${Number(pid)}
APP=${q(app)}
OLD=${q(app + '.old')}
OK=${q(okFile)}
trap 'rm -f "$0"' EXIT
unpack() { NEW=$(mktemp -d); ditto -x -k ${q(zip)} "$NEW" && [ -d "$NEW/Errand.app" ]; }
${agentPid ? `# 接活程序还在不在。它的父进程（旧 App）停着、没法收尸，退出后会是僵尸进程，kill -0 仍然成功：看状态
left() { case "$(ps -o stat= -p ${Number(agentPid)})" in ''|Z*) return 1;; esac; }
giveup() { kill -CONT $PID; rm -rf "$NEW"; rm -f "$READY"; exit 1; }
READY=${q(readyFile)}
unpack || { rm -rf "$NEW"; exit 1; }
kill -STOP $PID || { rm -rf "$NEW"; exit 1; }
left || giveup # 解压这会儿它自己重启过了：旧 App 下面是新的一个，没交接，不能动
touch "$READY"
for i in $(seq 1 400); do left || break; [ -f "$READY" ] || giveup; sleep 0.1; done # READY 被它删掉 = 又来了交接不了的活，不换了
left && giveup
rm -f "$READY"
kill -KILL $PID
` : ''}for i in $(seq 1 60); do kill -0 $PID 2>/dev/null || break; sleep 0.5; done
if ${agentPid ? 'true' : 'unpack'}; then
  rm -rf "$OLD"
  mv "$APP" "$OLD" && mv "$NEW/Errand.app" "$APP"
  [ -d "$APP" ] || mv "$OLD" "$APP"
fi
rm -rf "$NEW"
nohup "$APP/Contents/MacOS/Errand" ${hidden ? '--hidden' : '--updated'} >/dev/null 2>&1 &
if [ -d "$OLD" ]; then
  for i in $(seq 1 ${Math.max(1, Math.round(okWaitS))}); do [ -f "$OK" ] && break; sleep 1; done
  if [ ! -f "$OK" ]; then
    # 会话服务（--session-host）里可能还有在跑的执行，不杀，换回旧版本后接回去
    for p in $(pgrep -f "$APP/Contents/MacOS/"); do ps -o command= -p $p | grep -q -- --session-host || kill $p; done; sleep 2
    rm -rf "$APP" && mv "$OLD" "$APP"
    nohup "$APP/Contents/MacOS/Errand" ${hidden ? '--hidden ' : ''}--app-update-failed=${version} >/dev/null 2>&1 &
  else
    rm -rf "$OLD"
  fi
fi
`;
}

module.exports = { macBundle, macUpdateScript, launchWinScript, cmpVer, pickUpdate, download, alreadyHave, sha256File, winInstallDir, winUpdateScript, readWinResult, psq };
