// 等你验收的提醒（relay/src/acceptgate.ts）：Awen 聊天里那条消息下面直接放视频 / 截图，点了就能看。
// 工人交的成品（media）用成品卡片（app.js 的 deliverItemHtml，会自己要链接）；没走 deliverables 的电脑上的文件（mediaFiles）
// 按那个会话的工作目录找，视频默认放压缩版（和会话里一样）。手机 App、电脑端都是这个网页，所以三处都能直接播放。
(function () {
  const e = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
  function fileHtml(f) {
    const token = (window.S && S.token) || '';
    const url = `/api/file?project=${encodeURIComponent(f.projectId)}&path=${encodeURIComponent(f.path)}&session=${encodeURIComponent(f.sessionId)}&token=${encodeURIComponent(token)}`;
    const video = /\.(mp4|mov|webm|m4v)$/i.test(f.path);
    const el = video
      ? `<button class="media-play" data-action="play-video" data-src="${e(url + '&v=preview')}">▶ 播放视频<small>压缩版，加载更快</small></button>`
      : `<a href="${e(url)}" target="_blank" rel="noopener"><img src="${e(url + '&v=preview')}" loading="lazy" alt="" /></a>`;
    return `<figure class="media">${el}<figcaption><a href="${e(url)}" target="_blank" rel="noopener">${e(f.path)}${video ? ' · 原视频' : ' · 原图'}</a></figcaption></figure>`;
  }
  window.awenAccept = {
    html(ev) {
      const items = (ev.media || []).filter((x) => x && x.id && x.kind !== 'html');
      const files = ev.mediaFiles || [];
      if (!items.length && !files.length) return '';
      const cards = items.length && typeof deliverItemHtml === 'function' ? `<div class="dl-grid${items.length === 1 ? ' one' : ''}">${items.map(deliverItemHtml).join('')}</div>` : '';
      return `<div class="accept-media">${cards}${files.map(fileHtml).join('')}</div>`;
    },
  };
})();
