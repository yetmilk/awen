'use strict';
// ============ 电脑：事项的全屏 ⇄ 分屏来回切 ============
// 用户 12-22：“在事项里面可以切换分屏，那也应该可以切换回全屏”。
// - 全屏：事项页顶栏右侧「并排对照」（homecalm.js）→ 分屏；分屏：分栏顶栏右侧「切回全屏」（panel.js 的 panelHead 调 btn()）→ 回到这个事项的整页。
//   两个按钮都在右上角。分栏的 × 和 Esc 是另一回事：离开这个事项，回 Awen 聊天（panelClose）。
// - 分栏里是另开的一份网页（iframe），两份各有各的内存。来回切时要接上的：
//   没发的字、附件、引用、发送中的消息：两份直接用同一个对象（share）；看到哪、已加载的对话：切之前记一份（leave），另一份画之前 / 画之后接过去（seed / land）。
//   滚动位置按消息锚点恢复（scrollkeep.js）：两边宽度不同，同一条消息的像素位置不一样。
// 浏览器前进 / 后退、×、Esc 也走 onLocation，同样接得上。
// 本文件在 app.js 之前加载：S、route 这些都在调用时才取。
(function () {
  /* global S, LocalSends:writable, EMBED, route, ic, ICONS, hashPanel, panelCur, navReset, isNearBottom, taskOfSession, AwenScroll, attBusy, awenSupRead, renderTray, render */

  /** 交接的那一份（只存在外面那份网页上）：{ embed: 谁留下的, key, bottom, tok, events, at } */
  let bag = null;
  /** Awen 聊天看到哪（全屏、分屏时宽度不同，也按消息定位）：{ box, bottom, tok } */
  let chat = null;
  const chatBox = () => document.querySelector('#sup-chat #timeline');
  const outer = () => (EMBED ? window.parent.AwenSplit : api);
  const inner = () => {
    try {
      return document.querySelector('#tpanel iframe')?.contentWindow?.AwenSplit ?? null;
    } catch {
      return null;
    }
  };

  function btn() {
    ICONS.full ??= '<path d="M15 3h6v6"/><path d="M9 21H3v-6"/><path d="m21 3-7 7"/><path d="m3 21 7-7"/>';
    return `<button class="small-btn ghost tp-full" data-tp="full" title="收起左边的聊天，整页看这个事项">${ic('full')}切回全屏</button>`;
  }

  /** 分屏 → 这个事项的整页。历史排成“首页 → 事项”：返回照旧回 Awen，来回切多少次也不叠 */
  function full() {
    const p = panelCur();
    if (!p) return;
    const t = p.startsWith('#/s/') ? taskOfSession(p.split('/')[2]) : null;
    navReset(['#/', t?.direct ? `#/t/${encodeURIComponent(t.id)}` : p], 'swap'); // 地址和从左栏点进来的一样
  }

  // ---------- 接上 ----------

  const state = () => ({ drafts: S.drafts, attach: S.attach, localMedia: S.localMedia, sends: LocalSends, quotes: window.AwenQuote?.pending() });
  /** 另一份网页的 window（没有 / 还没加载好是 null） */
  function other() {
    try {
      const w = EMBED ? window.parent : document.querySelector('#tpanel iframe')?.contentWindow;
      return w?.queuePutBack ? w : null;
    } catch {
      return null;
    }
  }
  /** 事项现在显示在哪一份里：分栏开着是里面那份，否则是外面那份 */
  function shown() {
    const D = EMBED ? window.parent.document : document;
    return D.body.classList.contains('has-panel') === EMBED ? window : other() ?? window;
  }

  /** 分栏里那份：草稿、附件、引用、发送中的消息直接用外面那份的 */
  function share() {
    const P = outer()?.state();
    if (!P || S.drafts === P.drafts) return;
    S.drafts = P.drafts;
    S.attach = P.attach;
    S.localMedia = P.localMedia;
    LocalSends = P.sends;
    if (P.quotes) window.AwenQuote?.pending(P.quotes);
    attSeq += 1e6; // eslint-disable-line no-undef -- 两份各自编号，放进同一个附件条不能撞
  }

  const keyOf = (r) => (r?.name === 'session' ? r.id : r?.name === 'task' ? 't:' + r.id : null);
  const boxOf = (r) => document.querySelector(r?.name === 'session' ? '#timeline' : '.page');

  /** 记下现在看到哪 */
  function mark() {
    const r = S.shownRoute;
    const key = keyOf(r);
    const box = key && boxOf(r);
    if (!box?.clientHeight || box.querySelector('.tl-loading')) return null; // 还没画出来 / 已经收起：量不到
    return {
      embed: EMBED, key, at: Date.now(), bottom: isNearBottom(box), tok: AwenScroll.save(box),
      events: r.name === 'session' ? S.events.get(key) : null,
    };
  }

  /** onLocation 换页前调（外面那份）：全屏变分屏记主区的，分屏收起记分栏里的；Awen 聊天每次离开、变宽窄都记 */
  function leave() {
    if (EMBED) return;
    const c = chatBox();
    if (c?.clientHeight) chat = { box: c, bottom: isNearBottom(c), tok: AwenScroll.save(c) };
    const was = hashPanel(S.shownHash);
    const now = panelCur();
    if (!was === !now) return;
    bag = null;
    try {
      bag = (was ? inner()?.mark() : mark()) ?? null;
    } catch {} // 分栏还没加载完就切走：没什么可接的，照常换页
  }

  /** 该我接的那一份（别人留下的、刚留下的） */
  function mine() {
    const b = outer()?.bag;
    return b && b.embed !== EMBED && Date.now() - b.at < 15_000 ? b : null;
  }

  /** render() 开头调：画之前把已经加载的对话接过来，不用等重新加载 */
  function seed() {
    if (EMBED) share();
    const b = mine();
    if (!b || b.seeded) return;
    b.seeded = true;
    if (b.key.startsWith('t:')) return;
    const src = b.events;
    if (!src?.length || src.loaded === false) return;
    const cur = S.events.get(b.key) ?? [];
    const last = src[src.length - 1].seq;
    const list = Object.assign([...src, ...cur.filter((e) => e.seq > last)], { loaded: true, more: src.more, synced: false, solid: src.synced === false ? src.solid : last }); // 两段之间可能缺几条：画完 subscribe 会补齐
    S.events.set(b.key, list);
  }

  /** Awen 聊天回到刚才看的那条 */
  function landChat() {
    const c = chat && chatBox();
    if (!c?.clientHeight || c.querySelector('.tl-loading')) return;
    const { box, bottom, tok } = chat;
    chat = null;
    if (box !== c && awenSupRead.took()) return; // 重新打开、有新消息：已经滚到新消息那儿了
    window.AwenQuote?.decorate();
    if (bottom) c.scrollTop = c.scrollHeight;
    else AwenScroll.restore(tok, c);
    c.dispatchEvent(new Event('scroll'));
  }

  /** 画完后调（renderShell）：滚到刚才看的那条 */
  function land() {
    if (!EMBED) landChat();
    const b = mine();
    if (!b) return;
    const r = S.shownRoute;
    const box = keyOf(r) === b.key ? boxOf(r) : null;
    if (!box?.clientHeight || box.querySelector('.tl-loading')) return; // 还没画出来：下次再接
    outer().bag = null;
    if (r.name === 'session') {
      // 引用条、消息下面的操作栏本来下一帧才补上，会把内容顶下去一截：先补好再定位
      window.AwenQuote?.paint();
      window.AwenQuote?.decorate();
    }
    if (b.bottom) box.scrollTop = box.scrollHeight;
    else AwenScroll.restore(b.tok, box);
    box.dispatchEvent(new Event('scroll')); // 马上让会话页知道不在底部，免得它接着贴底（和 taskread.js 的 jump 一样）
    if (r.name === 'session') trayTick();
  }

  /** 切的时候附件还在传：进度由原来那份网页更新，这边定时照着画，传完为止 */
  let tick = null;
  function trayTick() {
    clearInterval(tick);
    if (!attBusy()) return;
    tick = setInterval(() => {
      if (!attBusy()) clearInterval(tick);
      renderTray();
    }, 500);
  }

  /** 分栏重新打开、里面还停在同一页：重画一遍（草稿、对话可能在整页里变过） */
  const refresh = () => render();

  const api = {
    btn, full, state, other, shown, mark, leave, seed, land, refresh,
    get bag() { return bag; },
    set bag(v) { bag = v; },
  };
  window.AwenSplit = api;
})();
