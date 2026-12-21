/**
 * iPhone App（TestFlight）的下载引导。
 *   GET /ios              （不要登录）固定地址：配了 TestFlight 公开链接就跳过去，没配就给一个说明页
 *   GET /apk（iPhone 上） 安卓安装包在 iPhone 上没用：跳到 /ios
 *   GET /api/app/ios      （要登录）{ testflightUrl, apns, problem }：设置页“iPhone App”一块用
 * TestFlight 链接和 APNs 配置都在 ios.json 里（见 apns.ts）。
 */
import type http from 'node:http';
import { config } from './apns';

export const IOS_PATH = '/ios';

const isIPhone = (req: http.IncomingMessage) => {
  const ua = String(req.headers['user-agent'] ?? '');
  return /iPhone|iPad|iPod/.test(ua) && !/Android/.test(ua);
};

const SHARE_ICON = `<svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true" style="vertical-align:-4px"><path d="M12 3v12M8 7l4-4 4 4" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/><path d="M6 11H5v9h14v-9h-1" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>`;
const ADD_ICON = `<svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true" style="vertical-align:-4px"><rect x="4" y="4" width="16" height="16" rx="4" fill="none" stroke="currentColor" stroke-width="2"/><path d="M12 8v8M8 12h8" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>`;

/** iPhone 安装说明：主屏幕网页版（不花钱、能收通知）；配了 TestFlight 时另外给 App 的入口 */
export function pageHtml(testflightUrl: string) {
  const link = testflightUrl.replace(/[<>"']/g, '');
  return `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
<title>在 iPhone 上装 Awen</title><link rel="apple-touch-icon" href="/apple-touch-icon.png">
<style>body{font:16px/1.6 -apple-system,system-ui,sans-serif;margin:0;padding:24px 20px calc(24px + env(safe-area-inset-bottom));background:#F4EFE4;color:#1F1E1D}
@media(prefers-color-scheme:dark){body{background:#0F1714;color:#eee}.step{background:#1a2420!important}.warn{background:#3a2a12!important}}
h1{font-size:22px;margin:8px 0 4px}.muted{opacity:.7;font-size:14px}
.step{background:#fff;border-radius:14px;padding:14px 16px;margin:12px 0;display:flex;gap:12px}.n{flex:none;width:26px;height:26px;border-radius:50%;background:#1F3A2E;color:#fff;text-align:center;line-height:26px;font-weight:600}
.step b{display:block}.warn{background:#fff3dd;border-radius:12px;padding:12px 14px;margin:12px 0;font-size:15px}
a.btn,button.btn{display:block;width:100%;box-sizing:border-box;text-align:center;background:#1F3A2E;color:#fff;text-decoration:none;padding:13px;border-radius:12px;margin:16px 0;border:0;font:inherit}
a.ghost{background:transparent;color:inherit;border:1px solid currentColor}[hidden]{display:none!important}</style></head>
<body><img src="/apple-touch-icon.png" width="56" height="56" style="border-radius:13px" alt=""><h1>在 iPhone 上装 Awen</h1>
<p class="muted">不用下载 App：用 Safari 把 Awen 添加到主屏幕，就像 App 一样从桌面打开，还能收通知（iOS 16.4 及以上）。</p>
<div class="warn" id="not-safari" hidden>现在不是在 Safari 里打开的（微信、Chrome 里添加不了）。点右上角“…”选“在 Safari 中打开”，或者复制地址到 Safari：<br><b id="addr"></b> <button id="cp" type="button">复制</button></div>
<div class="warn" id="done" hidden>你已经是从主屏幕打开的了 👍 去“设置 → 通知”点“打开通知”就能收提醒。</div>
<div class="step"><span class="n">1</span><div><b>用 Safari 打开 Awen</b><span class="muted">就是现在这个网站，地址：<span class="host"></span></span></div></div>
<div class="step"><span class="n">2</span><div><b>点底部的“分享”${SHARE_ICON}</b><span class="muted">屏幕最下面中间那个方框加向上箭头的按钮（iPad 在右上角）</span></div></div>
<div class="step"><span class="n">3</span><div><b>选“添加到主屏幕”${ADD_ICON}</b><span class="muted">在分享菜单里往下滑就能看到，名字保持“Awen”，点右上角“添加”</span></div></div>
<div class="step"><span class="n">4</span><div><b>从桌面的 Awen 图标打开，登录</b><span class="muted">以后都从这个图标进，不用再开 Safari；登录一次会一直保持</span></div></div>
<div class="step"><span class="n">5</span><div><b>打开通知</b><span class="muted">在 Awen 里点“设置 → 通知 → 打开通知”，系统问的时候选“允许”。事做完了、要你拍板时就会提醒你</span></div></div>
<a class="btn" href="/">打开 Awen</a>
<p class="muted">收不到通知？看 iPhone 的“设置 → 通知 → Awen”有没有被关；必须是从主屏幕图标打开的 Awen 才能收，Safari 标签页里收不到。</p>
${link ? `<p class="muted" style="margin-top:24px">也可以装 App 版（TestFlight）：先在 App Store 装“TestFlight”，再点下面的按钮。</p><a class="btn ghost" href="${link}">在 TestFlight 里安装 App 版</a>` : ''}
<script>
var ua=navigator.userAgent,host=location.host;
[].forEach.call(document.querySelectorAll('.host'),function(e){e.textContent=host});
var standalone=navigator.standalone===true||(window.matchMedia&&matchMedia('(display-mode: standalone)').matches);
if(standalone)document.getElementById('done').hidden=false;
else if(/MicroMessenger|CriOS|FxiOS|EdgiOS|QQ\\/|Weibo|DingTalk|Lark|Feishu/i.test(ua)){var w=document.getElementById('not-safari');w.hidden=false;
document.getElementById('addr').textContent=location.origin;document.getElementById('cp').onclick=function(){var b=this;
if(navigator.clipboard)navigator.clipboard.writeText(location.origin).then(function(){b.textContent='已复制'});}}
</script></body></html>`;
}

/** 不要登录的地址。返回 false 表示不是这里的 */
export function handlePublic(req: http.IncomingMessage, res: http.ServerResponse, url: URL): boolean {
  if (req.method !== 'GET' && req.method !== 'HEAD') return false;
  if ((url.pathname === '/apk' || url.pathname === '/apk/') && isIPhone(req)) {
    res.writeHead(302, { location: IOS_PATH, 'cache-control': 'no-store' });
    res.end();
    return true;
  }
  if (url.pathname !== IOS_PATH && url.pathname !== `${IOS_PATH}/`) return false;
  const { testflightUrl } = config();
  if (testflightUrl && url.searchParams.get('app') === '1') {
    res.writeHead(302, { location: testflightUrl, 'cache-control': 'no-store' });
    res.end();
    return true;
  }
  res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
  res.end(req.method === 'HEAD' ? undefined : pageHtml(testflightUrl));
  return true;
}

/** 要登录的接口。返回 false 表示不是这里的 */
export function handleApi(req: http.IncomingMessage, res: http.ServerResponse, url: URL): boolean {
  if (req.method !== 'GET' || url.pathname !== '/api/app/ios') return false;
  const c = config();
  res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' });
  res.end(JSON.stringify({ testflightUrl: c.testflightUrl, apns: !!c.apns, problem: c.apns ? '' : c.problem }));
  return true;
}
