// 交互稿（设计讨论用的可点原型）组件：预览卡片 + 全屏预览器。
// 独立文件，不依赖 app.js：事项聊天、工人会话、秘书聊天都用 AwenArtifact.card(...) 渲染卡片（app.js 里的 artifactSlot），
// 示例页 /artifact-demo.html 也用它（示例页另外打开点选标注：opts.annotate）。
//
// 安全：稿子在 <iframe sandbox="allow-scripts">（不加 allow-same-origin）里跑，服务器再给稿子页面
// 一个带 sandbox 的 CSP、禁外网。和稿子之间只走 postMessage，只收 { __errand: 1 } 的消息，
// 并且核对 e.source 是当前这个 iframe；稿子只能报回“点了哪个元素”（选择器、标签、文字）。
(function () {
  'use strict';

  const WIDTHS = { phone: 390, desktop: 1280 };
  const DESK_H = 800; // 电脑端稿缩小显示时的屏幕高度（按 1280 宽算）
  /** 这一版是按哪种屏幕画的：稿子里声明了电脑端（<meta name="errand-viewport" content="desktop">，relay 收稿时认出来）就是 desktop，否则手机竖屏 */
  const viewportOf = (ver) => (ver && ver.viewport === 'desktop' ? 'desktop' : 'phone');
  const REFRESH_WAIT_MS = 1200; // 点开卡片时重新取稿最多等这么久

  function h(tag, props, ...kids) {
    const el = document.createElement(tag);
    for (const [k, v] of Object.entries(props || {})) {
      if (v == null || v === false) continue;
      if (k === 'class') el.className = v;
      else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
      else if (k === 'text') el.textContent = v;
      else el.setAttribute(k, v === true ? '' : v);
    }
    for (const k of kids.flat()) if (k != null && k !== false) el.append(k);
    return el;
  }

  function sandboxFrame(src, title) {
    // 只给 allow-scripts：稿子拿不到 Awen 的来源，读不到登录令牌，也不能弹窗、跳顶层页面、提交表单
    return h('iframe', { class: 'ad-frame', src, title, sandbox: 'allow-scripts', referrerpolicy: 'no-referrer', loading: 'lazy' });
  }

  /** 给人看的说明，例如「午饭」这段文字、「记一笔」按钮；选择器、标签名只在内部记着（以后发给 AI） */
  const elemLabel = (a) => {
    const kind = a.kind || '这一块';
    if (!a.text) return kind;
    return `「${a.text.length > 18 ? a.text.slice(0, 18) + '…' : a.text}」${kind}`;
  };

  const PREVIEW_MAX_H = 150;
  /**
   * 被点中位置的效果预览：稿子发来的是克隆出来、样式写进 style 的 HTML。
   * 放进 sandbox=""（不许任何脚本）的 srcdoc iframe 里画，再缩到面板宽度。
   */
  function elementPreview(p, maxH = PREVIEW_MAX_H) {
    if (!p) return null;
    const box = h('div', { class: 'ad-preview' });
    box.style.background = p.bg;
    const pad = 12;
    const fw = p.w + pad * 2, fh = p.h + pad * 2;
    const f = h('iframe', { class: 'ad-preview-frame', sandbox: '', 'aria-hidden': 'true', tabindex: '-1', scrolling: 'no' });
    f.srcdoc = `<!doctype html><meta charset="utf-8"><style>html,body{margin:0;overflow:hidden;background:${p.bg}}body{padding:${pad}px;width:${p.w}px}</style>${p.html}`;
    f.style.width = fw + 'px';
    f.style.height = fh + 'px';
    box.append(f);
    const fit = () => {
      const bw = box.clientWidth;
      if (!bw) return;
      const s = Math.min(1, bw / fw, maxH / fh);
      f.style.transform = `scale(${s})`;
      f.style.left = (bw - fw * s) / 2 + 'px';
      box.style.height = fh * s + 'px';
    };
    new ResizeObserver(fit).observe(box);
    return box;
  }

  /** 稿子发来的预览只留需要的字段，背景色只认 rgb()/rgba() */
  function cleanPreview(p) {
    if (!p || typeof p.html !== 'string' || p.html.length > 150000) return null;
    const w = Math.round(Number(p.w)), hh = Math.round(Number(p.h));
    if (!(w > 0 && hh > 0 && w < 5000 && hh < 5000)) return null;
    const bg = /^rgba?\([\d.,\s%]+\)$/.test(String(p.bg)) ? String(p.bg) : '#fff';
    return { html: p.html, w, h: hh, bg };
  }

  /**
   * 聊天里的预览卡片。art = { title, kind, versions: [{ id, label, src, note }] }，最后一个是最新版。
   * opts.ver：卡片显示第几版（下标，默认最新）；opts.refresh：点开前重新取一次稿（拿到后来交的版本、新的看稿链接）；
   * opts.annotate：预览器里能点选标注（只有示例页开）。
   * 卡片上的缩略图是同一个沙箱页面缩小显示（手机稿按 390 宽、电脑端稿按 1280 宽），不能点。
   */
  function card(art, opts = {}) {
    const idx = Math.min(Math.max(0, opts.ver ?? art.versions.length - 1), art.versions.length - 1);
    const shown = art.versions[idx];
    const thumbFrame = sandboxFrame(shown.src, `${art.title} 缩略图`);
    if (opts.sessionThumb) thumbFrame.name = 'awen-session-thumbnail';
    thumbFrame.tabIndex = -1;
    thumbFrame.setAttribute('scrolling', 'no'); // 缩略图不要滚动条
    thumbFrame.setAttribute('aria-hidden', 'true');
    const thumb = h('div', { class: 'ad-thumb' }, thumbFrame, h('div', { class: 'ad-thumb-shade' }));
    let opening = false;
    const open = async () => {
      if (opening) return;
      opening = true;
      el.classList.add('loading');
      let a = art;
      try {
        // 最多等一小会儿：网络慢时别让人点了半天没反应，先用手上的打开（链接还有效）
        if (opts.refresh) a = (await Promise.race([opts.refresh(), new Promise((r) => setTimeout(r, REFRESH_WAIT_MS))])) || art;
      } catch {} // 取不到就用手上的（链接可能过期，iframe 里会显示）
      el.classList.remove('loading');
      opening = false;
      // 打开时停在卡片这一版（按版本号找；找不到就最新）
      const i = a.versions.findIndex((x) => x.label === shown.label);
      const { refresh, ...rest } = opts; // annotate / onSend / onFeedback / sendHint 原样给预览器
      openViewer(a, { ...rest, reload: refresh, ver: i < 0 ? a.versions.length - 1 : i });
    };
    const el = h('div', { class: 'ad-card', role: 'button', tabindex: '0', 'data-art-title': art.title, onclick: open, onkeydown: (e) => (e.key === 'Enter' || e.key === ' ') && (e.preventDefault(), open()) },
      thumb,
      h('div', { class: 'ad-card-foot' },
        h('div', { class: 'ad-card-text' },
          h('div', { class: 'ad-card-title', text: art.title }),
          h('div', { class: 'ad-card-meta', text: `${art.kind || '交互稿'}${viewportOf(shown) === 'desktop' ? ' · 电脑端' : ''} · ${shown.label}${art.versions.length > 1 ? ` · 共 ${art.versions.length} 版` : ''}` })),
        h('span', { class: 'ad-card-open', text: '打开' })));
    // 缩略图：按稿子的宽度（手机 390 / 电脑端 1280）渲染后缩到卡片宽度
    const tw = WIDTHS[viewportOf(shown)];
    if (tw !== WIDTHS.phone) el.classList.add('ad-desk');
    const fit = () => {
      const w = thumb.clientWidth;
      if (!w) return;
      const s = w / tw;
      thumbFrame.style.width = tw + 'px';
      thumbFrame.style.height = thumb.clientHeight / s + 'px';
      thumbFrame.style.transform = `scale(${s})`;
    };
    new ResizeObserver(fit).observe(thumb);
    return el;
  }

  // ---------------- 缩略图：首屏画好就暂停 ----------------
  // 聊天里每张卡片都是一个活的稿子页面：带动画的稿（canvas + requestAnimationFrame）会一直在后台跑，
  // 几张卡片加上预览器一起跑，手机上又卡又费电。稿子页面里有 guard.js：收到 pause 就停掉动画循环。
  const THUMB_PAUSE_MS = 2500;
  const pauseFrame = (f) => { try { f.contentWindow?.postMessage({ __errand: 1, t: 'pause' }, '*'); } catch {} };
  const thumbFrames = () => document.querySelectorAll('.ad-thumb iframe');
  addEventListener('message', (e) => {
    if (!e.data || e.data.__errand !== 1 || e.data.t !== 'ready') return;
    for (const f of thumbFrames()) if (f.contentWindow === e.source) setTimeout(() => pauseFrame(f), current ? 0 : THUMB_PAUSE_MS);
  });

  // ---------------- 全屏预览器 ----------------
  // 单看：一格；并排对比：两格（宽屏左右排，手机竖屏上下排），每格各自选版本、各自能标注、各自“按这版实现”。
  // 「⇄」一键切换：单看时在刚看过的两版之间来回切，并排时左右（上下）互换。

  let current = null; // 同一时间只开一个
  const STACK_BELOW = 720; // 预览区比这窄：并排改成上下排

  function openViewer(art, opts) {
    // 在电脑右侧分栏里（Awen 的 panel.js，?embed=1）：交给外面那页打开，预览器占满整个窗口（宽屏能左右并排）。
    // opts 里的回调（发意见、按这版实现）还是这一页的函数，同源，外面照样能调
    try {
      const P = window.parent;
      if (P !== window && document.documentElement.classList.contains('embed') && P.AwenArtifact && P.AwenArtifact !== window.AwenArtifact) return P.AwenArtifact.open(art, opts);
    } catch {}
    // 已经开着一个（例如手机版 / 电脑版互切）：直接换掉，沿用它那条历史记录——
    // 要是按平常关掉会 history.back()，那次后退晚一步到，会把刚开的这个也关了
    let reuseHist = false;
    if (current) {
      reuseHist = !!(history.state && history.state.adViewer);
      current.swapOut();
    }
    opts = opts || {};
    // 点选标注默认开着；opts.onSend(批) 是“发给生成者”（不给就只能看、不能发，示例页这样）
    // opts.onImplement(批) 是“按这版实现”（不给就没有这个按钮）
    const canAnnotate = opts.annotate !== false;
    const nv = art.versions.length;
    const clampV = (i) => Math.min(Math.max(0, Number(i) || 0), nv - 1);
    const ver0 = clampV(opts.ver ?? nv - 1);
    const state = {
      ver: ver0, // 主格（单看时就是它；并排时左 / 上）
      cmp: opts.cmp != null ? clampV(opts.cmp) : ver0 > 0 ? ver0 - 1 : Math.min(1, nv - 1), // 对比的那一版（并排时右 / 下；单看时 ⇄ 切到它）
      split: !!opts.split && nv > 1,
      focus: 0, // 并排时当前在看 / 标注的是哪一格
      width: viewportOf(art.versions[ver0]), // 默认按这一版声明的屏幕（电脑端稿 1280 宽），用户手动切过就不再跟着版本变
      widthManual: false,
      annotate: false,
      notes: art.versions.map(() => []), // 每版各自的标注
      overall: art.versions.map(() => ''), // 每版的“整体再说一句”
      pending: null, // 刚点选、还没写意见的元素（带 vi：哪一版）
    };
    const paneVi = (k) => (k === 0 ? state.ver : state.cmp);
    const focusVi = () => paneVi(state.split ? state.focus : 0);
    const totalNotes = () => state.notes.reduce((s, l) => s + l.length, 0);

    // 顶栏：关闭、标题、版本（单看时）、标注
    const verSeg = h('div', { class: 'ad-seg ad-verseg', role: 'tablist', 'aria-label': '版本' });
    const annBtn = h('button', { class: 'ad-tool ad-ann', 'aria-pressed': 'false', onclick: () => setAnnotate(!state.annotate) }, '✎ 标注');
    const top = h('div', { class: 'ad-top' },
      h('button', { class: 'ad-icon', 'aria-label': '关闭', onclick: () => close() }, '✕'),
      h('div', { class: 'ad-top-title' }, h('div', { class: 'ad-top-name', text: art.title }), h('div', { class: 'ad-top-note' })),
      verSeg,
      canAnnotate && annBtn);

    // 舞台：一格或两格，每格 iframe 按选定宽度渲染，放不下就等比缩小
    const panes = [makePane(0), makePane(1)];
    const panesEl = h('div', { class: 'ad-panes' }, panes[0].el);
    const stage = h('div', { class: 'ad-stage' }, panesEl);

    // 底栏：宽度、⇄ 切换、并排、意见列表
    const widthSeg = h('div', { class: 'ad-seg', role: 'tablist', 'aria-label': '宽度' });
    const pair = art.pair && art.pair.id && opts.openPair ? art.pair : null;
    const swapBtn = nv > 1 ? h('button', { class: 'ad-tool ad-swap', onclick: () => swap() }) : null;
    const splitBtn = nv > 1 ? h('button', { class: 'ad-tool ad-split', 'aria-pressed': 'false', onclick: () => setSplit(!state.split) }, '◫ 并排') : null;
    const listBtn = h('button', { class: 'ad-tool ad-list', onclick: () => showList() }, '意见 ', h('b', { class: 'ad-count', text: '0' }));
    const bottom = h('div', { class: 'ad-bottom' }, widthSeg, swapBtn, splitBtn, h('div', { class: 'ad-grow' }), canAnnotate && listBtn);
    const hint = h('div', { class: 'ad-hint' }, '点原型里的元素来标注，可以标多处。再点「标注」回到试用。');

    // 底部弹层（写意见 / 意见列表 / 按这版实现）
    const sheet = h('div', { class: 'ad-sheet', role: 'dialog' });
    const scrim = h('div', { class: 'ad-scrim', onclick: () => hideSheet() });

    // 第一次用的人找不到怎么提意见（点稿子只会触发稿子自己的按钮）：在「标注」下面提示一句，用过一次标注就不再出
    const ANN_USED = 'errand-ad-ann-used';
    let annTip = null;
    try {
      if (canAnnotate && opts.onSend && !localStorage.getItem(ANN_USED))
        annTip = h('div', { class: 'ad-ann-tip', role: 'note', onclick: () => hideAnnTip() },
          h('span', { text: '想提意见？先点「✎ 标注」，再点稿子上要改的地方' }), h('b', { 'aria-label': '知道了', text: '✕' }));
    } catch {} // 拿不到 localStorage 就不提示
    function hideAnnTip() { annTip?.remove(); annTip = null; }

    const root = h('div', { class: `ad-viewer${nv > 1 ? ' multi' : ''}${canAnnotate && opts.onSend ? ' can-send' : ''}`, role: 'dialog', 'aria-modal': 'true', 'aria-label': art.title }, top, stage, hint, bottom, scrim, sheet, annTip);

    function makePane(k) {
      const sel = h('select', { class: 'ad-pane-sel', 'aria-label': k ? '对比的版本' : '版本', onchange: () => pickPaneVersion(k, Number(sel.value)) });
      const impl = opts.onImplement ? h('button', { class: 'ad-impl', onclick: () => showImplement(paneVi(k)) }, '按这版实现') : null;
      const head = h('div', { class: 'ad-pane-head', onclick: () => setFocus(k) },
        h('span', { class: 'ad-pane-label' }), sel, h('span', { class: 'ad-pane-note' }), h('div', { class: 'ad-grow' }), impl);
      const box = h('div', { class: 'ad-framebox' });
      const status = h('div', { class: 'ad-status', hidden: true, role: 'status' });
      const pstage = h('div', { class: 'ad-pane-stage' }, box, status);
      const el = h('div', { class: 'ad-pane', 'data-pane': String(k) }, head, pstage);
      return { k, el, head, sel, box, pstage, status, frame: null, vi: -1, ready: false, errors: [], timers: [] };
    }

    // ---- 加载中 / 加载失败 / 稿子报错：不能只剩一块黑屏 ----
    const LOAD_SLOW_MS = 12000; // 这么久还没加载完：提示慢，给“重新加载”
    const LOAD_DEAD_MS = 2500; // iframe 已经 load 了但稿子没报到（被拦了、不是稿子页面）：算失败
    function clearTimers(p) { p.timers.forEach(clearTimeout); p.timers = []; }
    /** 第一行：图标 + 文字（+ 报错时右上角 ✕）；第二行：按钮（没有就不出这一行） */
    function showStatus(p, kind, text, actions = [], onClose = null) {
      p.status.hidden = false;
      p.status.className = `ad-status ${kind}`;
      const btns = actions.filter(Boolean); // 没有的按钮（null）不能塞进去，不然显示成字面的 "null"
      p.status.replaceChildren(
        h('div', { class: 'ad-status-row' },
          kind === 'loading' ? h('span', { class: 'ad-spin', 'aria-hidden': 'true' }) : h('b', { text: kind === 'err' ? '⚠' : '' }),
          h('span', { class: 'ad-status-text', text }),
          onClose && h('button', { class: 'ad-icon small ad-status-close', 'aria-label': '先不管', onclick: onClose }, '✕')),
        btns.length ? h('div', { class: 'ad-status-acts' }, ...btns) : null);
    }
    const hideStatus = (p) => { p.status.hidden = true; p.status.replaceChildren(); };
    const retryBtn = (p) => h('button', { class: 'ad-btn small', onclick: () => reloadPane(p.k) }, '重新加载');
    // 报错分几种（A3）：稿子脚本 / 资源出错 → 【让 AI 修】；画面被系统回收 → 只给【重新加载】；
    // 稿子自己 console.error 的 → 只提示、不发；预览器自己注入的脚本出错（viewer，不是稿子的错）→ 【反馈给 Awen】
    const ERR_PREFIX = { resource: '稿子里的资源没加载出来：', script: '稿子脚本出错：', caught: '稿子自己记了一条错误（一般不影响使用）：', viewer: '预览器出错（不是稿子的问题）：' };
    const ERR_KIND_TEXT = { resource: '资源没加载出来', script: '脚本出错', caught: '稿子自己 console.error 记的错误' };
    function showErrors(p) {
      const ver = art.versions[p.vi];
      // 先说最要紧的那条：预览器出错 > 稿子脚本 / 资源 > 画面回收 > console.error
      const rank = (k) => ({ viewer: 0, script: 1, resource: 1, load: 2, lost: 3, caught: 4 })[k] ?? 1;
      const errs = [...p.errors].sort((a, b) => rank(a.kind) - rank(b.kind));
      const first = errs[0];
      const more = p.errors.length > 1 ? `（还有 ${p.errors.length - 1} 条）` : '';
      const fixable = p.errors.filter((x) => x.kind === 'script' || x.kind === 'resource');
      const fix = opts.onSend && first.kind !== 'viewer' && fixable.length
        ? h('button', { class: 'ad-btn small primary', onclick: (e) => sendErrors(e.currentTarget, p) }, '让 AI 修')
        : null;
      const report = first.kind === 'viewer' && opts.onFeedback
        ? h('button', { class: 'ad-btn small primary', onclick: () => opts.onFeedback({ where: 'artifact', summary: `交互稿预览器自己的脚本出错（${ver.label}）`, error: first.msg }) }, '反馈给 Awen')
        : null;
      showStatus(p, 'err', `${ver.label} ${ERR_PREFIX[first.kind] ?? ''}${first.msg}${first.where ? `（${first.where}）` : ''}${more}`,
        [retryBtn(p), fix, report], () => hideStatus(p));
    }
    async function sendErrors(btn, p) {
      const ver = art.versions[p.vi];
      btn.disabled = true;
      // 只发稿子自己的脚本 / 资源错误，带上错误种类（预览器出错、画面回收、console.error 不发）
      const list = p.errors.filter((x) => x.kind === 'script' || x.kind === 'resource').slice(0, 5)
        .map((x) => `[${ERR_KIND_TEXT[x.kind]}] ${x.msg}${x.where ? `（${x.where}）` : ''}`).join('；');
      try {
        await opts.onSend({ v: ver.v, label: ver.label, overall: `手机上打开 ${ver.label} 时稿子报错：${list}。请按交互稿的限制修好，用同一个标题再交一版。`, items: [] });
        hideStatus(p);
      } catch (err) {
        btn.disabled = false;
        toast(`没发出去：${err.message}`);
      }
    }
    /** 重新加载一格：先重新取一次稿（看稿链接可能过期了），再换一个新 iframe */
    async function reloadPane(k) {
      const p = panes[k];
      showStatus(p, 'loading', '正在重新加载…');
      if (opts.reload) {
        try {
          const a = await opts.reload();
          for (const x of a?.versions || []) {
            const old = art.versions.find((y) => y.label === x.label);
            if (old && x.src) old.src = x.src;
          }
        } catch {} // 取不到就用手上的链接
      }
      if (current === api) loadPane(k);
    }
    const activePanes = () => (state.split ? panes : [panes[0]]);

    function renderSegs() {
      verSeg.replaceChildren(...art.versions.map((ver, i) =>
        h('button', { class: i === state.ver ? 'on' : '', role: 'tab', 'aria-selected': String(i === state.ver), onclick: () => setVersion(i) }, ver.label)));
      // 窄屏底栏放不下时只留图标（文字在 .ad-wl 里，CSS 藏）
      // 同一方案有另一种形态的稿（「X·手机」↔「X·电脑」，relay 配好放在 art.pair）：这里换成“手机版 / 电脑版”，点了直接打开那份稿
      if (pair) {
        const me = art.form || viewportOf(art.versions[nv - 1]);
        widthSeg.setAttribute('aria-label', '手机版 / 电脑版');
        widthSeg.classList.add('ad-formseg');
        widthSeg.replaceChildren(...[['phone', '📱', '手机版'], ['desktop', '🖥', '电脑版']].map(([k, icon, label]) =>
          h('button', { class: k === me ? 'on' : '', role: 'tab', 'aria-selected': String(k === me), 'aria-label': label, title: k === me ? art.title : `切到「${pair.title}」`, onclick: () => k !== me && opts.openPair(pair.id) }, icon, h('span', { class: 'ad-wl', text: ' ' + label }))));
      } else widthSeg.replaceChildren(...[['phone', '📱', '手机'], ['desktop', '🖥', '桌面']].map(([k, icon, label]) =>
        h('button', { class: k === state.width ? 'on' : '', role: 'tab', 'aria-selected': String(k === state.width), 'aria-label': label, onclick: () => setWidth(k) }, icon, h('span', { class: 'ad-wl', text: ' ' + label }))));
      const fv = art.versions[focusVi()];
      top.querySelector('.ad-top-note').textContent = state.split
        ? `对比 ${art.versions[state.ver].label} 和 ${art.versions[state.cmp].label}`
        : fv.note || '';
      if (swapBtn) {
        swapBtn.textContent = state.split ? '⇄ 互换' : `⇄ ${art.versions[state.cmp].label}`;
        swapBtn.title = state.split ? '两格互换位置' : `一键切到 ${art.versions[state.cmp].label}（再点切回来）`;
      }
      if (splitBtn) {
        splitBtn.classList.toggle('on', state.split);
        splitBtn.setAttribute('aria-pressed', String(state.split));
      }
      for (const p of panes) {
        const vi = paneVi(p.k);
        p.head.querySelector('.ad-pane-label').textContent = art.versions[vi].label;
        p.head.querySelector('.ad-pane-note').textContent = art.versions[vi].note || '';
        p.sel.replaceChildren(...art.versions.map((ver, i) => h('option', { value: String(i), selected: i === vi }, ver.label)));
        p.sel.value = String(vi);
        p.el.classList.toggle('focus', state.split && state.focus === p.k);
      }
      // 单看、又没有“按这版实现”时，格子顶上的条没有用
      panes[0].head.hidden = !state.split && !opts.onImplement;
      annBtn.classList.toggle('on', state.annotate);
      annBtn.setAttribute('aria-pressed', String(state.annotate));
      root.classList.toggle('annotating', state.annotate);
      root.classList.toggle('split', state.split);
      // 意见数：单看时是这一版的；并排时是两格（两版）合起来的
      const shownVis = [...new Set(activePanes().map((p) => paneVi(p.k)))];
      const n = shownVis.reduce((s, vi) => s + state.notes[vi].length, 0);
      listBtn.querySelector('.ad-count').textContent = String(n);
      listBtn.classList.toggle('has', n > 0);
    }

    function loadPane(k) {
      const p = panes[k];
      const vi = paneVi(k);
      const ver = art.versions[vi];
      p.vi = vi;
      p.ready = false;
      p.errors = [];
      clearTimers(p);
      const f = sandboxFrame(ver.src, `${art.title} ${ver.label}`);
      p.frame = f;
      f.loading = 'eager';
      f.dataset.v = ver.label;
      showStatus(p, 'loading', `正在加载 ${ver.label}…`);
      p.timers.push(setTimeout(() => {
        if (p.frame === f && !p.ready && !p.errors.length) showStatus(p, 'loading', `${ver.label} 加载得比较慢（网络慢或稿子太大）…`, [retryBtn(p)]);
      }, LOAD_SLOW_MS));
      f.addEventListener('load', () => p.timers.push(setTimeout(() => {
        if (p.frame !== f || p.ready || p.errors.length) return;
        p.errors.push({ kind: 'load', msg: `${ver.label} 没加载出来`, where: '' });
        showErrors(p);
      }, LOAD_DEAD_MS)));
      p.box.replaceChildren(f);
      // 没手动切过宽度：跟着正在看的版本走（并排时有一版是电脑端稿就按电脑端宽度）
      if (!state.widthManual) {
        const w = activePanes().some((x) => viewportOf(art.versions[paneVi(x.k)]) === 'desktop') ? 'desktop' : 'phone';
        if (w !== state.width) {
          state.width = w;
          renderSegs();
        }
      }
      layout();
    }

    function layout() {
      root.classList.toggle('stack', stage.clientWidth < STACK_BELOW);
      for (const p of activePanes()) {
        if (!p.frame) continue;
        const aw = p.pstage.clientWidth, ah = p.pstage.clientHeight;
        if (!aw || !ah) continue;
        // 手机宽度：格子本来就窄时直接用格子宽度，不缩小
        const w = state.width === 'phone' ? Math.min(WIDTHS.phone, aw) : WIDTHS.desktop;
        const s = Math.min(1, aw / w);
        // 大的格子里看手机宽度：画成一台手机，上下各留 14px
        const device = state.width === 'phone' && aw > w + 24 && ah > 300;
        // 电脑端宽度缩小显示时（手机上看电脑端稿）：画成一块 1280×800 左右的屏幕，不要按格子高度拉出一张几千像素高的“电脑页面”
        const screen = state.width === 'desktop' && s < 1 && ah / s > DESK_H;
        const bh = device ? ah - 28 : screen ? DESK_H * s : ah;
        p.frame.style.width = w + 'px';
        p.frame.style.height = bh / s + 'px';
        p.frame.style.transform = s < 1 ? `scale(${s})` : '';
        p.box.style.width = w * s + 'px';
        p.box.style.height = bh + 'px';
        p.box.classList.toggle('device', device);
        p.box.classList.toggle('screen', screen);
        p.box.dataset.scale = s.toFixed(2);
      }
    }

    function sendTo(p, msg) {
      p.frame?.contentWindow?.postMessage({ __errand: 1, ...msg }, '*'); // 沙箱页面是不透明来源，只能用 '*'
    }
    const sendAll = (msg) => activePanes().forEach((p) => sendTo(p, msg));
    const marksOf = (vi) => state.notes[vi].map((a, i) => ({ n: i + 1, selector: a.selector }));
    const syncMarks = () => activePanes().forEach((p) => sendTo(p, { t: 'marks', items: marksOf(p.vi) }));

    function onMessage(e) {
      const p = activePanes().find((x) => x.frame && e.source === x.frame.contentWindow);
      if (!p || !e.data || e.data.__errand !== 1) return;
      const m = e.data;
      if (m.t === 'error') {
        // 稿子报错（guard.js / 打不开时的提示页发来的）：显示原因，能重新加载、能让 AI 修
        if (p.errors.length >= 20) return;
        p.errors.push({ kind: String(m.kind || 'script').slice(0, 10), msg: String(m.msg || '未知错误').slice(0, 300), where: String(m.where || '').slice(0, 120) });
        clearTimers(p);
        showErrors(p);
      } else if (m.t === 'ready') {
        p.ready = true;
        if (!p.errors.length) { clearTimers(p); hideStatus(p); }
        sendTo(p, { t: 'annotate', on: state.annotate });
        sendTo(p, { t: 'marks', items: marksOf(p.vi) });
      } else if (m.t === 'pick' && state.annotate) {
        // 另一格里还挂着没写的点选：先去掉
        if (state.pending && state.pending.pane !== p.k) sendTo(panes[state.pending.pane], { t: 'clearPick' });
        if (state.split) state.focus = p.k;
        // 只取需要的字段，不信任其它内容
        state.pending = {
          pane: p.k,
          vi: p.vi,
          selector: String(m.selector || '').slice(0, 300), // 只在内部记着，以后发给 AI 定位用
          tag: String(m.tag || '').slice(0, 20),
          text: String(m.text || '').slice(0, 80),
          kind: String(m.kind || '').slice(0, 10),
          preview: cleanPreview(m.preview),
        };
        renderSegs();
        showEditor();
      } else if (m.t === 'pickNone' && state.annotate) {
        // 点到空白处（页面最外层）：以前什么反应都没有，像是坏了
        toast('点到空白处了，点具体的按钮、文字或一块内容');
      }
    }

    function reset() {
      hideSheet();
      state.pending = null;
    }
    /** 顶栏选版本（单看）：刚才那一版记成 ⇄ 的另一头 */
    function setVersion(i) {
      if (i === state.ver) return;
      reset();
      state.cmp = state.ver;
      state.ver = i;
      renderSegs();
      loadPane(0);
    }
    /** 并排时某一格换版本 */
    function pickPaneVersion(k, i) {
      reset();
      if (k === 0) state.ver = clampV(i);
      else state.cmp = clampV(i);
      state.focus = k;
      renderSegs();
      loadPane(k);
    }
    /** ⇄：单看时切到另一版（再点切回来）；并排时两格互换 */
    function swap() {
      reset();
      [state.ver, state.cmp] = [state.cmp, state.ver];
      renderSegs();
      loadPane(0);
      if (state.split) loadPane(1);
    }
    function setSplit(on) {
      reset();
      state.split = on && nv > 1;
      state.focus = 0;
      if (state.split && state.cmp === state.ver) state.cmp = state.ver > 0 ? state.ver - 1 : 1;
      if (state.split) panesEl.append(panes[1].el);
      else panes[1].el.remove();
      renderSegs();
      if (state.split) loadPane(1);
      else panes[1].frame = null;
      layout();
    }
    function setFocus(k) {
      if (!state.split || state.focus === k) return;
      state.focus = k;
      renderSegs();
    }
    function setWidth(k) {
      state.width = k;
      state.widthManual = true;
      renderSegs();
      layout();
    }
    function setAnnotate(on) {
      state.annotate = on;
      if (on) {
        hideAnnTip();
        try { localStorage.setItem(ANN_USED, '1'); } catch {}
      }
      if (!on) reset();
      sendAll({ t: 'annotate', on });
      renderSegs();
      layout();
    }

    function hideSheet() {
      if (state.sending) {
        if (!state.sending.canStop) return; // 已经在发了，等结果
        endSending();
        toast('先不发，意见还在');
      }
      root.classList.remove('sheet-on');
      if (state.pending) sendTo(panes[state.pending.pane], { t: 'clearPick' });
      state.pending = null;
    }
    function showSheet(...kids) {
      sheet.replaceChildren(h('div', { class: 'ad-grab' }), ...kids);
      root.classList.add('sheet-on');
    }

    function showEditor() {
      const p = state.pending;
      const list = state.notes[p.vi];
      const ta = h('textarea', { class: 'ad-input', rows: '3', placeholder: '这里想怎么改？例如：按钮再大一点、换成橙色' });
      // 点“选上一级”会重画面板，已经写的字留着
      const prev = sheet.querySelector('textarea');
      if (prev && root.classList.contains('sheet-on')) ta.value = prev.value;
      const add = () => {
        const note = ta.value.trim();
        if (!note) return ta.focus();
        const { pane, vi, ...el } = p;
        list.push({ ...el, note });
        hideSheet(); // 也去掉原型里虚线框（已经换成编号框了）
        renderSegs();
        syncMarks();
        toast(`已加 ${art.versions[vi].label} 第 ${list.length} 条意见`);
      };
      ta.addEventListener('keydown', (e) => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) add(); });
      showSheet(
        h('div', { class: 'ad-sheet-title' }, `标注 ${art.versions[p.vi].label} 第 ${list.length + 1} 处`),
        h('div', { class: 'ad-picked' },
          // 只给看被点中的元素长什么样；万一画不出来，才退回一句说明
          elementPreview(p.preview) || h('div', { class: 'ad-picked-label', text: elemLabel(p) })),
        h('button', { class: 'ad-link', onclick: () => sendTo(panes[p.pane], { t: 'pickParent' }) }, '选得太小？选上一级'),
        ta,
        h('div', { class: 'ad-row' },
          h('button', { class: 'ad-btn', onclick: () => hideSheet() }, '取消'),
          h('button', { class: 'ad-btn primary', onclick: add }, '加上这条')));
      ta.focus({ preventScroll: true });
    }

    /** 意见列表：一次看一版的（意见各自带版本号）；别的版本也有意见时给个入口 */
    function showList(vi = focusVi()) {
      const ver = art.versions[vi];
      const list = state.notes[vi];
      const items = list.map((a, i) => h('li', { class: 'ad-note' },
        h('span', { class: 'ad-num', text: String(i + 1) }),
        h('div', { class: 'ad-note-body' },
          h('div', { class: 'ad-note-text', text: a.note }),
          elementPreview(a.preview, 56) || h('div', { class: 'ad-note-el', text: elemLabel(a) })),
        h('button', { class: 'ad-icon small', 'aria-label': '删掉这条', onclick: () => { list.splice(i, 1); renderSegs(); syncMarks(); list.length || totalNotes() ? showList(vi) : hideSheet(); } }, '✕')));
      const others = art.versions.map((x, i) => [x, i]).filter(([, i]) => i !== vi && state.notes[i].length);
      const overall = h('input', { class: 'ad-input', placeholder: '整体再说一句（可选）', id: 'ad-overall' });
      overall.value = state.overall[vi] || '';
      overall.addEventListener('input', () => (state.overall[vi] = overall.value));
      const sendBtn = h('button', { class: 'ad-btn primary ad-send', disabled: !opts.onSend, onclick: () => sendNotes(sendBtn, vi, overall.value.trim()) }, others.length ? `发给生成者（共 ${totalNotes()} 条）` : '发给生成者');
      // 标的是旧版：说清楚会落到最新一版上改
      const last = art.versions[nv - 1];
      const onOld = opts.onSend && (vi < nv - 1 || others.some(([, i]) => i < nv - 1))
        ? h('div', { class: 'ad-foot-note ad-onto-note' }, `旧版上的意见会对应到最新的 ${last.label} 上改，${last.label} 已经改好的都保留。`) : null;
      showSheet(
        h('div', { class: 'ad-sheet-title' }, `${ver.label} 的意见（${list.length}）`),
        others.length ? h('div', { class: 'ad-others' }, ...others.map(([x, i]) =>
          h('button', { class: 'ad-chip', onclick: () => showList(i) }, `${x.label} 还有 ${state.notes[i].length} 条 →`))) : null,
        list.length ? h('ol', { class: 'ad-notes' }, items)
          : h('div', { class: 'ad-empty' }, '这一版还没有标注。点顶栏「标注」，再点原型里的元素。'),
        overall,
        h('div', { class: 'ad-row' },
          h('button', { class: 'ad-btn', onclick: () => hideSheet() }, '关闭'),
          sendBtn),
        onOld,
        h('div', { class: 'ad-foot-note' }, opts.onSend ? (opts.sendHint || '发到聊天里，AI 按意见改稿后会交新版本。') : '示例页：意见只在这里展示，不会发出去。'));
    }

    const batchItem = (a) => ({ note: a.note, selector: a.selector, text: a.text, kind: a.kind, ...(a.preview ? { preview: a.preview } : {}) });
    const batchItems = (vi) => state.notes[vi].map(batchItem);

    const SEND_MAX = 60; // 一批最多几条（relay 的 NOTES_LIMITS.items）
    const TEXT_MAX = 14000; // 一批的文字大约最长（聊天消息最长 2 万字，留出说明、链接的地方）；多了自动分几批
    const PREVIEW_BUDGET = 2.4 * 1024 * 1024; // 缩略图合起来最大（relay 一次最多收 3MB），超了的只发文字
    const RELOAD_MAX_MS = 4000;

    /** 现在的各版（最后一个最新，链接也是新的）：预览器开着时可能又交了新版，重新取一次；取不到就按打开时的 */
    async function freshVersions() {
      let a = null;
      if (opts.reload) try { a = await Promise.race([opts.reload(), new Promise((r) => setTimeout(r, RELOAD_MAX_MS))]); } catch {}
      return a?.versions?.length ? a.versions : art.versions;
    }

    /**
     * 发出去：各版还没发的意见合成一批，都落到最新一版上改。
     * 标在旧版上的先在最新一版里找到同一处（rebase.js）；那一处已经改过、找不到了、或和新版上的意见说的是同一处，才停下来问一句。
     */
    async function sendNotes(btn, vi, overall) {
      if (state.sending) return;
      state.overall[vi] = overall;
      const says = art.versions.map((ver, i) => ({ ver, i, text: (state.overall[i] || '').trim() })).filter((x) => x.text);
      const rows = art.versions.flatMap((ver, i) => state.notes[i].map((a) => ({ ver, vi: i, a, to: null, keep: true })));
      if (!rows.length && !says.length) return toast('先标一处，或者写一句整体意见');
      const label = btn.textContent;
      btn.disabled = true;
      btn.textContent = '正在发送…';
      // 对照要几秒：这段时间面板里不能改（要发的已经定了）；点“关闭”或面板外面 = 先不发
      const job = (state.sending = { canStop: true });
      root.classList.add('ad-busy');
      document.activeElement?.blur?.();
      const stopped = () => state.sending !== job;
      const fresh = await freshVersions();
      if (stopped()) return;
      const latest = fresh.at(-1);
      const old = rows.filter((x) => x.ver.v < latest.v);
      if (old.length && window.AwenRebase) {
        btn.textContent = `正在对照最新的 ${latest.label}…`;
        const verOf = (ver) => fresh.find((y) => y.v === ver.v) || ver;
        try {
          const tos = await AwenRebase.locate(root, latest, old.map((x) => ({ ver: verOf(x.ver), selector: x.a.selector, tag: x.a.tag, text: x.a.text })));
          old.forEach((x, i) => (x.to = tos[i]));
        } catch {} // 对照不了也照发：relay 会写明没核对上、以最新一版为底稿
      }
      if (stopped()) return;
      const where = (x) => (x.ver.v >= latest.v ? x.a.selector : ['same', 'changed'].includes(x.to?.state) ? x.to.selector : '') || '';
      for (const x of old) x.twin = where(x) ? rows.find((y) => y.ver.v > x.ver.v && where(y) === where(x)) : null;
      const clash = old.filter((x) => x.twin || x.to?.state === 'changed' || x.to?.state === 'missing');
      const batch = { rows, says, latest };
      if (clash.length && current === api) {
        endSending();
        return showClash(batch, clash, vi);
      }
      return deliver(btn, label, batch);
    }

    function endSending() {
      state.sending = null;
      root.classList.remove('ad-busy', 'ad-posting');
    }

    /** 最新一版和标的时候不一样的几处：给看前后的样子，逐条选“仍要改 / 不用了” */
    function showClash(batch, clash, vi) {
      const L = batch.latest.label;
      clash.forEach((x) => (x.asked = true));
      const why = (x) => x.to.state === 'missing' ? `${L} 里找不到这一处了，可能删了或大改过`
        : [x.to.state === 'changed' ? `${L} 里这一处已经改过` : '', x.twin ? `和你在 ${x.twin.ver.label} 上提的是同一处：${x.twin.a.note}` : ''].filter(Boolean).join('；');
      const pic = (name, p) => { const el = elementPreview(p, 72); return el && h('div', { class: 'ad-clash-pic' }, h('span', { text: name }), el); };
      const items = clash.map((x) => {
        const btns = [['仍要改', true], ['不用了', false]].map(([text, keep]) =>
          h('button', { onclick: () => { x.keep = keep; paint(); } }, text));
        const paint = () => btns.forEach((b, i) => { b.classList.toggle('on', x.keep === (i === 0)); b.setAttribute('aria-pressed', String(x.keep === (i === 0))); });
        paint();
        const now = x.to.state === 'changed' ? pic(`${L} 现在`, cleanPreview(x.to.preview)) : null;
        return h('li', { class: 'ad-clash' },
          h('div', { class: 'ad-note-text', text: x.a.note }),
          h('div', { class: 'ad-clash-why', text: why(x) }),
          h('div', { class: 'ad-clash-pics' }, pic(`${x.ver.label} 标的`, x.a.preview), now),
          h('div', { class: 'ad-seg' }, btns));
      });
      const ok = h('button', { class: 'ad-btn primary ad-clash-ok', onclick: () => deliver(ok, '发出去', batch) }, '发出去');
      showSheet(
        h('div', { class: 'ad-sheet-title' }, `有 ${clash.length} 条和最新的 ${L} 对不上`),
        h('div', { class: 'ad-impl-desc' }, `你标的是旧版。选“仍要改”会在 ${L} 上改，${L} 其它改好的都保留。`),
        h('ol', { class: 'ad-notes' }, items),
        h('div', { class: 'ad-row' }, h('button', { class: 'ad-btn', onclick: () => showList(vi) }, '返回'), ok));
    }

    /** 意见太多太长就分几批（整体意见跟第一批走） */
    function split(kept, says) {
      const out = [{ rows: [], says }];
      let n = says.reduce((s, x) => s + x.text.length + 20, 0);
      for (const x of kept) {
        const len = Math.min(1000, x.a.note.length) + (x.a.selector || '').length + (x.to?.selector || '').length + 220;
        const last = out.at(-1);
        if (last.rows.length && (n + len > TEXT_MAX || last.rows.length >= SEND_MAX)) { out.push({ rows: [], says: [] }); n = 0; }
        out.at(-1).rows.push(x);
        n += len;
      }
      return out;
    }

    /** 真的发（版本号、每条意见、元素缩略图、选择器、在最新一版里的位置）；发成功了清掉、关掉预览器 */
    async function deliver(btn, label, { rows, says, latest }) {
      if (state.sending && !state.sending.canStop) return;
      const kept = rows.filter((x) => x.keep);
      const forget = (b) => {
        for (const x of b.rows) state.notes[x.vi] = state.notes[x.vi].filter((a) => a !== x.a);
        for (const x of b.says) state.overall[x.i] = '';
      };
      if (!kept.length && !says.length) { // 全都“不用了”
        forget({ rows, says });
        renderSegs();
        syncMarks();
        hideSheet();
        return toast('都不用改了，没有发');
      }
      btn.disabled = true;
      btn.textContent = '正在发送…';
      state.sending = { canStop: false };
      root.classList.add('ad-busy', 'ad-posting');
      try {
        for (const b of split(kept, says)) {
          await opts.onSend(payload(b, latest));
          forget(b); // 发成一批清一批：后面的失败了，再点只发剩下的
        }
        forget({ rows, says }); // 选了“不用了”的
        endSending();
        close();
      } catch (err) {
        endSending();
        btn.disabled = false;
        btn.textContent = label;
        renderSegs();
        syncMarks();
        // 发的时候已经关掉预览器了：提示画在外面那页上，别悄悄没了
        if (current !== api && typeof window.toast === 'function') window.toast(`交互稿的意见没发出去：${err.message}`, 'err');
        else toast(`没发出去：${err.message}`);
      }
    }

    function payload({ rows, says }, latest) {
      const vers = [...new Map([...rows, ...says].map((x) => [x.ver.v, x.ver])).values()].sort((a, b) => a.v - b.v);
      const v = vers.at(-1).v;
      let left = PREVIEW_BUDGET;
      const items = rows.map((x) => {
        const it = batchItem(x.a);
        if (it.preview && (left -= new Blob([JSON.stringify(it.preview)]).size) < 0) delete it.preview;
        if (x.ver.v !== v) it.v = x.ver.v;
        if (x.to) it.to = { state: x.to.state, selector: x.to.selector, text: x.to.text, ...(x.asked ? { ok: true } : {}) };
        return it;
      });
      // 整体意见：就一句、说的又是这一批的版本，照旧放 overall；几版都有的分开放
      const plain = says.length === 1 && says[0].ver.v === v;
      const overall = says.length ? (plain ? { overall: says[0].text } : { overalls: says.map((x) => ({ v: x.ver.v, text: x.text })) }) : {};
      return { v, label: vers.map((x) => x.label).join('、'), ...(vers[0].v < latest.v ? { onto: latest.v } : {}), ...overall, items };
    }

    /** 按这版实现：确认面板（这一版、一起带上的标注、补充说明） */
    function showImplement(vi) {
      reset();
      const ver = art.versions[vi];
      const n = state.notes[vi].length;
      const to = opts.implementTo || 'Awen';
      const ta = h('textarea', { class: 'ad-input', rows: '2', placeholder: '补充说明（可选），例如：先只做首页' });
      const ok = h('button', { class: 'ad-btn primary ad-impl-ok', onclick: () => doImplement(ok, vi, ta.value.trim()) }, `交给${to}`);
      showSheet(
        h('div', { class: 'ad-sheet-title' }, `按 ${ver.label} 实现`),
        h('div', { class: 'ad-impl-desc' }, `把「${art.title}」${ver.label} 作为要做成的样子交给${to}，直接做进项目里。`),
        h('ul', { class: 'ad-impl-list' },
          h('li', { text: `${ver.label} 的页面${ver.note ? `（${ver.note}）` : ''}` }),
          h('li', { text: n ? `这一版还没发的 ${n} 条标注意见` : '这一版没有还没发的标注' }),
          h('li', { text: '之前发过的这一版的意见，也一起带上' })),
        ta,
        h('div', { class: 'ad-row' },
          h('button', { class: 'ad-btn', onclick: () => hideSheet() }, '取消'),
          ok));
    }

    async function doImplement(btn, vi, extra) {
      btn.disabled = true;
      const label = btn.textContent;
      btn.textContent = '正在交…';
      try {
        const overall = (state.overall[vi] || '').trim();
        await opts.onImplement({ v: art.versions[vi].v, label: art.versions[vi].label, ...(extra ? { extra } : {}), ...(overall ? { overall } : {}), items: batchItems(vi) });
        state.notes[vi] = [];
        state.overall[vi] = '';
        close();
      } catch (err) {
        btn.disabled = false;
        btn.textContent = label;
        toast(`没交出去：${err.message}`);
      }
    }

    let toastTimer = 0;
    function toast(text) {
      root.querySelector('.ad-toast')?.remove();
      const t = h('div', { class: 'ad-toast', text });
      root.append(t);
      clearTimeout(toastTimer);
      toastTimer = setTimeout(() => t.remove(), 1600);
    }

    const ro = new ResizeObserver(layout);
    function onKey(e) {
      if (e.key !== 'Escape') return;
      e.stopPropagation(); // 别让页面自己的 Esc（返回上一页）也动
      if (root.classList.contains('sheet-on')) hideSheet();
      else close();
    }
    // 安卓返回键 / 浏览器后退：关掉预览器而不是离开页面
    const onPop = () => close(true);

    function close(fromPop) {
      if (current !== api) return;
      current = null;
      removeEventListener('message', onMessage);
      removeEventListener('keydown', onKey, true);
      removeEventListener('popstate', onPop);
      ro.disconnect();
      panes.forEach(clearTimers);
      root.remove();
      document.documentElement.classList.remove('ad-locked');
      if (!fromPop && history.state && history.state.adViewer) history.back();
    }
    const api = { close: () => close(), swapOut: () => close(true), root, state, panes };
    current = api;

    addEventListener('message', onMessage);
    addEventListener('keydown', onKey, true);
    document.body.append(root);
    document.documentElement.classList.add('ad-locked');
    thumbFrames().forEach(pauseFrame); // 预览器盖住了聊天，后面的缩略图别再跑动画
    if (opts.history !== false) {
      // 地址不变，只多一条历史（保留页面自己记在 history.state 里的东西，比如 app.js 的 n）
      if (!reuseHist) history.pushState({ ...(history.state || {}), adViewer: 1 }, '');
      addEventListener('popstate', onPop);
    }
    ro.observe(stage);
    if (state.split) panesEl.append(panes[1].el);
    renderSegs();
    loadPane(0);
    if (state.split) loadPane(1);
    return api;
  }

  // current()：当前打开的预览器（测试用，里面的 state.notes 带选择器）
  // preview(p, maxH)：元素缩略图（聊天里的意见卡片也用）
  window.AwenArtifact = { card, open: openViewer, current: () => current, preview: (p, maxH) => elementPreview(cleanPreview(p), maxH) };
})();
