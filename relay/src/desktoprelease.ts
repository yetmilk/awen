// 电脑端安装包和更新包的下载（不用登录：安装包 / 更新包里没有任何账号信息，和 /apk 一样公开下载没有额外风险）。
// 发布目录 DESKTOP_RELEASE_DIR（默认 relay 的上一级 /desktop，服务器上是 /opt/remote-claude/desktop）：
//   agent/latest.json + awen-agent-<版本>-<平台>.tgz   接活程序的更新包（agent/scripts/build-package.mjs 打的）
//   app/latest.json   + 安装包（Awen-<版本>-arm64-mac.zip / .dmg、Awen-Setup-<版本>-x64.exe）
//     app/latest.json：{ version, files: { "darwin-arm64": {file, sha256, size}, "darwin-arm64-dmg": {...}, "win32-x64": {...} } }
// 路由：
//   GET /releases/agent/<文件>、/releases/app/<文件>   文件本身（文件名白名单，防止读到目录外）
//   GET /download/mac、/download/mac-intel、/download/win   跳到最新安装包（网页“添加电脑”里的下载按钮）
//   GET /i/<安装码>.sh、/i/<安装码>.ps1   一行命令安装的脚本（安装码由手机在“添加电脑”里生成，脚本里交给 App 兑换）
import fs from 'node:fs';
import type http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { publicBase } from './pairing';
import { attachment } from './dlname';

export function desktopReleaseDir() {
  return process.env.DESKTOP_RELEASE_DIR
    ? path.resolve(process.env.DESKTOP_RELEASE_DIR)
    : path.resolve(fileURLToPath(new URL('../..', import.meta.url)), 'desktop');
}

const FILE = /^[\w][\w.+-]{0,120}\.(tgz|zip|dmg|exe|json|blockmap|yml)$/;
const TYPES: Record<string, string> = {
  '.json': 'application/json',
  '.tgz': 'application/gzip',
  '.zip': 'application/zip',
  '.dmg': 'application/x-apple-diskimage',
  '.exe': 'application/vnd.microsoft.portable-executable',
};

export interface AppFile { file: string; sha256: string; size: number }
export interface AppLatest { version: string; files: Record<string, AppFile> }

export function appLatest(dir = desktopReleaseDir()): AppLatest | null {
  try {
    const r = JSON.parse(fs.readFileSync(path.join(dir, 'app', 'latest.json'), 'utf8'));
    return typeof r?.version === 'string' && r.files && typeof r.files === 'object' ? r : null;
  } catch {
    return null;
  }
}

function sendFile(req: http.IncomingMessage, res: http.ServerResponse, file: string) {
  let st: fs.Stats;
  try {
    st = fs.statSync(file);
    if (!st.isFile()) throw new Error();
  } catch {
    res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' });
    return res.end('没有这个文件');
  }
  const json = file.endsWith('.json');
  res.writeHead(200, {
    'content-type': TYPES[path.extname(file)] ?? 'application/octet-stream',
    'content-length': st.size,
    'cache-control': json ? 'no-store' : 'public, max-age=86400',
    ...(json ? {} : { 'content-disposition': attachment(path.basename(file)) }),
  });
  if (req.method === 'HEAD') return res.end();
  fs.createReadStream(file).pipe(res);
}

const CODE = /^[A-Z2-9]{10}$/;

export function macScript(base: string, code: string) {
  return `#!/bin/bash
# Awen 一行命令安装（macOS）：下载 Awen（Errand.app）到 ~/Applications，打开后用安装码自动接到你的账号。不需要管理员密码。
set -euo pipefail
BASE='${base}'
CODE='${code}'
case "$(uname -m)" in arm64) KEY=darwin-arm64 ;; x86_64) KEY=darwin-x64 ;; *) echo "不支持的 CPU：$(uname -m)"; exit 1 ;; esac
echo "Awen 安装程序"
TMP=$(mktemp -d); trap 'rm -rf "$TMP"' EXIT
curl -fsSL "$BASE/releases/app/latest.json" -o "$TMP/latest.json"
# 不依赖 python / jq：用系统自带的 JavaScript（osascript）读 JSON
read -r FILE SHA VER < <(osascript -l JavaScript -e "const j=JSON.parse($.NSString.stringWithContentsOfFileEncodingError('$TMP/latest.json',4,null).js);const f=j.files['$KEY'];f?f.file+' '+f.sha256+' '+j.version:''")
[ -n "\${FILE:-}" ] || { echo "服务器上还没有 $KEY 的安装包"; exit 1; }
echo "✓ 最新版本 $VER，正在下载（$FILE）"
curl -fL --progress-bar "$BASE/releases/app/$FILE" -o "$TMP/$FILE"
[ "$(shasum -a 256 "$TMP/$FILE" | cut -d' ' -f1)" = "$SHA" ] || { echo "下载的文件校验不对，已停止"; exit 1; }
# 装到哪里：默认 ~/Applications（不要管理员密码）；ERRAND_APP_DIR 可以改（测试用）
DIR="\${ERRAND_APP_DIR:-$HOME/Applications}"
mkdir -p "$DIR"
if [ -z "\${ERRAND_APP_DIR:-}" ] && pgrep -xq Errand; then osascript -e 'quit app id "io.errand.desktop"' >/dev/null 2>&1 || true; sleep 2; fi
rm -rf "$DIR/Errand.app"
ditto -x -k "$TMP/$FILE" "$DIR"
echo "✓ 已安装到 $DIR/Errand.app"
# curl 下载的文件没有“来自网络”的隔离标记，打开时不会被系统拦截
if [ "\${ERRAND_NO_OPEN:-}" = 1 ]; then echo "（ERRAND_NO_OPEN=1：不打开）安装码 $CODE"; exit 0; fi
open -a "$DIR/Errand.app" --args "--pair-code=$CODE"
echo "✓ 已打开 Awen，正在接到你的账号。回到手机上看：这台电脑会显示在线。"
`;
}

