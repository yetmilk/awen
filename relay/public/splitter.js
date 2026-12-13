'use strict';

// 电脑端左右分栏的分隔线：鼠标拖动调宽、双击恢复默认、聚焦后左右方向键微调，宽度存 localStorage（每处分栏各记各的）。
// 用法：在两栏之间放一个 <div class="splitter" data-split="<名字>"></div>，在下面 SPLITS 里登记这一处：
//   key 存哪个 localStorage 键、v 写到哪个 CSS 变量（样式表里用 var(--x, 默认宽) 定宽度，没拖过就是原来的默认）、
//   edge 分隔线在被调那一栏的哪一边（right：往右拖变宽；left：往左拖变宽）、min / max 宽度范围、target 被调的那一栏。
// 拖的时候主区（#view）至少留 VIEW_MIN 宽，不会被挤没。手机（窄屏）上这些分隔线都不显示（见 style.css“可拖动的分隔线”）。

const VIEW_MIN = 360;
const SPLIT_STEP = 16; // 方向键一下；按住 Shift 一下 64

const SPLITS = {
  // 左栏导航（#side）| 主区
  side: { key: 'rc_w_side', v: '--w-side', edge: 'right', min: 200, max: 480, label: '左栏', target: () => document.getElementById('side') },
  // 主区 | 右侧分栏（事项和工人，panel.js）。最宽 1080：分栏里那份要按窄屏画
  tp: {
    key: 'rc_w_tp', v: '--w-tp', edge: 'left', min: 380, max: 1080, label: '右侧分栏', target: () => document.getElementById('tpanel'),
    // 拖过就不再是“变宽”状态：⇤ / ⇥ 按钮回到“变宽”，点它会清掉拖出来的宽度
    onStart() {
      if (!document.body.classList.contains('tp-wide')) return;
      try { localStorage.removeItem('rc_tp_wide'); } catch {}
      if (typeof panelSync === 'function') panelSync();
    },
  },
  // 主区 | 右栏（工人的改动 / 文件 / 终端；事项页的事项信息另记一份）
  rail: { key: 'rc_w_rail', v: '--w-rail', edge: 'left', min: 320, max: 1000, label: '右栏', target: () => document.getElementById('rail') },
  trail: { key: 'rc_w_trail', v: '--w-trail', edge: 'left', min: 260, max: 720, label: '右栏', target: () => document.getElementById('rail') },
  // 右栏“文件”里：文件树 | 文件内容
  ftree: {
    key: 'rc_w_ftree', v: '--w-ftree', edge: 'right', min: 120, max: 640, label: '文件树', view: false,
    target: (h) => h.parentElement?.querySelector('.ft'),
    room: (h) => (h.parentElement?.clientWidth ?? 0) - 200, // 文件内容至少留 200
  },
};

/** 右栏那根分隔线：事项页的右栏和工人的右栏各记各的宽度 */
function splitName(h) {
  const n = h.dataset.split;
  return n === 'rail' && document.body.classList.contains('task-rail') ? 'trail' : n;
}

function splitGet(c) {
  try {
    const n = parseInt(localStorage.getItem(c.key) ?? '', 10);
    return Number.isFinite(n) && n > 0 ? n : null;
  } catch { return null; }
}

function splitApply(c, w) {
  if (w == null) document.documentElement.style.removeProperty(c.v);
  else document.documentElement.style.setProperty(c.v, Math.round(w) + 'px');
}

function splitSave(c, w) {
  try { w == null ? localStorage.removeItem(c.key) : localStorage.setItem(c.key, String(Math.round(w))); } catch {}
}

/** 双击 / 别处（如分栏的“变宽”按钮）要恢复默认宽度 */
function splitReset(name) {
  const c = SPLITS[name];
  if (!c) return;
  splitApply(c, null);
  splitSave(c, null);
}

/** 这一栏现在能调到的范围：自己的 min / max，再保证主区（或文件内容）不被挤得太窄 */
function splitRange(c, h, el) {
  const cur = el.getBoundingClientRect().width;
  let max = c.max;
  if (c.room) max = Math.min(max, c.room(h));
  if (c.view !== false) {
    const v = document.getElementById('view');
    if (v) max = Math.min(max, cur + v.getBoundingClientRect().width - VIEW_MIN);
  }
  return { cur, min: c.min, max: Math.max(c.min, max) };
}

const splitClamp = (w, r) => Math.min(r.max, Math.max(r.min, w));

