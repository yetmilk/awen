// “我替你定的”（relay/src/mine.ts）：跟着事项走，不做每周回顾。三处入口：
//  - 验收卡上列出这件事里替你定了什么（app.js 的 pendingCard 调 cardHtml）；
//  - 结项消息下面一行（supMsgHtml 调 resultHtml）；
//  - 事项页顶上一行“我替你定的 N 件 ›”（renderSession 放 barHtml 的占位）。
// 每一条旁边有个赞：点了算你认可这一个决定，几处一起变，再点一下取消。
// 点一条就跳到会话里当时做决定的位置：问的那句、当时交的交互稿都在那儿，能直接点开；顶上那一行换成这一条，能看选项、改、回去。
(function () {
  const e = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
  const ACCEPT_PASS = '验收通过'; // relay/src/acceptgate.ts
  const $id = (id) => document.getElementById(id);
  const say = (text, kind) => typeof toast === 'function' && toast(text, kind);
  /** 事项 id -> { items, at }；换了账号清掉 */
  let cache = new Map(), who = null, gen = 0;
  const busy = new Map(), asked = new Set();
  /** 正在看的那一条：{ taskId, id, sid, back } */
  let focus = null;
  const own = () => { const id = S.me?.id; if (id && id !== who) { if (who) { gen++; cache = new Map(); busy.clear(); asked.clear(); focus = null; $id('mine-dlg')?.close(); } who = id; } return gen; };
  const itemsOf = (taskId) => cache.get(taskId)?.items ?? [];
  const itemOf = (taskId, id) => itemsOf(taskId).find((x) => x.id === id);
  const taskOf = (sid) => (typeof taskOfSession === 'function' ? taskOfSession(sid) : undefined);

  // ---------- 赞 ----------

  /** 哪几条赞过、改过（relay 推的，几处列表都照它画） */
  let liked = new Set(), changed = new Set();
  /** 点了、还没得到回复的：id -> 要变成什么 */
  const want = new Map();
  const isLiked = (id) => want.get(id) ?? liked.has(id);
  const THUMB = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M7 10v11H4a1 1 0 0 1-1-1v-9a1 1 0 0 1 1-1h3Zm0 0 4-7a3 3 0 0 1 3 3v3h5a2 2 0 0 1 2 2.3l-1.4 8a2 2 0 0 1-2 1.7H7"/></svg>';
  /** 改过主意的没有赞 */
  const likeBtn = (taskId, x) => (x.changed || changed.has(x.id) ? ''
    : `<button type="button" class="mine-like" data-mine="like" data-task="${e(taskId)}" data-id="${e(x.id)}" aria-label="赞这个决定" aria-pressed="${isLiked(x.id)}">${THUMB}</button>`);
  function paintLikes() {
    for (const b of document.querySelectorAll('.mine-like')) {
      if (changed.has(b.dataset.id)) b.remove();
      else b.setAttribute('aria-pressed', String(isLiked(b.dataset.id)));
    }
  }
  function onMarks(m) {
    liked = new Set(m?.liked);
    changed = new Set(m?.changed);
    paintLikes();
  }
  /** 点了先变，再告诉 relay；还没回来又点了的，以最后一次为准 */
  async function like(taskId, id) {
    const sending = want.has(id);
    want.set(id, !isLiked(id));
    paintLikes();
    if (sending) return;
    try {
      for (let sent; sent !== want.get(id);) await request({ t: 'mine', op: 'like', taskId, id, on: (sent = want.get(id)) }, 10000);
      liked[want.get(id) ? 'add' : 'delete'](id);
    } catch (err) { say(err?.message || '没记上，再试一次', 'err'); }
    want.delete(id);
    paintLikes();
  }

  function redraw() {
    const r = route();
    if (typeof refreshOrch === 'function') refreshOrch();
    if (r.name === 'session') updateSessionPending(S.sessions.get(r.id));
    paintBars();
  }
  function load(taskId, { since = 0, force = false } = {}) {
    const me = own(), c = cache.get(taskId);
    if (busy.has(taskId)) return busy.get(taskId); // 正在取：等同一次
    if (!force && c && c.at > since && Date.now() - c.at < 60_000) return Promise.resolve();
    const p = fetchItems(taskId, me, c);
    busy.set(taskId, p);
    return p;
  }
  async function fetchItems(taskId, me, c) {
    try {
      const items = (await request({ t: 'mine', op: 'list', taskId }, 10000))?.items ?? [];
      if (own() !== me) return;
      const changed = JSON.stringify(items) !== JSON.stringify(c?.items ?? []);
      cache.set(taskId, { items, at: Date.now() });
      if (changed) redraw();
    } catch {
      // 没取到：过一会儿再画到时再取，别连着要
      if (own() === me) cache.set(taskId, { items: c?.items ?? [], at: Date.now() - 50_000 });
    } finally { if (gen === me) busy.delete(taskId); }
  }
  /** 没有那句大白话的（老记录）：你看到了才补，等一会儿取两次 */
  function fill(taskId) {
    if (asked.has(taskId) || itemsOf(taskId).every((x) => x.did)) return;
    asked.add(taskId);
    request({ t: 'mine', op: 'open', taskId }, 10000).catch(() => {});
    for (const ms of [12_000, 35_000]) setTimeout(() => load(taskId, { force: true }), ms);
  }

  // ---------- 三处入口 ----------

  const didOf = (x) => x.did ?? (x.pick ? `按「${x.pick}」办` : x.question);
  const goRow = (taskId, x, tag) => {
    const sub = x.changed ? (x.changedTo ? '你改成：' + x.changedTo : '你改过了') : x.why ?? x.basis;
    return `<div class="mine-r"><button type="button" class="mine-go" data-mine="go" data-task="${e(taskId)}" data-id="${e(x.id)}"><span><b>${e(didOf(x))}</b>${sub ? `<small${x.changed ? ' class="ch"' : ''}>${e(sub)}</small>` : ''}${tag && x.open ? `<em class="open">「${e(x.open)}」还没放给我</em>` : ''}${x.drafts?.length ? '<em>有交互稿</em>' : ''}</span><i aria-hidden="true">›</i></button>${likeBtn(taskId, x)}</div>`;
  };
  /** 验收卡 / 收尾前请你看一眼的卡 */
  function cardHtml(s) {
    const p = s?.pending, t = p?.kind === 'decision' && p.options?.[0] === ACCEPT_PASS ? taskOf(s.id) : undefined;
    if (!t) return '';
    load(t.id, { since: p.since });
    const items = itemsOf(t.id);
    if (!items.length) return '';
    fill(t.id);
    return `<div class="mine-box"><div class="mine-bh"><b>这件事里我替你定了 ${items.length} 件</b><small>${items.some((x) => x.open) ? '还没放给我的，你看过我再结项；不对就改' : '点开看当时的情况，不对就改'}</small></div>${items.map((x) => goRow(t.id, x, true)).join('')}</div>`;
  }
  /** 结项消息下面：替你定了什么 */
  function resultHtml(ev) {
    const xs = ev.decided ?? [];
    if (!xs.length) return '';
    return `<div class="mine-box"><div class="mine-bh"><b>替你定了 ${xs.length} 件</b></div>${xs.map((x) => goRow(x.taskId, x)).join('')}</div>`;
  }
  const barHtml = (sid) => `<div class="mine-bar" data-sid="${e(sid)}" hidden></div>`;
  function paintBars() {
    for (const el of document.querySelectorAll('.mine-bar')) {
      const sid = el.dataset.sid, t = taskOf(sid), items = t ? itemsOf(t.id).filter((x) => x.sessionId === sid) : [];
      const x = focus?.sid === sid ? itemOf(focus.taskId, focus.id) : undefined;
      const html = x
        ? `<div class="mine-fx"><small>${x.changed ? '你改过了' : '当时我替你定的'}</small><b>${e(x.changedTo ?? didOf(x))}</b></div>
          ${likeBtn(focus.taskId, x)}<div class="mine-fa">${x.drafts?.length ? '<button type="button" class="small-btn" data-mine="draft">打开交互稿</button>' : ''}<button type="button" class="small-btn ghost" data-mine="one">${x.changed ? '看选项' : '看选项 / 改'}</button><button type="button" class="small-btn ghost" data-mine="back">${focus.back}</button></div>`
        : items.length ? `<button type="button" class="mine-line" data-mine="list" data-task="${e(t.id)}">我替你定的 <b>${items.length} 件</b><span aria-hidden="true">›</span></button>` : '';
      el.hidden = !html;
      el.classList.toggle('on', !!x);
      if (el.__html !== html) el.innerHTML = el.__html = html;
    }
  }
  new MutationObserver(() => {
    // 离开那个事项了：不再是“正在看这一条”
    if (focus) { const on = document.querySelector(`.mine-bar[data-sid="${focus.sid}"]`); if (on) focus.seen = true; else if (focus.seen) focus = null; }
    for (const el of document.querySelectorAll('.mine-bar:not([data-ready])')) {
      el.dataset.ready = '1';
      const t = taskOf(el.dataset.sid);
      if (t) load(t.id);
      if (EMBED) handed(el.dataset.sid);
      paintBars();
    }
  }).observe(document.documentElement, { childList: true, subtree: true });

  // ---------- 跳到当时做决定的位置 ----------

  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const HAND = 'rc_mine_jump';
  /** 右侧分栏是另一份页面（panel.js）：要看哪条放进 sessionStorage，那边画出来时接着跳 */
  const hand = (v) => { try { sessionStorage.setItem(HAND, JSON.stringify(v)); } catch {} };
  function handed(sid) {
    try {
      const v = JSON.parse(sessionStorage.getItem(HAND) || 'null');
      if (!v || v.sid !== sid || Date.now() - v.at > 15_000) return;
      sessionStorage.removeItem(HAND);
      jumpTo(v.taskId, v.id, false);
    } catch {}
  }
  if (EMBED) window.addEventListener('storage', (ev) => { const r = route(); if (ev.key === HAND && ev.newValue && r.name === 'session') handed(r.id); });
  async function jumpTo(taskId, id, move = true) {
    const me = own();
    if (!itemOf(taskId, id)) await load(taskId, { force: true });
    const x = itemOf(taskId, id);
    if (own() !== me) return;
    if (!x) return say('这条记录找不到了');
    $id('mine-dlg')?.close();
    if (!x.sessionId || !x.seq || !S.sessions.has(x.sessionId)) return openOne(taskId, x);
    const r = route(), here = r.name === 'session' && r.id === x.sessionId;
    const waiting = S.sessions.get(x.sessionId)?.pending?.options?.[0] === ACCEPT_PASS;
    focus = { taskId, id, sid: x.sessionId, here, back: waiting ? '回去验收' : '返回' };
    if (!here && move) {
      const t = S.tasks.find((y) => y.id === taskId), hash = t?.direct && t.sessionIds[0] === x.sessionId ? `#/t/${encodeURIComponent(taskId)}` : `#/s/${x.sessionId}`;
      if (panelCur()) { focus = null; hand({ taskId, id, sid: x.sessionId, at: Date.now() }); return go(hash); }
      go(hash);
    }
    fill(taskId);
    paintBars();
    await jump(x);
  }
  async function jump(x) {
    const mine = focus, live = () => focus === mine && route().name === 'session' && route().id === x.sessionId;
    const list = () => S.events.get(x.sessionId);
    const ready = () => live() && S.shownRoute?.id === x.sessionId && list()?.loaded !== false && list()?.length && $id('timeline') && !$id('timeline').querySelector('.tl-loading');
    for (const t0 = Date.now(); !ready(); await sleep(80)) if (Date.now() - t0 > 12_000 || focus !== mine) return;
    // 只加载了最近一段：一次往前取够，再重画（和“显示更早的消息”同一条路）
    try {
      let got = false;
      for (let i = 0; i < 30 && list().more && list()[0].seq > x.seq; i++) {
        const l = list(), r = await request({ t: 'history', sessionId: x.sessionId, beforeSeq: l[0].seq, limit: 1000 });
        if (!live() || list() !== l) return;
        const have = new Set(l.map((ev) => ev.seq)), older = r.events.filter((ev) => !have.has(ev.seq));
        l.unshift(...older);
        l.more = r.more;
        got = true;
        if (!older.length) break;
      }
      if (got) { $id('timeline').innerHTML = ''; appendToTimeline(list(), false, true); }
    } catch (err) { return say(err.message, 'err'); }
    const el = find(x);
    if (!el) return say('当时的记录太早了，已经找不到');
    show(el);
  }
  function find(x) {
    const tl = $id('timeline');
    let el = x.toolId ? [...tl.querySelectorAll(`[data-tool-id="${CSS.escape(x.toolId)}"]`)].pop() : tl.querySelector(`:scope > [data-seq="${x.seq}"]`);
    el ??= [...tl.querySelectorAll(':scope > [data-seq]')].find((n) => +n.dataset.seq >= x.seq);
    if (!el) return null;
    // 收进“查看过程”里的先展开
    let top = el;
    while (top.parentElement !== tl) top = top.parentElement;
    if (top.hidden || top.classList.contains('media-only')) for (const b of tl.querySelectorAll('.run-toggle')) if (b.__parts?.includes(top) && b.getAttribute('aria-expanded') !== 'true') b.click();
    for (let d = el.closest('details'); d; d = d.parentElement?.closest('details')) d.open = true;
    return el;
  }
  /** 靠近时间线顶部，预览图加载时继续跟住原消息。 */
  function show(el) {
    $id('timeline').__align(el, 12);
    el.classList.remove('mine-flash');
    void el.offsetWidth;
    el.classList.add('mine-flash');
    setTimeout(() => el.classList.remove('mine-flash'), 2400);
  }
  function back() {
    const f = focus;
    focus = null;
    paintBars();
    if (f && !f.here) return goBack();
    const tl = $id('timeline');
    if (tl) tl.scrollTop = tl.scrollHeight;
  }
  /** 当时的交互稿：直接打开当时那一版；手机、电脑各有一份的先开和这台设备一样的，另一份在预览器里切 */
  async function openDraft(x) {
    const wide = innerWidth >= 1100;
    const d = x.drafts.find((y) => (wide ? /电脑|桌面|desktop/i : /手机|移动|phone|mobile/i).test(y.title ?? '')) ?? x.drafts[0];
    try {
      const get = async () => artifactModel(await loadArtifact(d.id, true));
      const m = await get(), i = m.versions.findIndex((v) => v.label === `v${d.v}`);
      AwenArtifact.open(m, { ...artifactViewerOpts(d.id, m), reload: get, ver: i < 0 ? m.versions.length - 1 : i });
    } catch (err) { say(`交互稿打不开：${err.message}`, 'err'); }
  }

  // ---------- 看选项、改主意 ----------

  const STATE = { doing: '在办', done: '已办完', paused: '暂停中' };
  const edit = (label) => `<button type="button" class="mine-o other" data-mine="edit">${label}</button>`;
  /** 当时的选项：我选的打勾，每个带上选它会怎样；点别的就是改主意 */
  function opts(x) {
    const now = x.changedTo ?? (x.changed ? null : x.pick);
    const list = (x.options ?? []).map((o, i) => {
      const on = o === now, sub = x.tradeoffs?.[i], inner = `<b>${on ? '✓ ' : ''}${e(o)}${on || (x.changed && o === x.pick) ? `<i>${x.changed ? (on ? '你改的' : '我原来选的') : '我选的'}</i>` : ''}${o === x.recommend ? '<i>推荐</i>' : ''}</b>${sub ? `<small>${e(sub)}</small>` : ''}`;
      return on || x.changed ? `<div class="mine-o${on ? ' on' : ''}">${inner}</div>` : `<button type="button" class="mine-o" data-mine="pick" data-v="${e(o)}">${inner}</button>`;
    });
    if (x.changed) { if (x.changedTo && !x.options?.includes(x.changedTo)) list.push(`<div class="mine-o on"><b>✓ ${e(x.changedTo)}<i>你改的</i></b></div>`); }
    else {
      if (!x.pick && x.options?.length) list.push('<div class="mine-o on"><b>✓ 没选上面的，另外定的<i>我定的</i></b></div>');
      list.push(edit(x.options?.length ? '改成别的…' : '改主意…'));
    }
    return `<div class="mine-os">${list.join('')}</div>`;
  }
  const part = (k, v) => (v ? `<dt>${k}</dt><dd>${e(v)}</dd>` : '');
  const row = (x) => `<div class="mine-row">
    <div class="mine-t"><b>${e(didOf(x))}</b>${x.changed ? '<span class="mine-st ch">你改过了</span>' : STATE[x.state] ? `<span class="mine-st ${x.state}">${STATE[x.state]}</span>` : ''}</div>
    <dl class="mine-x">${part('为什么这么定', x.why ?? x.basis)}${part('当时问的', x.question)}${part('当时的背景', x.context)}${part('你之前说过', x.said)}</dl>
    ${opts(x)}
    <details class="mine-d"><summary>当时回复的原话</summary><p>${e(x.chosen)}</p></details></div>`;
  function dialog(taskId, id, body) {
    $id('mine-dlg')?.remove();
    const d = document.createElement('dialog');
    d.id = 'mine-dlg';
    d.className = 'mine-dlg';
    d.autofocus = true; // 打开时焦点落在弹层上，不在“关闭”上画一圈
    d.dataset.task = taskId;
    if (id) d.dataset.id = id;
    d.innerHTML = `<div class="mine-h"><b>这件事里我替你定的</b><button type="button" data-mine="close" aria-label="关闭">关闭</button></div><div class="mine-list">${body}</div>`;
    document.body.append(d);
    d.addEventListener('close', () => d.remove());
    d.addEventListener('click', (ev) => { if (ev.target === d) d.close(); });
    d.showModal();
  }
  function openOne(taskId, x) { dialog(taskId, x.id, row(x)); }
  function openList(taskId) {
    const items = itemsOf(taskId);
    if (items.length === 1) return void jumpTo(taskId, items[0].id);
    dialog(taskId, '', items.map((x) => goRow(taskId, x)).join(''));
    fill(taskId);
  }
  document.addEventListener('click', (ev) => {
    const b = ev.target.closest?.('[data-mine]');
    if (!b) return;
    const act = b.dataset.mine, dlg = $id('mine-dlg'), x = focus && itemOf(focus.taskId, focus.id);
    if (act === 'like') return void like(b.dataset.task, b.dataset.id);
    if (act === 'go') return void jumpTo(b.dataset.task, b.dataset.id);
    if (act === 'list') return openList(b.dataset.task);
    if (act === 'close') return dlg?.close();
    if (act === 'back') return back();
    if (act === 'one') return void (x && openOne(focus.taskId, x));
    if (act === 'draft') return void (x && openDraft(x));
    if (act === 'edit' || act === 'pick') {
      dlg.querySelectorAll('.mine-f').forEach((f) => f.remove());
      dlg.querySelectorAll('.mine-o.sel').forEach((o) => o.classList.remove('sel'));
      b.classList.add('sel');
      b.insertAdjacentHTML('afterend', act === 'pick'
        ? `<form class="mine-f"><input type="hidden" value="${e(b.dataset.v)}" /><span>改成「${e(b.dataset.v)}」？</span><button class="small-btn">就这么改</button></form>`
        : '<form class="mine-f"><input maxlength="300" placeholder="改成什么" aria-label="改成什么" /><button class="small-btn">就这么改</button></form>');
      if (act === 'edit') dlg.querySelector('.mine-f input').focus();
    }
  });
  document.addEventListener('submit', (ev) => {
    const f = ev.target.closest?.('.mine-f');
    if (!f) return;
    ev.preventDefault();
    const text = f.querySelector('input').value.trim(), { task: taskId, id } = $id('mine-dlg').dataset;
    if (!text) return;
    const btn = f.querySelector('button');
    btn.disabled = true;
    request({ t: 'mine', op: 'change', taskId, id, text }, 10000).then((r) => {
      $id('mine-dlg')?.close();
      say(r?.direct ? '改好了，已经在这个事项里接着办' : '改好了，已经告诉 Awen');
      load(taskId, { force: true });
    }).catch((err) => { btn.disabled = false; say(err?.message || '没发出去，再试一次', 'err'); });
  });
  window.AwenMine = { cardHtml, resultHtml, barHtml, onMarks };
})();
