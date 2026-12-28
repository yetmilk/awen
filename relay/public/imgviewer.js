'use strict';

// ============ 图片查看器（事项聊天、工人会话、秘书聊天共用） ============
// 聊天里的图片（.media / 附件缩略图 / 工人交的成品）原来是 <a target=_blank> 直接开新页：手机上看不全、关不掉、返回键会离开会话。
// 现在点图片在当前页全屏打开：按屏幕大小完整显示（考虑安全区），双指缩放 / 拖动 / 双击放大，
// 右上角关闭、点背景关闭、下滑关闭；打开时 pushState 一条记录，返回键 / 后退手势 / 安卓 App 返回键只关查看器，
// 不刷新、不离开会话、不丢滚动位置。用按钮关闭时也 history.back() 把那条记录清掉。
// 安卓 App：native.js 的 errandHandleBack 先调 window.awenImageViewer.close()。

(() => {
  const MAX_SCALE = 6;
  const DOUBLE_TAP_SCALE = 2.5;
  const DISMISS_DY = 110; // 下滑超过这么多就关闭
  const SWIPE_DX = 70; // 左右滑超过这么多就切换上一张 / 下一张

  let v = null; // 当前打开的查看器状态
  const esc = (s) =>
    String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

  /** 聊天里的图片：缩略图 / 预览图包在 <a> 里，a.href 是原图 */
  const IMG_SEL = '.media a > img, a.media > img.att-img, .dl-item a.dl-open > img';

  document.addEventListener(
    'click',
    (e) => {
      if (e.defaultPrevented || e.button || e.ctrlKey || e.metaKey || e.shiftKey || e.altKey) return; // 电脑上 Ctrl/⌘ 点照旧新标签页打开
      const img = e.target.closest?.(IMG_SEL);
      if (!img) return;
      if (!itemOf(img)) return; // 成品链接还没要到
      e.preventDefault();
      e.stopPropagation();
      e.stopImmediatePropagation();
      // 同一条消息 / 验收卡里的几张图：查看器里左右滑 / 箭头 / 方向键切换
      const group = img.closest('.msg') || img.closest('.need-item, [data-dcard], .accept-media');
      const imgs = group ? [...group.querySelectorAll(IMG_SEL)].filter(itemOf) : [img];
      const items = imgs.map(itemOf);
      open(items, Math.max(0, imgs.indexOf(img)));
    },
    true,
  );

  /** 一张图：src 是正在显示的（可能是压缩版），full 是原图（和 src 一样时为空） */
  function itemOf(img) {
    let src = img.currentSrc || (img.getAttribute?.('src') ? img.src : '');
    if (!src) {
      const mid = img.closest?.('.dl-item')?.dataset?.mid;
      const u = mid && typeof S !== 'undefined' ? S.mediaUrls?.get?.(mid)?.file : '';
      if (u) {
        try {
          src = new URL(u, location.href).href;
        } catch {
          src = u;
        }
      }
    }
    if (!src) return null;
    const a = img.parentElement;
    const full = (a?.getAttribute('href') && a.href) || src; // 都用完整地址比较
    return { src, full: full !== src ? full : '' };
  }

  const ARROW = (d) =>
    `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${d}"/></svg>`;

  function open(items, index = 0, deck = null) {
    // 在电脑右侧分栏里（panel.js 的 ?embed=1）：交给外面那页打开，看图占满整个窗口
    try {
      const P = window.parent;
      if (P !== window && document.documentElement.classList.contains('embed') && P.awenImageViewer) return P.awenImageViewer.open(items, index, deck);
    } catch {}
    if (!Array.isArray(items)) items = [items]; // 旧调用：open({src, full})
    items = items.filter((x) => x?.src);
    if (!items.length) return;
    index = Math.min(Math.max(0, index), items.length - 1);
    const multi = !!deck || items.length > 1;
    if (v) destroy();
    const el = document.createElement('div');
    el.className = deck ? 'iv iv-deck' : 'iv';
    el.setAttribute('role', 'dialog');
    el.setAttribute('aria-modal', 'true');
    el.setAttribute('aria-label', deck ? '演示稿预览' : '查看图片');
    el.innerHTML = `<div class="iv-bg"></div>
      <div class="iv-stage"><img class="iv-img" alt="" draggable="false"><div class="iv-spin" aria-hidden="true"></div></div>
      ${multi ? `<button type="button" class="iv-btn iv-nav iv-prev" aria-label="上一张">${ARROW('M15 5l-7 7 7 7')}</button>
      <button type="button" class="iv-btn iv-nav iv-next" aria-label="下一张">${ARROW('M9 5l7 7-7 7')}</button>
      <div class="iv-count" aria-live="polite"></div>` : ''}
      <div class="iv-bar">
        <button type="button" class="iv-btn iv-full" aria-label="看原图" hidden>原图</button>
        <button type="button" class="iv-btn iv-save" aria-label="保存原图"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 4v11M7 10l5 5 5-5M5 20h14"/></svg><span>保存</span></button>
        <button type="button" class="iv-btn iv-close" aria-label="关闭"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18"/></svg></button>
      </div>`;
    document.body.appendChild(el);
    const img = el.querySelector('.iv-img');
    v = {
      el,
      img,
      stage: el.querySelector('.iv-stage'),
      bg: el.querySelector('.iv-bg'),
      s: 1,
      tx: 0,
      ty: 0,
      dx: 0,
      dy: 0,
      pts: new Map(),
      g: null,
      lastTap: 0,
      focus: document.activeElement,
      items, deck,
      i: index,
      loadSeq: 0,
      spinTimer: 0,
      cache: new Map(),
    };

    el.querySelector('.iv-close').addEventListener('click', (e) => (e.stopPropagation(), close()));
    el.querySelector('.iv-save').addEventListener('click', (e) => {
      e.stopPropagation();
      const it = v.items[v.i];
      if (v.deck) {
        const { mid, name, url } = v.deck;
        if (mid) window.awenMediaShare.download(mid, name, true).catch(() => tip('下载未完成', true));
        else {
          const link = document.createElement('a');
          link.href = url;
          link.download = name;
          link.click();
        }
        return;
      }
      save(it.full || it.src, e.currentTarget);
    });
    el.querySelector('.iv-prev')?.addEventListener('click', (e) => (e.stopPropagation(), go(-1)));
    el.querySelector('.iv-next')?.addEventListener('click', (e) => (e.stopPropagation(), go(1)));
    el.querySelector('.iv-full').addEventListener('click', (e) => {
      e.stopPropagation();
      const b = e.currentTarget;
      const curV = v;
      const it = curV.items[curV.i];
      const full = it.full;
      if (!full) return;
      if (document.activeElement === b) el.focus({ preventScroll: true });
      b.disabled = true;
      b.textContent = '加载中…';
      const pre = new Image();
      pre.onload = () => {
        if (!v || v !== curV || v.items[v.i] !== it) return;
        it.src = full; // 这张以后都显示原图
        it.full = '';
        v.cache.set(full, { img: pre, ready: true, syncReady: true, promise: Promise.resolve(true) });
        img.src = full;
        b.hidden = true;
      };
      pre.onerror = () => {
        if (v !== curV || v?.items[v.i] !== it) return;
        b.disabled = false;
        b.textContent = '原图加载失败';
      };
      pre.src = full;
    });
    if (deck) loadSlides(v);
    else show(index);
    const st = v.stage;
    st.addEventListener('pointerdown', onDown);
    st.addEventListener('pointermove', onMove);
    st.addEventListener('pointerup', onUp);
    st.addEventListener('pointercancel', onUp);
    st.addEventListener('wheel', onWheel, { passive: false });
    window.addEventListener('keydown', onKey, true);
    el.tabIndex = -1;
    el.focus({ preventScroll: true });
    requestAnimationFrame(() => el.classList.add('in'));

    // 返回键 / 后退手势：先回到这条记录之前（URL 不变，app.js 的 onLocation 不会切页面）
    try {
      history.pushState({ ...(history.state || {}), n: (history.state?.n ?? 0) + 1, iv: 1 }, '');
      v.pushed = true;
    } catch {}
  }

  async function fetchSlide(cur, url) {
    for (let retry = 0; ; retry++) {
      const response = await fetch(url, { signal: cur.abort.signal });
      if (response.status !== 503 || response.headers.get('X-Preview-Retry') === 'no' || retry >= 3) return response;
      response.body?.cancel();
      await new Promise(resolve => setTimeout(resolve, 300 * 2 ** retry));
    }
  }

  // Concurrent page turns and neighbor preloads share one ticket renewal.
  async function slideTicket(cur) {
    const { deck } = cur;
    const url = new URL(deck.url || await window.awenMediaShare.mediaUrl(deck.mid), location.href);
    url.searchParams.set('slides', '1');
    const response = await fetchSlide(cur, url);
    if (!response.headers.get('content-type')?.includes('application/json')) {
      response.body?.cancel();
      throw Error();
    }
    const { pages, token, error } = await response.json();
    if (!response.ok || !Number.isInteger(pages) || pages < 1 || !token) {
      throw Object.assign(Error(), { previewMessage: error });
    }
    if (cur.token && pages !== cur.items.length) throw Error();
    cur.token = token;
    return pages;
  }

  async function slideImage(cur, page) {
    const request = () => fetchSlide(cur, '/api/slide?ticket=' + encodeURIComponent(cur.token) + '&page=' + page);
    const token = cur.token;
    let response = await request();
    if (response.status === 403) {
      response.body?.cancel();
      if (token === cur.token) {
        cur.renew ??= slideTicket(cur).finally(() => { cur.renew = null; });
        await cur.renew;
      }
      response = await request();
    }
    if (!response.ok) throw Error();
    return response.blob();
  }

  async function loadSlides(cur) {
    const { el, deck } = cur;
    const title = document.createElement('div');
    title.className = 'iv-title';
    if (window.errandDesktop?.platform === 'darwin') title.classList.add('iv-mac');
    title.textContent = deck.name.split(/[\\/]/).pop();
    el.append(title);
    const message = document.createElement('div');
    message.className = 'iv-message';
    message.textContent = '正在准备演示稿…';
    el.append(message);
    const download = el.querySelector('.iv-save');
    download.setAttribute('aria-label', '下载原文件');
    download.querySelector('span').textContent = '下载原件';
    el.querySelectorAll('.iv-nav').forEach(b => b.disabled = true);
    const count = el.querySelector('.iv-count');
    count.hidden = true;
    try {
      cur.abort = new AbortController();
      const pages = await slideTicket(cur);
      if (v !== cur) return;
      message.hidden = true;
      cur.items = Array.from({ length: pages }, (_, i) => ({ src: i + 1 }));
      count.hidden = false;
      count.innerHTML = '<input aria-label="跳到第几页" type="number" inputmode="numeric" min="1" max="' + pages + '"> / ' + pages;
      cur.jump = count.querySelector('input');
      cur.jump.onkeydown = e => { if (e.key === 'Enter') cur.jump.blur(); };
      cur.jump.onchange = () => {
        const page = cur.jump.valueAsNumber;
        if (v === cur && Number.isInteger(page) && page > 0 && page <= pages) show(page - 1);
        else cur.jump.value = cur.i + 1;
      };
      show(0);
    } catch (err) {
      message.textContent = err.previewMessage || '无法加载演示稿，请稍后重试或下载原文件';
    }
  }

  // ---------------- 保存原图 ----------------
  // 安卓 App（features 含 saveFile）：交给原生存进相册（Pictures/Errand）；blob: 地址原生拿不到，先在网页里读成 data: 再交。
  // 浏览器：<a download> 下载（同源地址直接下；别的源先 fetch 成 blob 再下，避免 download 属性被忽略变成跳转）。
  // 图片地址自带 token / 签名，不需要另外带登录信息。

  const app = () => {
    const a = window.ErrandAndroid?.isApp ? window.ErrandAndroid : window.ErrandIOS; // iPhone App（ios-app）也有 saveFile：图片视频存进相册
    return a && typeof a.saveFile === 'function' && Array.isArray(a.features) && a.features.includes('saveFile') ? a : null;
  };

  /** 在安卓 App 里（新旧版都算：旧版没有 saveFile，但 UA 里有 ErrandAndroid/） */
  const inAndroidApp = () => !!window.ErrandAndroid?.isApp || /ErrandAndroid\//.test(navigator.userAgent);

  /** 文件名：/api/file 的 path 参数取最后一段；其它地址取路径最后一段 */
  function fileName(url) {
    try {
      const u = new URL(url, location.href);
      const p = u.searchParams.get('path') || decodeURIComponent(u.pathname);
      const n = p.split(/[\\/]/).pop();
      if (n && /\.\w{2,5}$/.test(n) && u.protocol !== 'blob:') return n;
    } catch {}
    return `errand-${new Date().toISOString().replace(/\D/g, '').slice(0, 14)}.jpg`;
  }

  const toDataUrl = (blob) =>
    new Promise((res, rej) => {
      const r = new FileReader();
      r.onload = () => res(r.result);
      r.onerror = () => rej(r.error);
      r.readAsDataURL(blob);
    });

  /** 查看器里的提示条（保存成功写保存位置，失败写原因）：盖在图片上，几秒后自动消失 */
  function tip(text, err = false) {
    if (!v) return;
    let t = v.el.querySelector('.iv-tip');
    if (!t) {
      t = document.createElement('div');
      t.className = 'iv-tip';
      t.setAttribute('role', 'status');
      t.setAttribute('aria-live', 'polite');
      v.el.appendChild(t);
    }
    t.textContent = text;
    t.classList.toggle('err', err);
    t.hidden = false;
    clearTimeout(t._t);
    t._t = setTimeout(() => (t.hidden = true), err ? 6000 : 3500);
  }

  async function save(url, btn) {
    if (btn.disabled) return;
    const label = btn.querySelector('span');
    const set = (t) => label && (label.textContent = t);
    btn.disabled = true;
    set('保存中…');
    const abs = new URL(url, location.href).href;
    const name = fileName(abs);
    try {
      const a = app();
      if (a) {
        const r = abs.startsWith('blob:')
          ? await a.saveFile({ data: await toDataUrl(await (await fetch(abs)).blob()), name })
          : await a.saveFile({ url: abs, name });
        set('已保存');
        // 只写文件夹：重名时系统发布那一刻才改名（a (1).png），原生拿到的名字可能不准
        const f = r?.folder || 'Pictures/Errand';
        tip(/^Pictures\b/.test(f) ? `已保存到相册「Awen」（${f}）` : f === '相册' ? '已保存到相册' : f === '分享面板' ? '选“存储到文件”保存' : `已保存到 ${f}`);
      } else if (inAndroidApp()) {
        // 旧版 App（2026-12-07 之前装的）没有原生保存，WebView 也不处理 <a download>：点了什么都不会发生，别假装“已下载”
        throw new Error('这个版本的 App 还不能保存图片，请先更新 App（设置 → 更新与反馈 → 手机 App 更新）');
      } else {
        let href = abs;
        let revoke = null;
        const same = abs.startsWith('blob:') || abs.startsWith('data:') || new URL(abs).origin === location.origin;
        if (!same) {
          const r = await fetch(abs);
          if (!r.ok) throw new Error(`HTTP ${r.status}`);
          href = revoke = URL.createObjectURL(await r.blob());
        }
        const link = document.createElement('a');
        link.href = href;
        link.download = name;
        link.rel = 'noopener';
        link.style.display = 'none';
        document.body.appendChild(link);
        link.click();
        link.remove();
        if (revoke) setTimeout(() => URL.revokeObjectURL(revoke), 60_000);
        set('已下载');
        tip('已下载，在浏览器的“下载”里能找到');
      }
    } catch (err) {
      set('保存失败');
      const why = String(err?.message || err);
      btn.title = why;
      tip(`保存失败：${why}`, true);
    }
    btn._t = setTimeout(() => {
      btn.disabled = false;
      set('保存');
    }, 2000);
  }

  function onKey(e) {
    if (!v) return;
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      if (!e.repeat) close();
    } else if (e.key === 'ArrowLeft' && !e.ctrlKey && !e.metaKey && !e.altKey) {
      e.preventDefault();
      e.stopPropagation();
      if (!e.repeat) go(-1);
    } else if (e.key === 'ArrowRight' && !e.ctrlKey && !e.metaKey && !e.altKey) {
      e.preventDefault();
      e.stopPropagation();
      if (!e.repeat) go(1);
    }
  }

  /** 离屏预载并解码：切图先等新图就绪再入场，避免旧图未换就滑入成残影；保留最近 12 张缓存让翻图跟手 */
  function ensureLoaded(url) {
    if (!v || !url) return { ready: false, syncReady: false, promise: Promise.resolve(false) };
    const hit = v.cache.get(url);
    if (hit) {
      v.cache.delete(url);
      v.cache.set(url, hit);
      return hit;
    }
    const curV = v;
    const pre = new Image();
    const entry = { img: pre, ready: false, syncReady: false, promise: null };
    entry.promise = new Promise((resolve) => {
      let settled = false;
      const finish = (ok) => {
        if (settled) return;
        settled = true;
        pre.onload = pre.onerror = null;
        if (!ok) {
          if (entry.blobUrl) URL.revokeObjectURL(entry.blobUrl);
          if (curV.cache.get(url) === entry) curV.cache.delete(url);
          return resolve(false);
        }
        const mark = () => {
          entry.ready = true;
          resolve(true);
        };
        if (typeof pre.decode === 'function') pre.decode().then(mark, mark);
        else mark();
      };
      pre.onload = () => finish(true);
      pre.onerror = () => finish(false);
      if (curV.deck) {
        slideImage(curV, url).then(blob => {
          if (curV.cache.get(url) !== entry) return finish(false);
          entry.blobUrl = URL.createObjectURL(blob);
          pre.src = entry.blobUrl;
        }).catch(() => finish(false));
        return;
      }
      pre.src = url;
      if (pre.complete && pre.naturalWidth > 0) {
        entry.syncReady = true;
        finish(true);
      }
    });
    curV.cache.set(url, entry);
    if (curV.cache.size > 12) {
      const oldest = curV.cache.keys().next().value;
      const old = curV.cache.get(oldest);
      if (old.blobUrl) URL.revokeObjectURL(old.blobUrl);
      curV.cache.delete(oldest);
    }
    return entry;
  }

  /** 预载紧邻的下一张和上一张（下一张优先） */
  function preloadNeighbors(i) {
    if (!v || v.items.length < 2) return;
    for (const j of [i + 1, i - 1]) {
      if (j >= 0 && j < v.items.length) ensureLoaded(v.items[j].src);
    }
  }

  /** 新图已就绪：显示并按切图方向滑入 */
  function reveal(curV, seq, from) {
    if (!v || v !== curV || v.loadSeq !== seq) return;
    const { el, img } = v;
    clearTimeout(v.spinTimer);
    el.classList.remove('iv-loading');
    img.classList.remove('iv-pending');
    const errTip = el.querySelector('.iv-tip.err');
    if (errTip) errTip.hidden = true;
    v.s = 1;
    v.tx = v.ty = v.dx = v.dy = 0;
    if (from) {
      v.tx = from * Math.min(160, v.stage.clientWidth / 3);
      img.style.opacity = '0';
      apply(false);
      void img.offsetWidth;
      requestAnimationFrame(() => {
        if (!v || v !== curV || v.loadSeq !== seq) return;
        v.tx = 0;
        img.style.opacity = '';
        apply(true);
      });
    } else {
      img.style.opacity = '';
      apply(false);
    }
  }

  /** 显示第 i 张：缩放复位，原图按钮、计数、箭头立即同步；新图未解码完成前先藏旧图并带令牌防乱序覆盖 */
  function show(i, from = 0) {
    const curV = v;
    const { el, img, items } = curV;
    curV.i = i;
    const seq = ++curV.loadSeq;
    const it = items[i];
    curV.s = 1;
    curV.tx = curV.ty = curV.dx = curV.dy = 0;
    clearTimeout(curV.spinTimer);
    el.classList.remove('iv-loading');

    const fb = el.querySelector('.iv-full');
    fb.hidden = !it.full;
    fb.disabled = false;
    fb.textContent = '原图';
    const sb = el.querySelector('.iv-save');
    clearTimeout(sb._t);
    sb.disabled = false;
    if (!curV.deck) sb.querySelector('span').textContent = '保存';
    const cnt = el.querySelector('.iv-count');
    if (curV.jump) {
      curV.jump.value = i + 1;
      el.querySelector('.iv-message').hidden = true;
    } else if (cnt) cnt.textContent = `${i + 1} / ${items.length}`;
    const prev = el.querySelector('.iv-prev');
    const next = el.querySelector('.iv-next');
    const prevDis = i === 0;
    const nextDis = i === items.length - 1;
    if ((prevDis && document.activeElement === prev) || (nextDis && document.activeElement === next)) {
      el.focus({ preventScroll: true });
    }
    if (prev) prev.disabled = prevDis;
    if (next) next.disabled = nextDis;

    const entry = ensureLoaded(it.src);
    if (entry.ready || (!from && entry.syncReady)) {
      img.src = entry.blobUrl || it.src;
      reveal(curV, seq, from);
      preloadNeighbors(i);
      return;
    }

    // 未解码 / 下载中：先隐藏旧图，绝不对旧图做滑入残影动画；超 120ms 再显轻量转圈
    img.style.transition = 'none';
    img.style.opacity = '0';
    img.classList.add('iv-pending');
    curV.spinTimer = setTimeout(() => {
      if (v === curV && curV.loadSeq === seq) el.classList.add('iv-loading');
    }, 120);
    entry.promise.then((ok) => {
      if (!v || v !== curV || curV.loadSeq !== seq) return;
      clearTimeout(curV.spinTimer);
      el.classList.remove('iv-loading');
      if (!ok) {
        img.removeAttribute('src');
        img.classList.add('iv-pending');
        if (curV.deck) {
          const message = el.querySelector('.iv-message');
          message.textContent = '本页加载失败，请重新打开或下载原文件';
          message.hidden = false;
        } else tip('图片加载失败', true);
        preloadNeighbors(i);
        return;
      }
      img.src = entry.blobUrl || it.src;
      reveal(curV, seq, from);
      preloadNeighbors(i);
    });
  }

  /** 上一张 (-1) / 下一张 (1)；到头了就弹回去 */
  function go(d) {
    if (!v) return false;
    const j = v.i + d;
    if (j < 0 || j >= v.items.length) {
      v.dx = 0;
      apply(true);
      return false;
    }
    show(j, d);
    return true;
  }

  /** 关闭：有我们 push 的记录就后退一步（popstate 里真正关掉），否则直接关 */
  function close() {
    if (!v) return false;
    if (v.pushed && history.state?.iv) {
      const cur = v;
      history.back();
      // 万一 popstate 没来（极少见），兜底直接关
      setTimeout(() => v === cur && destroy(), 500);
    } else destroy();
    return true;
  }

  function destroy() {
    if (!v) return;
    const { el, focus, spinTimer, tapTimer } = v;
    v.loadSeq++;
    clearTimeout(spinTimer);
    clearTimeout(tapTimer);
    v.abort?.abort();
    for (const entry of v.cache.values()) if (entry.blobUrl) URL.revokeObjectURL(entry.blobUrl);
    v.cache.clear();
    v = null;
    window.removeEventListener('keydown', onKey, true);
    el.classList.remove('in');
    el.classList.add('out');
    setTimeout(() => el.remove(), 180);
    try {
      focus?.focus?.({ preventScroll: true });
    } catch {}
    // 从通知直接打开的会话页（历史第一页）：返回键关查看器后要重新接住下一次返回（见 app.js 的 syncBackGuard）
    if (typeof syncBackGuard === 'function') syncBackGuard();
  }

  window.addEventListener('popstate', () => {
    if (v && !history.state?.iv) destroy();
  });
  // 查看器开着时页面被别处切走了（比如点了通知）：直接关掉，不再后退
  window.addEventListener('hashchange', () => v && destroy());

  // ---------------- 手势 ----------------

  function apply(anim) {
    const { img, bg, s, tx, ty, dx, dy } = v;
    img.style.transition = anim ? 'transform .22s cubic-bezier(.2,.8,.2,1), opacity .22s' : 'none';
    img.style.transform = `translate3d(${tx + dx}px, ${ty + dy}px, 0) scale(${s})`;
    bg.style.opacity = dy ? String(Math.max(0.25, 1 - Math.abs(dy) / 400)) : '';
  }

  /** 放大后能拖动的范围：图片不留出多余空白 */
  function clamp() {
    const { img, stage, s } = v;
    const W = stage.clientWidth;
    const H = stage.clientHeight;
    const mx = Math.max(0, (img.offsetWidth * s - W) / 2);
    const my = Math.max(0, (img.offsetHeight * s - H) / 2);
    v.tx = Math.max(-mx, Math.min(mx, v.tx));
    v.ty = Math.max(-my, Math.min(my, v.ty));
  }

  /** 以屏幕上的点 (cx, cy) 为中心缩放到 ns */
  function zoomAt(ns, cx, cy) {
    ns = Math.max(1, Math.min(MAX_SCALE, ns));
    const r = v.stage.getBoundingClientRect();
    const px = cx - (r.left + r.width / 2);
    const py = cy - (r.top + r.height / 2);
    const k = ns / v.s;
    v.tx = px - (px - v.tx) * k;
    v.ty = py - (py - v.ty) * k;
    v.s = ns;
    if (ns === 1) v.tx = v.ty = 0;
  }

  const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
  const mid = (a, b) => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });

  function onDown(e) {
    if (e.target.closest('.iv-btn')) return;
    v.stage.setPointerCapture?.(e.pointerId);
    v.pts.set(e.pointerId, { x: e.clientX, y: e.clientY });
    const pts = [...v.pts.values()];
    if (pts.length === 2) {
      v.g = { type: 'pinch', d0: dist(pts[0], pts[1]) || 1, s0: v.s, m: mid(pts[0], pts[1]), moved: true };
      v.dx = v.dy = 0;
    } else if (pts.length === 1) {
      v.g = { type: 'one', x0: e.clientX, y0: e.clientY, tx0: v.tx, ty0: v.ty, moved: false, onImg: e.target === v.img, t0: Date.now() };
    }
  }

  function onMove(e) {
    if (!v || !v.pts.has(e.pointerId)) return;
    v.pts.set(e.pointerId, { x: e.clientX, y: e.clientY });
    const g = v.g;
    if (!g) return;
    if (g.type === 'pinch') {
      const pts = [...v.pts.values()];
      if (pts.length < 2) return;
      const m = mid(pts[0], pts[1]);
      // 跟着两指中点平移，再以中点缩放
      v.tx += m.x - g.m.x;
      v.ty += m.y - g.m.y;
      g.m = m;
      const target = g.s0 * (dist(pts[0], pts[1]) / g.d0);
      zoomAt(target, m.x, m.y);
      apply(false);
      return;
    }
    const dx = e.clientX - g.x0;
    const dy = e.clientY - g.y0;
    if (!g.moved && Math.hypot(dx, dy) < 8) return;
    g.moved = true;
    if (v.s > 1.01) {
      v.tx = g.tx0 + dx;
      v.ty = g.ty0 + dy;
      clamp();
    } else {
      // 没放大：上下拖动 = 下滑关闭（上滑也行）；左右拖动 = 切换上一张 / 下一张（到头了有阻尼）
      if (!g.dir) g.dir = Math.abs(dy) >= Math.abs(dx) ? 'y' : 'x';
      if (g.dir === 'y') v.dy = dy;
      else if (v.items.length > 1) {
        const edge = (dx > 0 && v.i === 0) || (dx < 0 && v.i === v.items.length - 1);
        v.dx = edge ? dx / 3 : dx;
      }
    }
    apply(false);
  }

  function onUp(e) {
    if (!v || !v.pts.has(e.pointerId)) return;
    v.pts.delete(e.pointerId);
    const g = v.g;
    if (g?.type === 'pinch') {
      if (v.pts.size === 1) {
        // 松开一指：剩下那指接着拖
        const [[, p]] = [...v.pts.entries()];
        v.g = { type: 'one', x0: p.x, y0: p.y, tx0: v.tx, ty0: v.ty, moved: true };
      } else v.g = null;
      clamp();
      apply(true);
      return;
    }
    if (v.pts.size) return;
    v.g = null;
    if (!g) return;
    if (g.moved) {
      if (Math.abs(v.dy) > DISMISS_DY) return close();
      // 左右滑够远或者甩得快：切换
      if (g.dir === 'x' && v.dx) {
        const dt = Math.max(1, Date.now() - (g.t0 || 0));
        const fast = Math.abs(v.dx) > 30 && Math.abs(v.dx) / dt > 0.5;
        if ((Math.abs(v.dx) > SWIPE_DX || fast) && go(v.dx < 0 ? 1 : -1)) return;
      }
      v.dx = v.dy = 0;
      clamp();
      apply(true);
      return;
    }
    // 点一下：图片上双击放大 / 还原；点背景（没放大时）关闭
    const now = Date.now();
    if (now - v.lastTap < 300 && Math.hypot(e.clientX - v.lastX, e.clientY - v.lastY) < 30) {
      v.lastTap = 0;
      clearTimeout(v.tapTimer);
      if (v.s > 1.01) zoomAt(1, e.clientX, e.clientY);
      else zoomAt(DOUBLE_TAP_SCALE, e.clientX, e.clientY);
      clamp();
      apply(true);
      return;
    }
    v.lastTap = now;
    v.lastX = e.clientX;
    v.lastY = e.clientY;
    if (!v.deck && !g.onImg && v.s <= 1.01) {
      // 等一下，确认不是双击
      const cur = v;
      clearTimeout(v.tapTimer);
      v.tapTimer = setTimeout(() => v === cur && close(), 260);
    }
  }

  function onWheel(e) {
    e.preventDefault();
    zoomAt(v.s * Math.exp(-e.deltaY / 300), e.clientX, e.clientY);
    clamp();
    apply(false);
  }

  window.awenImageViewer = { open, close, slides: deck => open([{ src: 'pending' }], 0, deck), isOpen: () => !!v, selector: IMG_SEL };
})();
