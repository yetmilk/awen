// 安卓 App 内更新：部署脚本把签好名的安装包和 android.json 放到 APP_RELEASE_DIR（默认 relay 的上一级 /android，
// 服务器上是 /opt/remote-claude/android），这里提供：
//   GET  /api/app/android         （要登录）最新版本：{available, versionCode, versionName, size, sha256}
//   POST /api/app/android/ticket  （要登录）换一个 30 分钟内有效的下载地址 /dl/android/<凭证>/<文件名>
//   GET  /dl/android/<凭证>/...   （不带登录头：App 原生下载、浏览器直接点链接都能用）安装包本身
//   GET  /apk                     （不要登录）固定的“下载最新安卓安装包”地址：第一次安装 / 旧版 App 手动升级时发给人点、在浏览器里输。
//                                 安装包本身不含任何账号信息（只是打开这个网站的外壳），公开下载没有额外风险。
//                                 在 App 的 WebView 里打开（App 自己装不了自己）给一个说明页，引到系统浏览器下载
// 下载凭证只能下载安装包、30 分钟过期，和 /api/file 允许把令牌放进 URL 一样，是给没法带请求头的下载用的；不把登录令牌交给原生层。
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type http from 'node:http';
import { fileURLToPath } from 'node:url';
import { attachment } from './dlname';

export interface AndroidRelease {
  versionCode: number;
  versionName: string;
  file: string;
  size: number;
  sha256: string;
  commit?: string;
  builtAt?: string;
}

const TICKET_TTL_MS = 30 * 60 * 1000;

export function releaseDir() {
  return process.env.APP_RELEASE_DIR
    ? path.resolve(process.env.APP_RELEASE_DIR)
    : path.resolve(fileURLToPath(new URL('../..', import.meta.url)), 'android');
}

/** 读 android.json，并确认安装包在、大小对得上；不对就当作没有（不给出下载不了的更新） */
export function currentRelease(dir = releaseDir()): AndroidRelease | null {
  try {
    const r = JSON.parse(fs.readFileSync(path.join(dir, 'android.json'), 'utf8')) as AndroidRelease;
    if (!Number.isInteger(r.versionCode) || r.versionCode < 1) return null;
    if (typeof r.file !== 'string' || !/^[\w.-]+\.apk$/.test(r.file)) return null;
    if (typeof r.sha256 !== 'string' || !/^[0-9a-f]{64}$/.test(r.sha256)) return null;
    const st = fs.statSync(path.join(dir, r.file));
    if (!st.isFile() || st.size !== r.size) return null;
    return { versionCode: r.versionCode, versionName: String(r.versionName ?? ''), file: r.file, size: r.size, sha256: r.sha256, commit: r.commit, builtAt: r.builtAt };
  } catch {
    return null;
  }
}

export function publicRelease(r: AndroidRelease | null) {
  if (!r) return { available: false };
  return { available: true, versionCode: r.versionCode, versionName: r.versionName, size: r.size, sha256: r.sha256 };
}

/** 凭证 → 过期时间。只在内存里：relay 重启后旧凭证失效，App 会提示重试。最多留 1000 个（多了丢最早的） */
const tickets = new Map<string, { exp: number }>();
const MAX_TICKETS = 1000;

export function issueTicket(r: AndroidRelease, now = Date.now()) {
  for (const [k, t] of tickets) if (t.exp <= now) tickets.delete(k);
  while (tickets.size >= MAX_TICKETS) tickets.delete(tickets.keys().next().value!);
  const id = crypto.randomBytes(24).toString('base64url');
  tickets.set(id, { exp: now + TICKET_TTL_MS });
  return { url: `/dl/android/${id}/${fileName(r)}`, expiresAt: now + TICKET_TTL_MS, versionCode: r.versionCode, versionName: r.versionName, size: r.size, sha256: r.sha256 };
}

export function ticketFile(id: string, now = Date.now()) {
  const t = tickets.get(id);
  if (!t) return null;
  if (t.exp <= now) {
    tickets.delete(id);
    return null;
  }
  return t;
}

function send(res: http.ServerResponse, status: number, body: unknown) {
  res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' });
  res.end(JSON.stringify(body));
}

/** 已登录的 /api/app/android*；处理了返回 true */
export function handleAppApi(req: http.IncomingMessage, res: http.ServerResponse, url: URL) {
  const route = `${req.method} ${url.pathname}`;
  if (route === 'GET /api/app/android') return send(res, 200, publicRelease(currentRelease())), true;
  if (route === 'POST /api/app/android/ticket') {
    const r = currentRelease();
    if (!r) return send(res, 404, { error: '服务器上还没有安装包' }), true;
    return send(res, 200, issueTicket(r)), true;
  }
  return false;
}

/** 固定的公开下载地址（第一次安装、旧版 App 手动升级） */
export const LATEST_PATH = '/apk';

const fileName = (r: AndroidRelease) => `Awen-${(r.versionName || String(r.versionCode)).replace(/[^\w.-]/g, '')}.apk`;

