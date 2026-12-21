// 离开很久再回来时，自动换上新版网页（只在这一种情况下自动刷新）。
// 背景：部署后开着的页面一律不自动刷新，只在底部提示“网页有新内容，刷新就能用上”，用户点了才刷新（12-07 定的，见 app.js pageOutdated、
// relay/test/ui-noreload.mjs）。但手机 App / 浏览器标签一开就是好几天：12-15 一位用户的网页和安卓 App 隔夜回来还是旧前端，
// 看不到新上线的“设置 → 电脑 → 数据目录”，负责 AI 也只好告诉他“没有这个设置”。
// 规则：页面离开（切到后台 / 电脑睡眠）超过 AWAY_MS 再回来，回来后 GRACE_MS 内出现了“有新内容”的提示条（不是“必须刷新”那种也算），
// 就直接用 app.js 的 reloadKeepingPlace 刷新（没发的字、滚动位置照样带过去）。用户正在输入框里打字、或者点过“稍后”的不刷新。
// 正在看的页面（一直在前台、没睡眠）照旧只提示不刷新。
(function () {
  'use strict';
  const AWAY_MS = 30 * 60_000;
  const GRACE_MS = 2 * 60_000;
  const BEAT_MS = 30_000;

  /** 纯判断（node 单测用）：回来之后看到提示条，要不要自动刷新 */
  function shouldReload(s) {
    if (s.embed) return false; // 右侧分栏里那份交给外面
    if (!s.bar) return false; // 没有“有更新”提示
    if (s.later) return false; // 点过“稍后”
    if (!(s.resumedAt > 0) || s.now - s.resumedAt > GRACE_MS) return false; // 不是刚从“离开很久”回来
    if (s.typing) return false; // 正在打字
    return true;
  }

  const api = { shouldReload, AWAY_MS, GRACE_MS };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (typeof window === 'undefined' || typeof document === 'undefined') return;
  const embed = (() => {
    try {
      return window.top !== window;
    } catch {
      return true;
    }
  })();
  // 全局名在 embed 判断之前就挂上：pagecheck.js 靠它判断 autoreload.js 加载上了没有。
  // 以前分栏里那份（iframe）先 return 了，没有 AwenAutoReload，pagecheck 当成“脚本没加载上”，
  // 分栏里自动刷新一次后一直显示“网页没加载完整”，点刷新也还在（2026-12-15）。
  window.AwenAutoReload = { ...api, embed };
  if (embed) return;

  let hiddenAt = document.visibilityState === 'hidden' ? Date.now() : 0;
  let lastBeat = Date.now();
  let resumedAt = 0;

  const typing = () => {
    const el = document.activeElement;
    return !!el && (el.tagName === 'TEXTAREA' || (el.tagName === 'INPUT' && /^(text|search|url|email|password|)$/i.test(el.type || ''))) && !!el.value;
  };
  const laterClicked = (bar) => !bar || !bar.isConnected; // “稍后”会把提示条删掉
  const check = () => {
    const bar = document.getElementById('reload-bar');
    const s = { embed, bar: !!bar && !laterClicked(bar), later: false, resumedAt, now: Date.now(), typing: typing() };
    if (!shouldReload(s)) return;
    resumedAt = 0;
    console.log('[autoreload] 离开很久回来、网页有新版本：自动刷新');
    if (typeof window.reloadKeepingPlace === 'function') window.reloadKeepingPlace();
    else location.reload();
  };
  const resumed = () => {
    resumedAt = Date.now();
    check(); // 提示条可能已经在了；还没有的话等重连后服务器说版本对不上时出现（下面的观察者）
  };

  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') hiddenAt = Date.now();
    else {
      const away = hiddenAt ? Date.now() - hiddenAt : 0;
      hiddenAt = 0;
      if (away >= AWAY_MS) resumed();
    }
  });
  // 电脑合盖睡眠时页面可能一直是“可见”的：心跳隔了很久说明睡过
  setInterval(() => {
    const now = Date.now();
    if (now - lastBeat >= AWAY_MS && document.visibilityState === 'visible') resumed();
    lastBeat = now;
  }, BEAT_MS);
  // 提示条在回来之后才出现（重连后才知道版本对不上）
  new MutationObserver(() => {
    if (resumedAt) check();
  }).observe(document.body, { childList: true });

  Object.assign(window.AwenAutoReload, { resumed, check });
})();
