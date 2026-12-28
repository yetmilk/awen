'use strict';

// ============ 右侧分栏：事项和工人不整页跳转（方案 D） ============
// 主区（#view）一直是你在看的那一页（秘书、全部事项……），事项和属于事项的工人会话在右侧分栏里打开，
// 分栏顶上一排标签在「负责 AI / 各个工人」之间切换。秘书聊天的事项卡片、左栏的事项 / 工人行、
// 工人卡片、“回到事项”、推送进来……都只是打开或切换这个分栏，主区不重画：滚动位置和输入草稿都还在。
// 只在电脑布局（宽屏 ≥1100，isDesk）上用；手机网页暂时照旧整页切换（窗口变窄时分栏里那页换成整页，变宽时反过来）。
// 样式里也写了窄屏的样子（盖在主区上的一整屏），以后手机要用只需放开 panelOn 的 isDesk 条件、改相应的 UI 测试。
//
// 地址：#<主区>~<分栏>，例如 #/~/t/<事项 id>、#/tasks~/s/<会话 id>。route() 只看 ~ 前面（主区），
// 分栏看 ~ 后面。别处照旧写 #/t/<id>、#/s/<id> 的链接和 go()，onLocation 里换成“当前主区 ~ 它”。
//
// 分栏里是同一个网页再开一份（<iframe src="/?embed=1#/t/<id>">，同源，用同一个登录）：现有的事项页、
// 工人会话页原样能用（它们大量用 #msg、#timeline 这类全局 id，和秘书聊天放不进同一个页面）。
// 嵌在里面的那份（EMBED）：不显示左栏 / 右栏 / 横幅 / 标签栏，不做推送和安卓接入；自己不记历史，
// 每次跳转告诉外面（awenPanelNav），返回键 / 后退都由外面的历史管。
//
// 本文件在 app.js 之前加载：这里只有声明，用到 app.js 的东西（S、go、taskOfSession……）都在调用时才取。

const EMBED = (() => {
  try {
    return window.parent !== window && new URLSearchParams(location.search).has('embed');
  } catch {
    return false;
  }
})();
if (EMBED) document.documentElement.classList.add('embed');

/** 地址里 ~ 前面的主区部分（没有就是首页） */
function hashBase(h) {
  const i = (h ?? '').indexOf('~');
  const b = i < 0 ? h : h.slice(0, i);
  return b && b !== '#' ? b : '#/';
}
/** 地址里 ~ 后面的分栏部分（#/t/<id> 这样），没开分栏是 null */
function hashPanel(h) {
  const i = (h ?? '').indexOf('~');
  return i < 0 ? null : '#' + h.slice(i + 1);
}