function sendApk(req: http.IncomingMessage, res: http.ServerResponse, r: AndroidRelease, name: string) {
  res.writeHead(200, {
    'content-type': 'application/vnd.android.package-archive',
    'content-length': String(r.size),
    'content-disposition': attachment(name.replace(/[^\w.-]/g, '') || r.file),
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
  });
  if (req.method === 'HEAD') return res.end();
  fs.createReadStream(path.join(releaseDir(), r.file)).on('error', () => res.destroy()).pipe(res);
}

function sendText(res: http.ServerResponse, status: number, text: string) {
  res.writeHead(status, { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' });
  res.end(text);
}

/** 是不是 Awen 安卓 App 的 WebView 在打开页面（不是 App 原生下载：原生下载不带 ErrandAndroid 的 UA 后缀，也不是 document 请求） */
function fromAppWebView(req: http.IncomingMessage) {
  const ua = String(req.headers['user-agent'] ?? '');
  const dest = String(req.headers['sec-fetch-dest'] ?? '');
  return /ErrandAndroid\//.test(ua) && (dest === 'document' || dest === 'iframe' || (!dest && /text\/html/.test(String(req.headers.accept ?? ''))));
}

/**
 * 在 App 里点了 /apk：App 的 WebView 装不了自己（旧版 App 连下载都不接），给一个说明页。
 * “用浏览器下载”的链接故意写成 http://：App（Capacitor）把协议和自己不同的链接交给系统浏览器打开，
 * 服务器的 Caddy 再把 8443 上的明文 HTTP 308 跳到 https://（deploy/Caddyfile 的 http_redirect），浏览器就下载了。
 */
function landingHtml(r: AndroidRelease) {
  const ver = r.versionName.replace(/[^\w.-]/g, '');
  return `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>下载 Awen 安卓 App</title>
<style>body{font:16px/1.6 system-ui,sans-serif;margin:0;padding:24px;background:#F6F5F1;color:#1F1E1D}
@media(prefers-color-scheme:dark){body{background:#1F1E1D;color:#eee}code{background:#333!important}}
a.btn{display:block;text-align:center;background:#C96442;color:#fff;text-decoration:none;padding:12px;border-radius:10px;margin:16px 0}
code{word-break:break-all;background:#eae8e1;padding:2px 4px;border-radius:4px}button{font:inherit;padding:6px 12px}ol{padding-left:1.2em}</style></head>
<body><h2>Awen 安卓 App ${ver}</h2>
<p>App 里装不了自己的新版本，要用手机浏览器下载安装包：</p>
<a class="btn" id="go" href="${LATEST_PATH}">用浏览器下载</a>
<ol><li>点上面的按钮，会打开手机浏览器开始下载（没反应就复制下面的地址，粘贴到浏览器里打开）</li>
<li>下载完点开安装包；第一次会提示“允许安装未知应用”，按提示允许浏览器 / 文件管理安装</li>
<li>点“更新”覆盖安装：App 里的登录、设置都会保留</li></ol>
<p>下载地址：<code id="u"></code> <button id="cp" type="button">复制</button></p>
<p style="opacity:.7;font-size:14px">装好新版以后，有新版本时 App 里会直接提示“更新”，点一下就装，不用再来这里。</p>
<script>
var https='https://'+location.host+'${LATEST_PATH}';
document.getElementById('u').textContent=https;
document.getElementById('go').href='http://'+location.host+'${LATEST_PATH}';
document.getElementById('cp').onclick=function(){var b=this;function ok(){b.textContent='已复制'}
if(navigator.clipboard&&navigator.clipboard.writeText){navigator.clipboard.writeText(https).then(ok,fb)}else fb();
function fb(){var t=document.createElement('textarea');t.value=https;document.body.appendChild(t);t.select();try{document.execCommand('copy');ok()}catch(e){}t.remove()}};
</script></body></html>`;
}

/** /dl/android/<凭证>/<文件名>：不要登录头；凭证无效 / 过期 404。/apk：不要登录，最新的安装包 */
export function handleDownload(req: http.IncomingMessage, res: http.ServerResponse, url: URL) {
  const latest = url.pathname === LATEST_PATH || url.pathname === `${LATEST_PATH}/`;
  if (!latest && !url.pathname.startsWith('/dl/android/')) return false;
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.writeHead(405);
    res.end();
    return true;
  }
  const r = currentRelease();
  if (latest) {
    if (!r) return sendText(res, 404, '服务器上还没有安卓安装包。'), true;
    if (fromAppWebView(req)) {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
      res.end(landingHtml(r));
      return true;
    }
    sendApk(req, res, r, fileName(r));
    return true;
  }
  const id = url.pathname.split('/')[3] ?? '';
  const t = ticketFile(id);
  // 凭证签发后又部署了新版本：照样给最新的（App 会按 sha256 校验，对不上就提示重试）
  if (!t || !r) return sendText(res, 404, '下载链接无效或已过期，请回到 Awen 重新点“更新”。'), true;
  sendApk(req, res, r, url.pathname.split('/')[4] ?? '');
  return true;
}
