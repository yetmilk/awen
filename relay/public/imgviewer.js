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
      if (e.button || e.ctrlKey || e.metaKey || e.shiftKey || e.altKey) return; // 电脑上 Ctrl/⌘ 点照旧新标签页打开
      const img = e.target.closest?.(IMG_SEL);
      if (!img) return;
      if (!itemOf(img)) return; // 成品链接还没要到
      e.preventDefault();
      e.stopPropagation();
      // 同一条消息里的几张图：查看器里左右滑 / 箭头 / 方向键切换
      const group = img.closest('.msg');
      const imgs = group ? [...group.querySelectorAll(IMG_SEL)].filter(itemOf) : [img];
      const items = imgs.map(itemOf);
      open(items, Math.max(0, imgs.indexOf(img)));
    },
    true,
  );

  /** 一张图：src 是正在显示的（可能是压缩版），full 是原图（和 src 一样时为空） */
  function itemOf(img) {
    const src = img.currentSrc || img.src;
    if (!src) return null;
    const a = img.parentElement;
    const full = (a?.getAttribute('href') && a.href) || src; // 都用完整地址比较
    return { src, full: full !== src ? full : '' };
  }

  const ARROW = (d) =>
    `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${d}"/></svg>`;

  function open(items, index = 0) {
    // 在电脑右侧分栏里（panel.js 的 ?embed=1）：交给外面那页打开，看图占满整个窗口
    try {
      const P = window.parent;
      if (P !== window && document.documentElement.classList.contains('embed') && P.awenImageViewer) return P.awenImageViewer.open(items, index);
    } catch {}
    if (!Array.isArray(items)) items = [items]; // 旧调用：open({src, full})
    items = items.filter((x) => x?.src);
    if (!items.length) return;
    index = Math.min(Math.max(0, index), items.length - 1);
    const multi = items.length > 1;
    if (v) destroy();
    const el = document.createElement('div');
    el.className = 'iv';
    el.setAttribute('role', 'dialog');
    el.setAttribute('aria-modal', 'true');
    el.setAttribute('aria-label', '查看图片');
    el.innerHTML = `<div class="iv-bg"></div>
      <div class="iv-stage"><img class="iv-img" alt="" draggable="false"></div>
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
    v = { el, img, stage: el.querySelector('.iv-stage'), bg: el.querySelector('.iv-bg'), s: 1, tx: 0, ty: 0, dx: 0, dy: 0, pts: new Map(), g: null, lastTap: 0, focus: document.activeElement, items, i: index };

    el.querySelector('.iv-close').addEventListener('click', (e) => (e.stopPropagation(), close()));
    el.querySelector('.iv-save').addEventListener('click', (e) => {
      e.stopPropagation();
      const it = v.items[v.i];
      save(it.full || it.src, e.currentTarget);
    });
    el.querySelector('.iv-prev')?.addEventListener('click', (e) => (e.stopPropagation(), go(-1)));
    el.querySelector('.iv-next')?.addEventListener('click', (e) => (e.stopPropagation(), go(1)));
    el.querySelector('.iv-full').addEventListener('click', (e) => {
      e.stopPropagation();
      const b = e.currentTarget;
      const it = v.items[v.i];
      const full = it.full;
      if (!full) return;
      b.disabled = true;
      b.textContent = '加载中…';
      const pre = new Image();
      pre.onload = () => {
        if (!v || v.img !== img || v.items[v.i] !== it) return;
        it.src = full; // 这张以后都显示原图
        it.full = '';
        img.src = full;
        b.hidden = true;
      };
      pre.onerror = () => {
        if (v?.items[v.i] !== it) return;
        b.disabled = false;
        b.textContent = '原图加载失败';
      };
      pre.src = full;
    });
    show(index);
    const st = v.stage;
    st.addEventListener('pointerdown', onDown);
    st.addEventListener('pointermove', onMove);
    st.addEventListener('pointerup', onUp);
    st.addEventListener('pointercancel', onUp);
    st.addEventListener('wheel', onWheel, { passive: false });
    el.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') (e.preventDefault(), close());
      else if (e.key === 'ArrowLeft') (e.preventDefault(), go(-1));
      else if (e.key === 'ArrowRight') (e.preventDefault(), go(1));
    });
    el.tabIndex = -1;
    el.focus({ preventScroll: true });
    requestAnimationFrame(() => el.classList.add('in'));

    // 返回键 / 后退手势：先回到这条记录之前（URL 不变，app.js 的 onLocation 不会切页面）
    try {
      history.pushState({ ...(history.state || {}), n: (history.state?.n ?? 0) + 1, iv: 1 }, '');
      v.pushed = true;
    } catch {}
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

  /** 显示第 i 张：缩放复位，原图按钮、计数、箭头跟着这张走 */
  function show(i, from = 0) {
    const { el, img, items } = v;
    v.i = i;
    const it = items[i];
    v.s = 1;
    v.tx = v.ty = v.dx = v.dy = 0;
    img.src = it.src;
    // 从右边 / 左边滑进来
    if (from) {
      v.tx = from * Math.min(160, v.stage.clientWidth / 3);
      apply(false);
      img.style.opacity = '0';
      requestAnimationFrame(() => {
        if (!v || v.i !== i) return;
        v.tx = 0;
        img.style.opacity = '';
        apply(true);
      });
    } else apply(false);
    const fb = el.querySelector('.iv-full');
    fb.hidden = !it.full;
    fb.disabled = false;
    fb.textContent = '原图';
    const sb = el.querySelector('.iv-save');
    clearTimeout(sb._t);
    sb.disabled = false;
    sb.querySelector('span').textContent = '保存';
    const cnt = el.querySelector('.iv-count');
    if (cnt) cnt.textContent = `${i + 1} / ${items.length}`;
    const prev = el.querySelector('.iv-prev');
    const next = el.querySelector('.iv-next');
    if (prev) prev.disabled = i === 0;
    if (next) next.disabled = i === items.length - 1;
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
    const { el, focus } = v;
    v = null;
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
    if (!g.onImg && v.s <= 1.01) {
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

  window.awenImageViewer = { open, close, isOpen: () => !!v };
})();