/** 这个地址能不能放进分栏：事项页（不含新建），属于某个事项的工人会话（含手机上它的改动 / 文件 / 终端页） */
function panelable(h) {
  const p = String(h ?? '').replace(/^#/, '').split('/').filter(Boolean);
  if (p[0] === 't') return !!p[1] && p[1] !== 'new';
  if (p[0] === 's') return !!p[1] && !!taskOfSession(p[1]);
  return false;
}

/** 分栏里面点开的会话、新建会话（事项菜单里“在这里开会话”）：留在分栏里，不管它属不属于事项 */
function keepInPanel(h) {
  return panelable(h) || /^#\/(s|new)(\/|$)/.test(String(h ?? ''));
}

/** 可以留在主区、上面再开分栏的页面；别的（新建会话、添加电脑……）开分栏时主区换回秘书 */
const PANEL_BASES = ['', 'sup', 'tasks', 'needs', 'todo', 'w', 'p', 'settings'];

/** 分栏开着时还留着它的主区：只有 Awen 聊天（并排对照就是“左边聊 Awen、右边看事项”）；
 *  切去待你处理 / 待办 / 收件箱 / 全部事项时分栏自动收起（2026-12-22 方案 A） */
const PANEL_KEEP_BASES = ['', 'sup'];

/** 电脑上点事项默认在主区整页打开（不自动开分栏）；分栏只在点了「并排对照」后开 */
const PANEL_DEFAULT_MAIN = true;

/** 只在电脑（宽屏，isDesk）上开分栏；手机网页照旧整页切换（见文件头） */
function panelOn() {
  return !EMBED && !!S.token && isDesk();
}
/** 现在分栏里开着的地址（#/t/<id>、#/s/<id>…），没开是 null */
function panelCur() {
  return panelOn() ? hashPanel(curHash()) : null;
}

/** 分栏里现在是哪个事项 / 哪个会话（左栏高亮用） */
function panelFocus() {
  const p = panelCur();
  if (!p) return null;
  const parts = p.slice(1).split('/').filter(Boolean);
  if (parts[0] === 't') return { taskId: decodeURIComponent(parts[1] ?? ''), sessionId: null };
  return { taskId: taskOfSession(parts[1])?.id ?? null, sessionId: parts[1] };
}

/**
 * 地址变成了一个“能进分栏”的页面（点了 #/t/<id> 的链接、go('#/s/<id>')、推送）：换成“当前主区 ~ 它”。
 * 返回 true 表示换过了（用 replaceState，不多一条历史）。
 */
function panelNormalize() {
  if (!panelOn()) return false;
  const h = curHash();
  const to = panelTarget(h);
  if (to === h) return false;
  history.replaceState(history.state, '', to);
  return true;
}

/**
 * go() 的目标是能进分栏的页面：分栏已经开着（并排对照中）就在分栏里换，换成“当前主区 ~ 它”（不先压一条原样的历史）。
 * 2026-12-22 方案 A：没开分栏时点事项默认在主区整页打开，要并排时点事项页顶栏的「并排对照」（homecalm.js）。
 */
function panelTarget(hash) {
  if (!panelOn() || String(hash).includes('~') || !panelable(hash) || !hashPanel(curHash())) return hash;
  let base = hashBase(S.shownHash || '#/');
  if (!PANEL_BASES.includes(base.slice(2).split('/')[0])) base = '#/';
  return base + '~' + String(hash).slice(1);
}

/**
 * 分栏开着时 go() 到另一个同级主区（左栏点 Awen / 待你处理 / 待办……）：主区换过去、分栏留着。
 * 返回历史要重排成的那串（navReset）：“首页 →（主区）→ 主区 ~ 分栏”，关分栏就退回新主区，不回原来那个主区。
 * 不适用返回 null。
 */
function panelKeepChain(hash) {
  if (!panelOn()) return null;
  const p = hashPanel(curHash());
  hash = String(hash ?? '');
  if (!p || hash.includes('~')) return null;
  const base = hashBase(hash);
  const parts = base.slice(2).split('/');
  if (parts.length > 1 || !PANEL_KEEP_BASES.includes(parts[0])) return null;
  if (base === hashBase(curHash())) return null; // 点的就是现在这个主区：不动
  const head = base === '#/' || base === '#/sup' ? [] : ['#/'];
  return [...head, base, base + '~' + p.slice(1)];
}

/** 只是分栏变了（主区还是同一页）：不重画主区，只同步分栏和左栏。返回 true 表示已处理 */
function panelOnlyChange() {
  if (!panelOn() || !S.shownHash) return false;
  if (hashBase(curHash()) !== hashBase(S.shownHash)) return false;
  S.prevHash = S.shownHash;
  S.shownHash = S.navHash = curHash();
  syncBackGuard();
  renderShell();
  return true;
}

/**
 * 工人会话页整页打开着、数据到了才知道它属于某个事项（刷新、推送刚进来时）：改成在分栏里打开。
 * renderShell 里调用。
 */
function panelAdopt() {
  // 2026-12-22 方案 A：事项默认在主区整页看，不再自动挪进分栏
  if (PANEL_DEFAULT_MAIN || !panelOn() || curHash().includes('~')) return;
  const h = curHash();
  if (!panelable(h)) return;
  history.replaceState({ ...histState(histN()), ps: histN() }, '', '#/~' + h.slice(1)); // 分栏从这一条开始开着
  onLocation('none');
}

/** 窗口变窄（不再是电脑布局）时分栏开着：把分栏里那页换成整页打开 */
function panelDrop() {
  if (EMBED || isDesk() || !curHash().includes('~')) return;
  history.replaceState(history.state, '', hashPanel(curHash()) ?? '#/');
  onLocation('none');
}

/** 第一次加载时地址就是事项页（推送、收藏）：直接换成“秘书 ~ 事项” */
function panelBoot() {
  // 这时 app.js 的 isDesk 还没定义：直接看窗口宽度（和 DESK_MQ 一样）
  if (PANEL_DEFAULT_MAIN || EMBED || !S.token || !matchMedia('(min-width: 1100px)').matches || location.hash.includes('~')) return;
  const p = location.hash.replace(/^#/, '').split('/').filter(Boolean);
  if (p[0] === 't' && p[1] && p[1] !== 'new') history.replaceState(history.state, '', '#/~' + location.hash.slice(1));
}

// ---------- 外面（主页面）：分栏的样子 ----------

/**
 * 历史记录里记下“分栏是从第几条开始开着的”（state.ps）：关掉时退回它前面那条，中间在分栏里切过的标签一起退掉。
 * go() 压新记录时调：目标开着分栏、当前也开着 → 沿用当前的 ps；当前没开 → 就是这一条（n）。
 */
function panelStart(hash, n) {
  if (EMBED || !String(hash).includes('~')) return undefined;
  const cur = history.state;
  // 打开前就在这个主区（Awen 聊天）：关掉退回那条。从别处来的（事项整页点「并排对照」）：-1，关掉不退回那个整页，直接换成主区（panelClose）
  if (!curHash().includes('~')) return hashBase(curHash()) === hashBase(hash) ? n : -1;
  // 当前开着分栏、却不知道从哪条开始的（极少见）：当作从第一条开始，关掉时整串退掉，不会退回之前开过的事项
  return cur?.d === PAGE_DOC && typeof cur.ps === 'number' ? cur.ps : 0;
}

/** 这次加载时第一条记录的 state：地址里开着分栏（刷新、推送直接打开）就记下分栏从第 0 条开始（ps: 0） */
function panelInitState(st) {
  return !EMBED && location.hash.includes('~') ? { ...st, ps: st.n } : st;
}

function panelSync() {
  const box = document.getElementById('tpanel');
  if (!box || EMBED) return;
  const p = panelCur();
  const was = document.body.classList.contains('has-panel');
  document.body.classList.toggle('has-panel', !!p);
  if (!p) return;
  if (!was) {
    if (!REDUCE_MOTION.matches)
      box.animate(
        isDesk() ? [{ opacity: 0 }, { opacity: 1 }] : [{ transform: 'translateX(100%)' }, { transform: 'none' }], // 电脑上只淡入，不横移
        { duration: isDesk() ? 180 : 220, easing: 'cubic-bezier(.2,.8,.2,1)' },
      );
  }
  document.body.classList.toggle('tp-wide', storage.get('rc_tp_wide') === '1');
  panelHead(box, p);
  const f = box.querySelector('iframe');
  if (f.__want === p) return void (!was && f.__ready && f.contentWindow.AwenSplit?.refresh()); // 重新打开、还是那一页：接上整页里改过的
  f.__want = p;
  const w = f.__ready ? f.contentWindow : null;
  if (w && typeof w.awenEmbedGo === 'function') w.awenEmbedGo(p);
  else if (!f.__loading) {
    f.__loading = true;
    f.onload = () => {
      f.__loading = false;
      f.__ready = true;
      // 加载期间又换过：补跳一次
      try {
        if (f.contentWindow.location.hash !== f.__want) f.contentWindow.awenEmbedGo?.(f.__want);
      } catch {}
    };
    f.src = '/?embed=1' + p;
  }
}

/** 分栏顶部：标题、标签（负责 AI / 各个工人）、拉宽、关闭 */
function panelHead(box, p) {
  const head = box.querySelector('.tp-head');
  const parts = p.slice(1).split('/').filter(Boolean);
  const sid = parts[0] === 's' ? parts[1] : null;
  const t = sid ? taskOfSession(sid) : S.tasks.find((x) => x.id === decodeURIComponent(parts[1] ?? ''));
  const title = t?.title ?? (sid ? shortTitle(S.sessions.get(sid)?.title ?? '事项') : parts[0] === 'new' ? '新会话' : '事项');
  let tabs = '';
  if (t && !t.direct) {
    const ss = taskSessions(t).filter((s) => !s.archivedAt || s.id === sid);
    tabs = `<a class="tp-tab${sid ? '' : ' on'}" href="#/t/${encodeURIComponent(t.id)}"${sid ? '' : ' aria-current="page"'}>${t.leadId ? roleTag('lead') : '<span>事项</span>'}</a>` +
      ss
        .map((s) => `<a class="tp-tab${s.id === sid ? ' on' : ''}" href="#/s/${esc(s.id)}"${s.id === sid ? ' aria-current="page"' : ''} title="${esc(s.title ?? '')}"><span class="sdot st-${sessStatus(s)}"></span><span class="tp-tab-t">${esc(shortTitle(s.title))}</span></a>`)
        .join('');
  }
  const wide = document.body.classList.contains('tp-wide');
  const html = `<div class="tp-top">
      <button class="icon-btn tp-x-l narrow-only" data-tp="close" aria-label="关闭，回到原来的页面">${ic('back')}</button>
      <div class="tp-title" title="${esc(title)}">${esc(title)}</div>
      ${window.AwenSplit?.btn() ?? ''}
      <button class="icon-btn wide-only" data-tp="wide" aria-label="${wide ? '变窄' : '变宽'}" title="${wide ? '变窄' : '变宽'}"><span class="tp-x" aria-hidden="true">${wide ? '⇥' : '⇤'}</span></button>
      <button class="icon-btn wide-only" data-tp="close" aria-label="关闭，回到 Awen 聊天" title="关闭，回到 Awen 聊天（Esc）"><span class="tp-x" aria-hidden="true">×</span></button>
    </div>${tabs ? `<nav class="tp-tabs" aria-label="事项和会话">${tabs}</nav>` : ''}`;
  if (head.__html === html) return;
  head.innerHTML = head.__html = html;
  head.querySelector('.tp-tab.on')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
}

/**
 * 关掉分栏：退回打开它之前的那条历史（在分栏里切过的标签、事项一起退掉）；从事项整页切进来的回主区那页（Awen 聊天）。
 * 从推送 / 刷新直接打开的（分栏从第 0 条就开着，或不知道从哪条开始）：退回第 0 条换成主区，
 * 中间切过的事项全部丢掉——点一次 × 就关干净，不会冒出刷新前开着的那个事项。
 */
function panelClose() {
  if (!panelCur()) return;
  const n = histN();
  const ps = history.state?.d === PAGE_DOC ? history.state.ps : undefined;
  if (typeof ps === 'number' && ps > 0 && n >= ps) return history.go(-(n - ps + 1));
  const base = hashBase(curHash());
  if (n > 0) return navReset([base], 'none');
  history.replaceState(histState(0), '', base);
  onLocation('none');
}

function panelBind() {
  const box = document.getElementById('tpanel');
  if (!box || EMBED || box.__bound) return;
  box.__bound = true;
  box.addEventListener('click', (e) => {
    const b = e.target.closest('[data-tp]');
    if (!b) return;
    if (b.dataset.tp === 'close') panelClose();
    else if (b.dataset.tp === 'full') AwenSplit.full(); // 切回这个事项的整页（splitview.js）
    else if (b.dataset.tp === 'wide') {
      if (typeof splitReset === 'function') splitReset('tp'); // 拖过的宽度清掉，按“变宽 / 变窄”来
      storage.set('rc_tp_wide', document.body.classList.contains('tp-wide') ? null : '1');
      panelSync();
    }
  });
  // 电脑上 Esc 关分栏（焦点在主区、没有弹层时；分栏里按 Esc 由里面那份转过来）
  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape' || !panelCur() || e.defaultPrevented) return;
    if (document.querySelector('dialog[open]') || /^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement?.tagName ?? '')) return;
    panelClose();
  });
}

