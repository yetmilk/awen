'use strict';
// 手机上的左栏：同一条 #side 做成抽屉。平时收起、完全不占宽度；点顶栏的 ☰ 或在页面上向右滑展开，
// 点空白处 / 收起按钮 / 向左滑 / 返回键收起，点进某件事也会自己收起。电脑（body.desk）上一直显示，不走这里。
// app.js 只调这里的函数；画左栏内容的仍是 app.js 的 renderSide（事项怎么分组见 quietlist.js）。
(function () {
  /* global EMBED, S, isDesk, route, ic, scheduleShell, awenSupRead */

  // ---------- 手机抽屉 ----------

  const PAGES = ['home', 'sup', 'tasks', 'task', 'session', 'pg', 'fbpool'];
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

  /** 顶栏的 ☰；badge：不是秘书 / 事项页时带上「待你处理」的件数（主页用状态条，全部事项页显示秘书未读数） */
  function btn(badge = false) {
    if (EMBED) return '';
    return `<button class="icon-btn narrow-only dr-btn" data-action="drawer-open" aria-label="展开侧边栏" aria-controls="side" aria-expanded="${open}">${ic('menu')}${badge ? `<b class="dr-n"${need ? '' : ' hidden'}>${need}</b>` : awenSupRead.badge('drawer-unread')}</button>`;
  }
  const closeBtn = () => `<button class="icon-btn narrow-only dr-close" data-action="drawer-close" aria-label="收起侧边栏">${ic('drawerclose')}</button>`;

  /** renderShell 每次都叫：窗口变宽 / 换了不能用的页面就收起；☰ 上的数字跟着变 */
  function sync(n) {
    need = n;
    if (open && !usable()) set(false);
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

  window.AwenDrawer = { isOpen, wants, set, btn, closeBtn, sync, closing: () => Date.now() < clearAt }; // closing：正在收起（navanim.js 换成淡入）
})();
