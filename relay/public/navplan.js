'use strict';

// ============ 平级跳转不在历史里叠页面 ============
// 用户 12-18：关掉事项页冒出上一个开过的事项、设置一路返回退回之前的页面，很困惑。
// 规则：返回 / 关闭只回“上一级”，不回“上一个看过的页面”。
//   - 从列表页（首页 Awen、全部事项、要你处理）往里点：照常压一条，返回回到那个列表。
//   - 从别处（事项页、会话页、设置……）跳到另一个事项 / 设置 / 主入口：把历史重排成
//     “首页 → (上一级) → 目标”，原来那串页面丢掉，返回、关闭、安卓返回键都直接回上一级。
//   - 设置里换分类（平级的两个子页）：替换当前这条，不叠；设置里点“相关”链接照常压一条（返回回到点它的那页）。
// 本文件在 app.js 之前加载：用到 app.js 的东西（histState、histN、onLocation……）都在调用时才取。

/** 一个地址是哪类页面 */
function navKind(h) {
  h = String(h ?? '');
  if (h.includes('~')) return { k: 'other' }; // 电脑上开着右侧分栏：分栏自己管（panel.js）
  const p = h.replace(/^#/, '').split('/').filter(Boolean);
  if (!p.length || ['sup', 'tasks', 'needs'].includes(p[0])) return { k: 'list' };
  if (p[0] === 't' && p[1] && p[1] !== 'new') return { k: 'task', id: decodeURIComponent(p[1]) };
  if (p[0] === 's' && p[1] && !p[2]) {
    const t = taskOfSession(p[1]);
    if (t) return { k: 'tsess', task: t.id };
  }
  if (p[0] === 'settings') {
    if (!p[1]) return { k: 'settings' };
    const sub = p[1];
    const parent = ['memory', 'prefs', 'rules'].includes(sub) ? settingsParent('memory') : settingsParent(sub, decodeURIComponent(p[2] ?? ''));
    return { k: 'setsub', parent };
  }
  return { k: 'other' };
}

/**
 * go(hash) 前算一下怎么记历史：
 *   {} 照常压一条；{ replace: true } 替换当前这条；{ chain: [...] } 历史重排成这串（第一个是首页）。
 */
function navPlan(hash) {
  if (EMBED) return {};
  const to = navKind(hash);
  const ch = curHash();
  const cur = navKind(ch);
  const atList = cur.k === 'list';
  const atHome = atList && (ch === '#/' || ch === '#' || ch === '#/sup');
  switch (to.k) {
    case 'list':
      if (atList) return {};
      return { chain: hash === '#/' || hash === '#/sup' ? [hash] : ['#/', hash] };
    case 'task':
      return atList ? {} : { chain: ['#/', hash] };
    case 'tsess':
      if (atList || (cur.k === 'task' && cur.id === to.task)) return {};
      if (cur.k === 'tsess' && cur.task === to.task) return { replace: true }; // 同一个事项里换会话
      return { chain: ['#/', hash] };
    case 'settings':
      return atHome ? {} : { chain: ['#/', hash] };
    case 'setsub':
      if (to.parent === ch) return {}; // 往里一层
      if (cur.k === 'setsub' && cur.parent === to.parent) return { replace: true }; // 平级换分类
      if (cur.k === 'setsub' || cur.k === 'settings') return {}; // 设置里的“相关”链接：返回回到点它的那页
      return { chain: ['#/', '#/settings', ...(to.parent !== '#/settings' ? [to.parent] : []), hash] };
    default:
      return {};
  }
}

/** 正在退回第一条记录、等它到了再重排（navReset） */
let navResetFn = null;

/** 历史重排成 chain：先退回这次加载的第一条，再替换成 chain[0]、依次压后面的 */
function navReset(chain, anim) {
  saveScroll();
  const finish = () => {
    navResetFn = null;
    // 串里开着右侧分栏的记录：记下分栏从哪条开始开着（ps，panel.js 的 panelClose 关分栏时退回它前面那条）
    const pi = chain.findIndex((h) => String(h).includes('~'));
    const st = (i) => (pi >= 0 && i >= pi ? { ...histState(i), ps: pi } : histState(i));
    history.replaceState(st(0), '', chain[0]);
    chain.slice(1).forEach((h, i) => history.pushState(st(i + 1), '', h));
    onLocation(anim);
  };
  const n = histN();
  if (n <= 0) return finish();
  navResetFn = finish;
  history.go(-n);
  // 万一后退的事件没来（极少见）：兜底直接在当前这条上重排，别把页面卡住
  setTimeout(() => navResetFn === finish && finish(), 800);
}

/** onLocation 开头调：正在重排时吞掉中途的地址变化；退到第一条了就完成重排。返回 true 表示处理了 */
function navResetPending() {
  if (!navResetFn) return false;
  if (histN() === 0) navResetFn();
  return true;
}