function splitAria(h) {
  const c = SPLITS[splitName(h)];
  const el = c?.target(h);
  if (!el) return;
  const r = splitRange(c, h, el);
  h.setAttribute('aria-valuemin', String(Math.round(r.min)));
  h.setAttribute('aria-valuemax', String(Math.round(r.max)));
  h.setAttribute('aria-valuenow', String(Math.round(r.cur)));
}

/** 补上分隔线的无障碍属性（index.html 里的和后来画出来的，如文件树那根） */
function splitPrep(h) {
  if (h.__prep) return;
  h.__prep = true;
  const c = SPLITS[h.dataset.split];
  h.setAttribute('role', 'separator');
  h.setAttribute('aria-orientation', 'vertical');
  h.tabIndex = 0;
  if (c) {
    h.setAttribute('aria-label', `调整${c.label}宽度`);
    h.title = '拖动调整宽度，双击恢复默认';
  }
}

// 打开页面就用上记住的宽度（样式表里没拖过的用默认）
for (const c of Object.values(SPLITS)) splitApply(c, splitGet(c));

let splitDrag = null;

document.addEventListener('pointerdown', (e) => {
  const h = e.target.closest?.('.splitter[data-split]');
  if (!h || e.button !== 0) return;
  const name = splitName(h);
  const c = SPLITS[name];
  const el = c?.target(h);
  if (!el) return;
  e.preventDefault(); // 不选中文字、不让焦点乱跳
  splitPrep(h);
  c.onStart?.();
  const r = splitRange(c, h, el);
  splitDrag = { h, c, x0: e.clientX, r, w: r.cur, id: e.pointerId };
  // 指针捕获：拖过分栏里的 iframe、终端等也不会被它们抢走事件
  try { h.setPointerCapture(e.pointerId); } catch {}
  h.classList.add('drag');
  document.body.classList.add('splitting');
});

document.addEventListener('pointermove', (e) => {
  const d = splitDrag;
  if (!d || e.pointerId !== d.id) return;
  const dx = e.clientX - d.x0;
  d.w = splitClamp(d.r.cur + (d.c.edge === 'right' ? dx : -dx), d.r);
  splitApply(d.c, d.w);
});

function splitEnd(e, cancel) {
  const d = splitDrag;
  if (!d || (e && e.pointerId !== d.id)) return;
  splitDrag = null;
  try { d.h.releasePointerCapture(d.id); } catch {}
  d.h.classList.remove('drag');
  document.body.classList.remove('splitting');
  if (cancel) {
    splitApply(d.c, splitGet(d.c));
    return;
  }
  // 只点了一下没拖：不记（双击会走恢复默认）
  if (Math.abs(d.w - d.r.cur) >= 1) splitSave(d.c, d.w);
  splitAria(d.h);
}
document.addEventListener('pointerup', (e) => splitEnd(e, false));
document.addEventListener('pointercancel', (e) => splitEnd(e, true));
document.addEventListener('lostpointercapture', (e) => splitDrag && e.pointerId === splitDrag.id && splitEnd(null, false), true);

document.addEventListener('dblclick', (e) => {
  const h = e.target.closest?.('.splitter[data-split]');
  if (!h) return;
  e.preventDefault();
  splitReset(splitName(h));
  requestAnimationFrame(() => splitAria(h));
});

document.addEventListener('keydown', (e) => {
  const h = e.target.closest?.('.splitter[data-split]');
  if (!h) return;
  if (e.key === 'Escape' && splitDrag) { e.preventDefault(); splitEnd(null, true); return; }
  const c = SPLITS[splitName(h)];
  const el = c?.target(h);
  if (!el) return;
  const r = splitRange(c, h, el);
  let w;
  if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
    const step = e.shiftKey ? SPLIT_STEP * 4 : SPLIT_STEP;
    const grow = (e.key === 'ArrowRight') === (c.edge === 'right');
    w = r.cur + (grow ? step : -step);
  } else if (e.key === 'Home') w = c.edge === 'right' ? r.min : r.max;
  else if (e.key === 'End') w = c.edge === 'right' ? r.max : r.min;
  else if (e.key === 'Enter') {
    e.preventDefault();
    splitReset(splitName(h));
    requestAnimationFrame(() => splitAria(h));
    return;
  } else return;
  e.preventDefault();
  e.stopPropagation();
  c.onStart?.();
  w = splitClamp(w, r);
  splitApply(c, w);
  splitSave(c, w);
  requestAnimationFrame(() => splitAria(h));
});

// 聚焦 / 悬停时报一下当前宽度（读屏）
document.addEventListener('focusin', (e) => {
  const h = e.target.closest?.('.splitter[data-split]');
  if (h) { splitPrep(h); splitAria(h); }
});
document.querySelectorAll('.splitter[data-split]').forEach(splitPrep);