export function winScript(base: string, code: string) {
  return `# Awen 一行命令安装（Windows）：下载安装 Awen（装在当前用户下，不需要管理员），打开后用安装码自动接到你的账号。
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$Base = '${base}'
$Code = '${code}'
Write-Host 'Awen 安装程序'
$key = if ($env:PROCESSOR_ARCHITECTURE -eq 'ARM64') { 'win32-arm64' } else { 'win32-x64' }
$latest = Invoke-RestMethod "$Base/releases/app/latest.json"
$f = $latest.files.$key
if (-not $f) { $f = $latest.files.'win32-x64' }
if (-not $f) { throw '服务器上还没有 Windows 安装包' }
Write-Host "最新版本 $($latest.version)，正在下载 $($f.file)"
$exe = Join-Path $env:TEMP $f.file
Invoke-WebRequest "$Base/releases/app/$($f.file)" -OutFile $exe -UseBasicParsing
if ((Get-FileHash $exe -Algorithm SHA256).Hash.ToLower() -ne $f.sha256) { throw '下载的文件校验不对，已停止' }
Get-Process Errand -ErrorAction SilentlyContinue | Stop-Process -Force
$dir = Join-Path $env:LOCALAPPDATA 'Programs\\Errand'
Start-Process -FilePath $exe -ArgumentList '/S', "/D=$dir" -Wait
Remove-Item $exe -Force -ErrorAction SilentlyContinue
Write-Host "已安装到 $dir"
Start-Process -FilePath (Join-Path $dir 'Errand.exe') -ArgumentList "--pair-code=$Code"
Write-Host '已打开 Awen，正在接到你的账号。回到手机上看：这台电脑会显示在线。'
`;
}

/** 处理了返回 true */
export function handleDesktopRelease(req: http.IncomingMessage, res: http.ServerResponse, url: URL, publicUrl = '', dir = desktopReleaseDir()): boolean {
  if (req.method !== 'GET' && req.method !== 'HEAD') return false;
  const p = url.pathname;
  let m = /^\/releases\/(agent|app)\/([^/]+)$/.exec(p);
  if (m) {
    const name = decodeURIComponent(m[2]);
    if (!FILE.test(name)) {
      res.writeHead(404);
      res.end();
      return true;
    }
    sendFile(req, res, path.join(dir, m[1], name));
    return true;
  }
  m = /^\/download\/(mac|mac-intel|win)$/.exec(p);
  if (m) {
    const key = { mac: 'darwin-arm64-dmg', 'mac-intel': 'darwin-x64-dmg', win: 'win32-x64' }[m[1] as 'mac']!;
    const r = appLatest(dir);
    const f = r?.files[key] ?? r?.files[key.replace(/-dmg$/, '')];
    if (!f || !FILE.test(f.file)) {
      res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' });
      res.end('还没有发布这个系统的安装包');
      return true;
    }
    res.writeHead(302, { location: `/releases/app/${encodeURIComponent(f.file)}`, 'cache-control': 'no-store' });
    res.end();
    return true;
  }
  m = /^\/i\/([A-Za-z2-9]{10})\.(sh|ps1)$/.exec(p);
  if (m) {
    const code = m[1].toUpperCase();
    const base = publicBase(req, publicUrl);
    if (!CODE.test(code) || !base) {
      res.writeHead(404);
      res.end();
      return true;
    }
    res.writeHead(200, { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' });
    res.end(m[2] === 'sh' ? macScript(base, code) : winScript(base, code));
    return true;
  }
  return false;
}
