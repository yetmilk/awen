'use strict';

// ============ 登录态同步：首页（外层）、右侧分栏（iframe）、同一浏览器里的别的标签页 ============
// 令牌存在 localStorage 的 rc_token 里，页面打开时读进内存（S.token）。以前的问题（2026-12-20）：
// 首页靠内存里的令牌一直聊着，rc_token 被别的标签页清掉 / 换掉了它不知道；分栏每次打开现读 localStorage，
// 读不到就跳登录页 —— 出现“首页还能发消息、点进事项却要登录”的割裂。现在：
// - 分栏不自己读 localStorage，跟外层用同一个令牌（startToken）；分栏里遇到 401 交给外层判断（lost）；
// - 外层监听 rc_token 的变化（storage 事件，切回前台时再对一次）：同一个令牌被退出 → 跟着退出；
//   换成了别的令牌（别处重新登录、改了密码）→ 换上新令牌；被清掉但自己的令牌其实还有效 → 写回去；
// - 退出登录时只在 rc_token 还是自己那个时才清（老标签页 401 不会把别的标签页刚登的新令牌清掉）。
// 本文件在 panel.js 之后、app.js 之前加载；用到 app.js 的东西（S、logout、signedIn、api）都在调用时才取。

const AwenAuth = (() => {
  const KEY = 'rc_token';
  const read = () => {
    try {
      return localStorage.getItem(KEY);
    } catch {
      return null;
    }
  };
  const write = (v) => {
    try {
      v ? localStorage.setItem(KEY, v) : localStorage.removeItem(KEY);
    } catch {}
  };
  /** 外层（分栏里那份才有）的 AwenAuth */
  const outer = () => {
    try {
      return EMBED && window.parent !== window ? window.parent.AwenAuth ?? null : null;
    } catch {
      return null;
    }
  };

  /** 外层：分栏里那份重新加载（换了令牌，它内存里还是旧的） */
  function reloadPanel() {
    try {
      document.querySelector('#tpanel iframe[src]')?.contentWindow?.location.reload();
    } catch {}
  }

  /** 外层：rc_token 和内存里的对不上时，按情况对齐。oldValue 是 storage 事件带来的变化前的值（没有就是 undefined） */
  let checking = false;
  let lastReload = 0;
  async function sync(oldValue) {
    if (EMBED || checking) return;
    const stored = read();
    const mine = S.token;
    if (stored === mine) return;
    if (stored) {
      // 别处登录了（可能是另一个账号）或改了密码：换上新令牌
      checking = true;
      try {
        const r = await fetch('/api/me', { headers: { authorization: `Bearer ${stored}` } });
        if (read() !== stored || S.token !== mine) return; // 查的时候又变了：下一次事件再对
        if (r.ok) {
          const { account } = await r.json().catch(() => ({}));
          signedIn(stored, account ?? null);
          reloadPanel();
        } else if (r.status === 401) {
          if (mine) write(mine); // 存进去的是失效令牌：自己这个还在用，写回去（失效的话下面 api 会退出）
          else write(null);
        }
      } catch {
        /* 断网：下次再对 */
      } finally {
        checking = false;
      }
      return;
    }
    if (!mine) return;
    // rc_token 被清掉了：是自己这个令牌在别处退出 → 跟着退出；别的情况查一下自己的令牌，还有效就写回去
    if (oldValue === mine) return logout();
    checking = true;
    try {
      await api('/api/me'); // 401 时 api() 会退出登录
      if (S.token === mine && !read()) write(mine);
    } catch {
      /* 断网或已退出 */
    } finally {
      checking = false;
    }
  }

  if (!EMBED) {
    window.addEventListener('storage', (e) => {
      if (e.storageArea && e.storageArea !== window.localStorage) return;
      if (e.key !== KEY && e.key !== null) return; // key 为 null：localStorage.clear()
      void sync(e.key === KEY ? e.oldValue : undefined);
    });
    const recheck = () => document.visibilityState === 'visible' && void sync();
    document.addEventListener('visibilitychange', recheck);
    window.addEventListener('focus', recheck);
  }

  return {
    /** 页面启动时用哪个令牌：分栏里那份跟外层内存里的（外层才是你正在用的），读不到外层再用本地存的 */
    startToken(stored) {
      const o = outer();
      let t = null;
      try {
        t = o?.token() ?? null;
      } catch {}
      return t || stored;
    },
    /** 外层现在用的令牌（分栏里那份取） */
    token: () => S.token,
    /** 退出登录时能不能清本地存的令牌：还是自己这个（或本来就空）才清 */
    mayClear: (mine) => {
      const stored = read();
      return !stored || stored === mine;
    },
    /**
     * 分栏里那份要退出（401）：交给外层。外层用的也是这个令牌 → 外层退出（分栏跟着关掉）；
     * 外层已经换了新令牌 → 分栏重新加载用新的。返回 true 表示外层接手了。
     */
    embedLost(mine) {
      const o = outer();
      if (!o) return false;
      try {
        o.lost(mine);
        return true;
      } catch {
        return false;
      }
    },
    /** 外层：分栏报告令牌失效 */
    lost(t) {
      if (EMBED) return;
      setTimeout(async () => {
        if (!S.token) return;
        if (t && t === S.token) {
          // 同一个令牌：外层查一次，真失效 api() 会退出登录（分栏跟着关掉）；还有效就让分栏重新加载一次
          try {
            await api('/api/me');
          } catch {
            return;
          }
        }
        if (Date.now() - lastReload < 10000) return; // 防止分栏反复 401 来回刷新
        lastReload = Date.now();
        reloadPanel();
      });
    },
    sync,
  };
})();
window.AwenAuth = AwenAuth;
