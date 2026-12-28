'use strict';
// 告诉 relay 你此刻的状态（relay/src/userhere.ts）：Awen 据此判断要不要再在聊天里找你，只交事实、不定规则。
// 265 号事项起报“正开着哪个事项”（taskId），12-18 起同一条消息里多报 st：
//  - page：在哪一页、哪一个（Awen 聊天 / 事项 / 工人会话 / 设置……）
//  - front：页面在不在前台；app：安卓 App 切到后台 / 锁屏（原生层发 errand-app-state，见 android-app MainActivity）
//  - device：安卓 App / 桌面 App / 手机网页 / 电脑网页
//  - typing：在哪个输入框里打字、还没发出去（只报是哪个框，不报内容）
//  - ago：离最后一次操作（点、按键、滚动）多少毫秒
// 流量：状态变了才发（两次之间至少隔 1.5 秒，切后台 / 锁屏立即发），开着的每分钟补报一次；后台不补报。app.js 不用改。
(function () {
  /* global S, route, taskOfSession, wsSend */
  let sentWs = null;
  let sentKey;
  let sentAt = 0;
  let timer = null;
  /** 多久没动算人走开了：电脑锁屏 / 屏保时页面常常还算“前台” */
  const IDLE_MS = 5 * 60_000;
  /** 前台每隔多久补报一次（relay 3 分钟没收到就不算开着） */
  const REFRESH_MS = 60_000;
  /** 两次上报之间最少隔多久（打字、切页面很频繁） */
  const GAP_MS = 1500;
  /** 输入框里有没发的字、但多久没按键就不算“正在打字” */
  const TYPING_MS = 2 * 60_000;
  let lastInput = Date.now();
  /** 安卓 App 原生层报的：foreground / background / locked（旧 App 没有，为 null） */
  let appState = null;
  /** 最近一次在哪个输入框里打字 */
  let typedEl = null;
  let typedAt = 0;

  const idle = () => Date.now() - lastInput > IDLE_MS;
  for (const ev of ['pointerdown', 'keydown', 'touchstart', 'wheel', 'scroll'])
    document.addEventListener(ev, () => {
      const was = idle();
      lastInput = Date.now();
      if (was) sync();
    }, { passive: true, capture: true });
  document.addEventListener('input', (e) => {
    typedEl = e.target;
    typedAt = Date.now();
    lastInput = typedAt;
    sync();
  }, { passive: true, capture: true });
  document.addEventListener('focusout', () => setTimeout(sync, 0), { capture: true });

  function device() {
    const ua = typeof navigator !== 'undefined' ? navigator.userAgent || '' : '';
    if (window.ErrandAndroid?.isApp || /ErrandAndroid\//.test(ua)) return 'android-app';
    if (window.ErrandIOS?.isApp || /ErrandIOS\//.test(ua)) return 'ios-app';
    if (window.errandDesktop?.isDesktopApp) return 'desktop-app';
    return /Mobile|Android|iPhone|iPad/.test(ua) ? 'mobile-web' : 'web';
  }

  const front = () => document.visibilityState === 'visible' && appState !== 'background' && appState !== 'locked';

  /** 在哪一页、哪一个 */
  function page() {
    try {
      const r = route();
      if (r.name === 'sup' || (r.name === 'home' && isSupView())) return { name: 'chat' }; // 首页 #/ 就是 Awen 聊天
      if (r.name === 'task') return { name: 'task', id: r.id || undefined };
      if (r.name === 'session' || r.name === 'diff' || r.name === 'files' || r.name === 'term')
        return { name: r.name, id: r.id || undefined, taskId: r.taskId || taskOfSession(r.id)?.id || undefined };
      if (r.name === 'memory') return { name: 'settings', sub: 'rules' };
      if (r.name === 'settings') return { name: 'settings', sub: r.sub || undefined };
      return { name: r.name, id: r.id || undefined };
    } catch {
      return { name: 'home' };
    }
  }

  /** 正在哪个输入框里打字（框里有没发出去的字、最近按过键、还在这个框里）；不报内容 */
  function typing(p) {
    const el = typedEl;
    if (!el || Date.now() - typedAt > TYPING_MS || document.activeElement !== el) return null;
    if (typeof el.value !== 'string' || !el.value.trim()) return null;
    const ichat = el.getAttribute?.('data-ichat-ta');
    if (ichat) return { box: 'task-reply', id: ichat, taskId: p.name === 'task' ? p.id : undefined };
    const id = el.id || '';
    if (id === 'msg') return p.name === 'chat' ? { box: 'chat' } : { box: 'session', id: p.id, taskId: p.taskId };
    if (id === 'nt-text') return { box: 'new-task' };
    if (id === 'new-text') return { box: 'new-worker' };
    if (id === 'mem-text' || /^rl-/.test(id) || el.classList?.contains('pref-in')) return { box: 'rules' };
    return { box: 'other' };
  }

  /** 现在开着的事项（单会话事项的会话页、事项页）；切到后台 / 别的页面 / 人走开了是 null */
  function current() {
    if (!front() || idle()) return null;
    try {
      const r = route();
      if (r.name === 'task') return r.id || null;
      if (r.name === 'session') return r.taskId || taskOfSession(r.id)?.id || null;
    } catch {}
    return null;
  }

  function state() {
    const p = page();
    const st = { page: p, front: front(), device: device(), typing: typing(p), idle: idle() };
    if (appState) st.app = appState;
    return st;
  }

  /** now：切后台 / 锁屏这种马上就可能停跑的，不等间隔 */
  function sync(now) {
    if (typeof S === 'undefined' || !S.ws || S.ws.readyState !== WebSocket.OPEN) return;
    const taskId = current();
    const st = state();
    const key = JSON.stringify([taskId, st]);
    const t = Date.now();
    const changed = S.ws !== sentWs || key !== sentKey;
    if (!changed && !(st.front && t - sentAt >= REFRESH_MS)) return;
    if (!now && changed && S.ws === sentWs && t - sentAt < GAP_MS) {
      if (!timer) timer = setTimeout(() => { timer = null; sync(); }, GAP_MS - (t - sentAt));
      return;
    }
    if (wsSend({ t: 'task_presence', taskId, st: { ...st, ago: Math.max(0, t - lastInput) } })) {
      sentWs = S.ws;
      sentKey = key;
      sentAt = t;
    }
  }

  window.addEventListener('hashchange', () => setTimeout(sync, 0));
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') lastInput = Date.now();
    sync(true);
  });
  window.addEventListener('pagehide', () => sync(true));
  // 安卓 App 原生层：切到后台 / 锁屏 / 回到前台（android-app MainActivity.sendAppState）
  window.addEventListener('errand-app-state', (e) => {
    const s = e?.detail?.state;
    if (s !== 'foreground' && s !== 'background' && s !== 'locked') return;
    appState = s;
    if (s === 'foreground') lastInput = Date.now();
    sync(true);
  });
  if (window.__errandAppState) appState = window.__errandAppState;
  setInterval(sync, 2000); // 重连、事项列表刚到、输入框发完清空时补报；变了才发，前台每分钟补报一次
  window.AwenTaskHere = { current, sync, state };
})();
