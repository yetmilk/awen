'use strict';

// ============ 换页动画的方向和手感（手机） ============
// 用户 12-19：设置里页面跳转很突兀。这里管三件事，app.js 的 onLocation / navRender 只调用：
// 1. 方向：先看历史记录往前还是往后走了（返回键、手势、左上返回），走不出来再按页面层级比；
//    设置的层级按设置树一级级往上数（以前所有设置子页都算同一层，子页之间返回会按“前进”播）。
// 2. 从抽屉点进去、在 Awen 和全部事项之间切换：不滑动，只淡入（抽屉自己在往左收，再叠一个滑动就乱了）。
// 3. 顶栏不跟着整页滑：换页时给顶栏单独起名，View Transitions 把它原地淡入淡出，只有内容推入推出。
// 4. 电脑上所有换页（点左栏、进出事项、进出分屏、浏览器前进后退）都不滑，只淡入内容（navFlat）。
// 本文件在 app.js 之前加载：用到的 DEPTH、PAGE_DOC、route、settingsParent、isDesk 都在调用时才取。

/** 一个设置地址（#/settings/xxx/yyy）在设置树里第几层：设置首页 1，往下每一级 +1 */
function navSettingsDepth(sub, id) {
  if (!sub) return 1;
  let h = settingsParent(sub, id);
  let d = 2;
  for (let i = 0; i < 6 && h !== '#/settings'; i++) {
    const p = h.replace(/^#\/settings\/?/, '').split('/');
    h = settingsParent(p[0], decodeURIComponent(p[1] ?? ''));
    d++;
  }
  return d;
}

/** 页面层级：主入口 0，事项 / 设置首页 1……设置按设置树算 */
function navDepth(r) {
  if (!r) return 0;
  if (r.name === 'settings') return navSettingsDepth(r.sub, r.id);
  if (r.name === 'memory' || r.name === 'prefs') return navSettingsDepth('memory', '');
  return DEPTH[r.name] ?? 0;
}

/** 这次加载的页面自己记的第几条历史（别的页面留下的记录不算） */
const navHistN = () => (history.state && history.state.d === PAGE_DOC ? (history.state.n ?? 0) : null);
let navLastN = null;

/** 换页方向：back / forward；从抽屉点进去的换成 fade */
function navDir(from, to) {
  const n = navHistN();
  const prev = navLastN;
  navLastN = n;
  if (navFromDrawer()) return 'fade';
  if (n != null && prev != null && n !== prev) return n < prev ? 'back' : 'forward';
  return navDepth(to) < navDepth(from) ? 'back' : 'forward';
}

/** 抽屉开着或刚收起（点抽屉里的链接时，收抽屉和换页同时发生） */
function navFromDrawer() {
  const d = window.AwenDrawer;
  return !!d && (d.isOpen() || d.closing?.());
}

/** 顶栏单独做动画：只在手机上，只给页面最上面那条顶栏起名（同名的两个元素会让整个动画作废） */
function navTagBar(on) {
  for (const el of document.querySelectorAll('[data-vt-bar]')) {
    el.style.viewTransitionName = '';
    delete el.dataset.vtBar;
  }
  if (!on || isDesk()) return;
  const bar = document.querySelector('#view .bar');
  if (!bar) return;
  bar.style.viewTransitionName = 'nav-bar';
  bar.dataset.vtBar = '1';
}

/** 换页动画结束时清掉顶栏的名字：只清自己这次的，被下一次换页打断时不要清掉新顶栏的 */
let navBarOwner = null;
const navBarOwn = (t) => (navBarOwner = t);
function navBarDone(t) {
  if (navBarOwner !== t) return;
  navBarOwner = null;
  navTagBar(false);
}

/** 卡片里新展开的一块：高度从 0 长出来，不是一下撑开 */
function navGrow(el) {
  if (!el || REDUCE_MOTION.matches) return;
  const h = el.offsetHeight;
  el.animate([{ height: '0px', opacity: 0, overflow: 'hidden' }, { height: h + 'px', opacity: 1, overflow: 'hidden' }], { duration: 220, easing: 'cubic-bezier(.2,.8,.2,1)' });
  setTimeout(() => el.scrollIntoView?.({ block: 'nearest', behavior: 'smooth' }), 80);
}

// ============ 同级切换：不整页推入，只让内容区轻轻淡入 ============
// 用户 12-21：点顶上“聊天 | 待你处理 | 待办/备忘录”整页从右边推进来，很突兀；所有同级 / 同页切换都按这条：
// 直接换页，内容区 180ms 淡入，顶栏和标签条原地不动（不截图、不滑动）。进出层级（进事项、进设置子页、返回）照旧滑动。

/** 首页这一层的几个平级入口：Awen 聊天、全部事项、待你处理、待办 */
const NAV_TABS = new Set(['home', 'sup', 'tasks', 'needs', 'todo', 'inbox', 'fbpool']);

/** 设置页在设置树里的上一级（memory / prefs 也是设置的子页） */
function navSetParent(r) {
  if (r.name === 'memory' || r.name === 'prefs') return settingsParent('memory');
  if (r.name === 'settings' && r.sub) return settingsParent(r.sub, r.id);
  return null;
}

/**
 * 电脑上没有“从右边推进来”这回事：左栏、顶栏一直在，换的只是中间那块。navRender 统一过这一道，方向怎么算出来的都一样。
 * 用户 12-22：以前 navSibling 按页面层级放行（≤1 才算平级），可事项打开的其实是执行会话页（session，第 2 层），
 * 于是事项和待办、设置、Awen 之间照样整页滑。
 * 电脑上把窗口拉窄（< 1100）也算电脑：用鼠标、又比手机宽的不滑；手机照旧。
 */
function navFlat(dir) {
  if (dir === 'none' || dir === 'swap') return dir;
  return isDesk() || (ENTER_SENDS && innerWidth >= 700) ? 'swap' : dir;
}

/** 两个页面是不是同级：平级入口之间、设置里同一级的分类之间、事项 / 会话 / 项目页换成另一个 */
function navSibling(from, to) {
  if (!from || !to) return false;
  if (NAV_TABS.has(from.name) && NAV_TABS.has(to.name)) return from.name !== to.name || from.id !== to.id;
  const pf = navSetParent(from);
  if (pf && pf === navSetParent(to)) return true;
  if (from.name === to.name && ['task', 'session', 'project', 'pg'].includes(from.name)) return from.id !== to.id;
  return false;
}

/** 同级切换换完页面后：顶栏、标签条不动，下面的内容淡入 */
function navSwapFade() {
  const v = document.getElementById('view');
  if (!v) return;
  const bar = v.querySelector('.bar');
  const host = bar ? bar.parentElement : v;
  const els = host === v && !bar ? [v] : [...host.children].filter((el) => !el.matches('.bar, .ask-seg, [hidden]'));
  for (const el of els) el.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 180, easing: 'ease-out' });
}