// 嵌在分栏里的那份点了链接：告诉外面（外面记历史、同步地址和标签）
window.awenPanelNav = (h, replace) => {
  if (EMBED || !panelOn()) return;
  const f = document.querySelector('#tpanel iframe');
  if (!keepInPanel(h)) return go(h); // 不是事项 / 会话（设置、全部事项……）：主区打开，分栏关掉
  if (f) f.__want = h;
  const full = hashBase(curHash()) + '~' + h.slice(1);
  if (full !== curHash()) go(full, { replace, anim: 'none' });
};
window.awenPanelBack = () => goBack();
window.awenPanelClose = () => panelClose();

// ---------- 里面（分栏里那份） ----------

/** 里面的 go()：能在分栏里的就原地换（不记历史，告诉外面）；别的交给外面主区。返回 true 表示处理了 */
function embedGo(hash, replace) {
  if (!EMBED) return false;
  try {
    const P = window.parent;
    if (!P.keepInPanel(hash)) {
      P.go(hash);
      return true;
    }
    if (hash !== curHash()) {
      history.replaceState(histState(0), '', hash);
      onLocation('none');
    }
    P.awenPanelNav(hash, replace);
  } catch {
    location.hash = hash;
  }
  return true;
}
/** 外面切标签 / 后退时让里面换页 */
window.awenEmbedGo = (h) => {
  if (!EMBED || !h || h === curHash()) return;
  history.replaceState(histState(0), '', h);
  onLocation('none');
};
if (EMBED) {
  // 里面按 Esc（没在打字、没有弹层）：关分栏
  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape' || e.defaultPrevented) return;
    if (document.querySelector('dialog[open]') || /^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement?.tagName ?? '')) return;
    try {
      window.parent.awenPanelClose();
    } catch {}
  });
}
