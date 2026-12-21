'use strict';
// 左栏的两件事（方案 A“折叠”）：
// 1. 事项分组：「需要你」（等你回答 / 已停）和「进行中」一直列着；「已完成」收成一行，点开才列。
// 2. 手机上的左栏：同一条 #side 做成抽屉。平时收起、完全不占宽度；点顶栏的 ☰ 或在页面上向右滑展开，
//    点空白处 / 收起按钮 / 向左滑 / 返回键收起，点进某件事也会自己收起。电脑（body.desk）上一直显示，不走这里。
// app.js 只调这里的函数；画左栏内容的仍是 app.js 的 renderSide。
(function () {
  /* global EMBED, S, isDesk, route, ic, scheduleShell, awenSupRead */

  // ---------- 事项分组（纯逻辑，relay/src/sidedrawer.test.ts 用 vm 测） ----------

  /**
   * 一件没关闭的事项放哪：ask 等你回答、stopped 已停（都进「需要你」）、run 进行中、wait 在等条件、stale 搁着。
   * f：{ needs 在等你, warn 状态要你处理, paused 你暂停的, g 看板分组（board.js）, stale 5 天没动静 }
   */
  function kind(f) {
    if (f.needs) return 'ask';
    if (f.paused) return 'run';
    if (f.g === 'stopped') return 'stopped';
    if (f.warn) return 'ask';
    // 和 Orca 一样：在等条件的（等构建、等审核、额度恢复）单独一组；5 天没动静的放进“搁着”，不占着进行中
    if (f.stale) return 'stale';
    return f.g === 'waiting' ? 'wait' : 'run';
  }
  const TAG = { ask: '待答复', stopped: '已停' };
  const RANK = { ask: 0, stopped: 1 };

  /** 分好组：list 是 [{ t, k }]，组里最近有动静的在前；「需要你」里先按等你、已停排 */
  function split(list) {
    const by = [...list].sort((a, b) => b.t.updatedAt - a.t.updatedAt);
    return {
      need: by.filter((x) => x.k in RANK).sort((a, b) => RANK[a.k] - RANK[b.k]),
      run: by.filter((x) => x.k === 'run'),
      wait: by.filter((x) => x.k === 'wait'),
      stale: by.filter((x) => x.k === 'stale'),
    };
  }

  // ---------- 手机抽屉 ----------

  const PAGES = ['home', 'sup', 'tasks', 'task', 'session', 'pg'];
  const CLOSE_ACTIONS = ['palette', 'task-new', 'new-in', 'usage'];
  let open = false;
  let clearAt = 0; // 收起动画放完才清掉内容
  let watcher = null; // Chrome 网页版：接住安卓返回键
  let need = 0;

  const usable = () => !EMBED && !!S.token && !isDesk();
  const isOpen = () => open;
  /** 左栏现在要不要画（手机上：展开着，或者正在收起） */
  const wants = () => usable() && (open || Date.now() < clearAt);

  function apply(focusBack) {
    const side = document.getElementById('side');
    const view = document.getElementById('view');
    document.body.classList.toggle('drawer-open', open);
    if (view) view.inert = open;
    for (const b of document.querySelectorAll('.dr-btn')) b.setAttribute('aria-expanded', String(open));
    if (open) {
      side?.querySelector('.dr-close')?.focus({ preventScroll: true });
    } else if (focusBack) document.querySelector('.dr-btn')?.focus({ preventScroll: true });
  }

  function set(on, { focus = false } = {}) {
    if (on === open || (on && !usable())) return;
    open = on;
    if (on) {
      document.activeElement?.blur?.(); // 收起软键盘
      window.renderShell(); // 先画好内容再滑出来
      void document.getElementById('side').offsetWidth;
      if (typeof window.CloseWatcher === 'function' && !/ErrandAndroid\//.test(navigator.userAgent)) {
        try {
          watcher = new window.CloseWatcher();
          watcher.onclose = () => {
            watcher = null;
            set(false, { focus: true });
          };
        } catch {}
      }
    } else {
      watcher?.destroy();
      watcher = null;
      clearAt = Date.now() + 260;
      setTimeout(scheduleShell, 300);
    }
    apply(focus);
  }

  /** 顶栏的 ☰；badge：不是秘书 / 事项页时带上「需要你」的件数（主页用状态条，全部事项页显示秘书未读数） */
  function btn(badge = false) {
    if (EMBED) return '';
    return `<button class="icon-btn narrow-only dr-btn" data-action="drawer-open" aria-label="展开侧边栏" aria-controls="side" aria-expanded="${open}">${ic('menu')}${badge ? `<b class="dr-n"${need ? '' : ' hidden'}>${need}</b>` : awenSupRead.badge('drawer-unread')}<i class="dr-tu"${window.AwenTaskRead?.count() ? '' : ' hidden'} aria-label="有事项有新结果没看"></i></button>`;
  }
  const closeBtn = () => `<button class="icon-btn narrow-only dr-close" data-action="drawer-close" aria-label="收起侧边栏">${ic('drawerclose')}</button>`;

  /** renderShell 每次都叫：窗口变宽 / 换了不能用的页面就收起；☰ 上的数字跟着变 */
  function sync(n) {
    need = n;
    if (open && !usable()) set(false);
    const tu = !!window.AwenTaskRead?.count(); // 有事项有新结果没看：☰ 上一个小红点（taskread.js）
    for (const d of document.querySelectorAll('.dr-tu')) d.hidden = !tu;
    for (const b of document.querySelectorAll('.dr-n')) {
      if (b.textContent !== String(n)) b.textContent = n;
      b.hidden = !n;
    }
  }

  // 在抽屉里点了会离开的东西（链接、搜索、新事项）：先收起再照常处理；展开 / 收起分组、工人这些不收
  document.addEventListener(
    'click',
    (e) => {
      if (!open || e.defaultPrevented) return; // 长按秘书触发菜单时保留抽屉
      if (e.target.id === 'drawer-scrim') return set(false, { focus: true });
      const el = e.target.closest?.('#side a[href], #side [data-action]');
      if (el && (CLOSE_ACTIONS.includes(el.dataset.action) || (el.matches('a[href]') && !e.target.closest('button')))) set(false);
    },
    true,
  );
  window.addEventListener('popstate', () => set(false));
  window.addEventListener('hashchange', () => set(false));
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && open && !document.querySelector('dialog[open]')) set(false, { focus: true });
  });

  // ---------- 滑动 ----------

  /** 手指落在能左右滚的东西（代码块、选项条）、输入框、看图 / 弹层上：不当成展开侧边栏 */
  function busy(el) {
    if (document.querySelector('dialog[open], .ob-mask') || window.awenImageViewer?.isOpen?.()) return true;
    for (let n = el; n && n !== document.body; n = n.parentElement) {
      if (/^(INPUT|TEXTAREA|SELECT|IFRAME|CANVAS)$/.test(n.tagName)) return true;
      if (n.scrollWidth > n.clientWidth + 2 && /auto|scroll/.test(getComputedStyle(n).overflowX)) return true;
    }
    return false;
  }
  let from = null;
  document.addEventListener(
    'touchstart',
    (e) => {
      from = null;
      if (!usable() || e.touches.length > 1) return;
      if (!open && (!PAGES.includes(route().name) || busy(e.target))) return;
      from = { x: e.touches[0].clientX, y: e.touches[0].clientY, at: Date.now() };
    },
    { passive: true },
  );
  document.addEventListener('touchcancel', () => (from = null), { passive: true });
  document.addEventListener(
    'touchend',
    (e) => {
      const f = from;
      from = null;
      if (!f || Date.now() - f.at > 700) return;
      const dx = e.changedTouches[0].clientX - f.x;
      const dy = Math.abs(e.changedTouches[0].clientY - f.y);
      if (Math.abs(dx) < 70 || dy > Math.abs(dx) / 2 || String(window.getSelection?.() ?? '')) return;
      set(dx > 0);
    },
    { passive: true },
  );

  window.AwenDrawer = { kind, split, TAG, isOpen, wants, set, btn, closeBtn, sync, closing: () => Date.now() < clearAt }; // closing：正在收起（navanim.js 换成淡入）
})();
