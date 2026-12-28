// 等你验收的提醒（relay/src/acceptgate.ts）：待你处理卡片 / Awen 聊天里直接放视频 / 截图，点了就能看。
// 工人交的成品（media）用成品卡片（app.js 的 deliverItemHtml，会自己要链接）；没走 deliverables 的电脑上的文件（mediaFiles）
// 按那个会话的工作目录找，视频默认放压缩版（和会话里一样）。附件超过 4 个时折叠余下的并写明数量，点一下原地展开全部。
(function () {
  const FOLD_AT = 4;
  const openKeys = new Set();
  const e = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
  const isVideoFile = (p) => /\.(mp4|mov|webm|m4v)$/i.test(String(p || ''));
  function fileHtml(f, extra = false) {
    const token = (typeof S !== 'undefined' && S.token) || '';
    const url = `/api/file?project=${encodeURIComponent(f.projectId)}&path=${encodeURIComponent(f.path)}&session=${encodeURIComponent(f.sessionId)}&token=${encodeURIComponent(token)}`;
    const video = isVideoFile(f.path);
    const el = video
      ? `<button class="media-play" data-action="play-video" data-src="${e(url + '&v=preview')}">▶ 播放视频<small>压缩版，加载更快</small></button>`
      : `<a href="${e(url)}" target="_blank" rel="noopener"><img src="${e(url + '&v=preview')}" loading="lazy" alt="" /></a>`;
    return `<figure class="media${extra ? ' accept-extra' : ''}">${el}<figcaption><a href="${e(url)}" target="_blank" rel="noopener">${e(f.path)}${video ? ' · 原视频' : ' · 原图'}</a></figcaption></figure>`;
  }
  function countLabel(list) {
    let v = 0, img = 0, other = 0;
    for (const x of list) {
      if (x.kind === 'video' || (x.path && isVideoFile(x.path))) v++;
      else if (x.kind === 'image' || x.path) img++;
      else other++;
    }
    const parts = [];
    if (v) parts.push(`${v} 个视频`);
    if (img) parts.push(`${img} 张图`);
    if (other) parts.push(`${other} 个附件`);
    return parts.join('、') || `${list.length} 个附件`;
  }
  function moreBtn(key, rest, total, expanded) {
    const detail = countLabel(rest);
    const label = expanded ? `收起其余 ${rest.length} 个附件（共 ${total} 个）` : `展开其余 ${rest.length} 个附件（${detail}，共 ${total} 个）`;
    return `<button type="button" class="accept-more-btn" data-accept-more="${e(key)}" data-rest="${rest.length}" data-total="${total}" data-detail="${e(detail)}" aria-expanded="${expanded ? 'true' : 'false'}">${e(label)}</button>`;
  }
  document.addEventListener('click', (ev) => {
    const btn = ev.target.closest?.('[data-accept-more]');
    if (!btn) return;
    ev.preventDefault();
    ev.stopPropagation();
    const key = btn.dataset.acceptMore;
    const wrap = btn.closest('.accept-media-wrap');
    if (!key || !wrap) return;
    const expanded = !wrap.classList.contains('expanded');
    wrap.classList.toggle('expanded', expanded);
    if (expanded) openKeys.add(key);
    else openKeys.delete(key);
    btn.setAttribute('aria-expanded', expanded ? 'true' : 'false');
    btn.textContent = expanded
      ? `收起其余 ${btn.dataset.rest} 个附件（共 ${btn.dataset.total} 个）`
      : `展开其余 ${btn.dataset.rest} 个附件（${btn.dataset.detail}，共 ${btn.dataset.total} 个）`;
  });
  window.awenAccept = {
    html(ev) {
      const items = (ev.media || []).filter((x) => x && x.id && x.kind !== 'html' && x.kind !== 'markdown' && x.kind !== 'file');
      const plain = (ev.media || []).filter((x) => x && x.id && x.kind === 'file'); // Awen 发的文件（chatfile.js）
      const docs = (ev.media || []).filter((x) => x && x.id && x.kind === 'markdown');
      const files = ev.mediaFiles || [];
      if (!items.length && !docs.length && !plain.length && !files.length) return '';
      let cards = '';
      if (items.length && typeof deliverItemHtml === 'function') {
        const vidCount = items.filter((x) => x.kind === 'video').length;
        const multiCls = vidCount >= 2 ? ' multi-vid' : '';
        if (items.length > FOLD_AT) {
          const key = `m:${items[0].id}:${items.length}`;
          const expanded = openKeys.has(key);
          const rest = items.slice(FOLD_AT);
          const rendered = items.map((x, i) => {
            const h = deliverItemHtml(x);
            return i >= FOLD_AT ? h.replace('<figure class="', '<figure class="accept-extra ') : h;
          }).join('');
          cards = `<div class="accept-media-wrap${expanded ? ' expanded' : ''}"><div class="dl-grid${items.length === 1 ? ' one' : ''}${multiCls}">${rendered}</div>${moreBtn(key, rest, items.length, expanded)}</div>`;
        } else {
          cards = `<div class="dl-grid${items.length === 1 ? ' one' : ''}${multiCls}">${items.map(deliverItemHtml).join('')}</div>`;
        }
      }
      const docCards = docs.length && window.AwenMdView?.deliverMdCardHtml ? docs.map((x) => window.AwenMdView.deliverMdCardHtml(x)).join('') : '';
      let fileCards = '';
      if (files.length > FOLD_AT) {
        const fkey = `f:${files[0].path}:${files.length}`;
        const expanded = openKeys.has(fkey);
        const rest = files.slice(FOLD_AT);
        fileCards = `<div class="accept-media-wrap${expanded ? ' expanded' : ''}">${files.map((f, i) => fileHtml(f, i >= FOLD_AT)).join('')}${moreBtn(fkey, rest, files.length, expanded)}</div>`;
      } else {
        fileCards = files.map((f) => fileHtml(f, false)).join('');
      }
      return `<div class="accept-media">${cards}${docCards}${plain.map((x) => window.AwenChatFile?.html(x) ?? '').join('')}${fileCards}</div>`;
    },
  };
})();
