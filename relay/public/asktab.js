// Awen 聊天减噪 + “待你处理”分层（12-19 用户选方案 B，稿子和排查见 docs/proposals/awen-chat-denoise/）：
// - 手机：Awen 页顶上分“聊天 | 待你处理”两个标签，待你处理就是 #/needs（要你授权、拍板、动手、验收的都在这，处理一条消一条）；
// - 电脑：左栏 Awen 下面多一个“待你处理”入口，点了换整页（不把手机版放大）；
// - 执行 AI 跑到一半登记的事（ask_user，relay/src/userasks.ts）也在这：有时效的倒计时，过期了给“让它重新发起 / 不用了”。
// app.js 只留接线：needsItems 收进 S.uasks、needsItemHtml 交给 itemHtml、Awen 页和 #/needs 顶上放 seg、左栏放 sideLink。
(function () {
  const e = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
  const KIND = { auth: ['要你授权', 'p-failed'], act: ['要你动手', 'p-blocked'], decision: ['等你拍板', 'p-decision'], accept: ['等你验收', 'p-done'] };
  const icon = (n) => (typeof ic === 'function' ? ic(n) : '');
  const fmtLeft = (ms) => {
    const s = Math.max(0, Math.round(ms / 1000));
    return s >= 3600 ? `${Math.floor(s / 3600)} 小时 ${Math.floor((s % 3600) / 60)} 分` : `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
  };
  const busy = new Set(); // 点了、还在等服务器回的

  /** 还挂着的（和待你处理页一个顺序：needsorder.js） */
  function list() {
    const all = (typeof S !== 'undefined' && S.uasks) || [];
    const left = [...all].filter((a) => !busy.has(a.id));
    return window.AwenNeedsOrder ? AwenNeedsOrder.sort(left.map((a) => ({ kind: 'uask', a }))).map((i) => i.a) : left;
  }

  /** 顶上两个标签（只在窄屏显示；电脑端用左栏入口） */
  // 待办（todos.js，12-21）加载了就是三段：聊天 | 待你处理 | 待办
  // 收件箱（inbox.js，12-21）也加载了就是四段：聊天 | 待你处理 | 待办 | 收件箱
  function seg(active, n) {
    const td = window.AwenTodo, ib = window.AwenInbox;
    return `<nav class="ask-seg narrow-only${active === 'needs' ? ' r' : ''}${td ? (ib ? ' t4' : ' t3') : ''}${active === 'todo' ? ' t' : ''}${active === 'inbox' ? ' i' : ''}" aria-label="聊天、待你处理、待办和收件箱"><span class="ask-seg-ind"></span>
      <a href="#/" class="${active === 'chat' ? 'on' : ''}" data-asktab="chat"${active === 'chat' ? ' aria-current="page"' : ''}>${icon('chat')}<span>聊天</span></a>
      <a href="#/needs" class="${active === 'needs' ? 'on' : ''}" data-asktab="needs"${active === 'needs' ? ' aria-current="page"' : ''}>${icon('bell')}<span>待你处理</span>${n ? `<b class="ask-n">${n}</b>` : ''}</a>${td ? td.segTab(active === 'todo', !!ib) : ''}${td && ib ? ib.segTab(active === 'inbox') : ''}</nav>`;
  }

  /** 电脑端左栏 Awen 下面的入口 */
  function sideLink(active, n) {
    return `<a class="side-link ask-side${active ? ' active' : ''}" href="#/needs">${icon('bell')}<span>待你处理</span>${n ? `<b class="side-count ask-count">${n}</b>` : ''}</a>`;
  }

  /** 倒计时（a：一张卡片，或执行 AI 直接问的那件的 pending） */
  function leftHtml(a) {
    if (a.state === 'expired' || (a.expiresAt && a.expiresAt <= Date.now())) return '<span class="ua-left exp">已过期</span>';
    if (!a.expiresAt) return '';
    return `<span class="ua-left" data-ua-exp="${a.expiresAt}">${icon('clock')}${fmtLeft(a.expiresAt - Date.now())} 后过期</span>`;
  }

  /** 一件执行 AI 登记的事 */
  function itemHtml(a, { where = true, chat = false } = {}) {
    const [label, cls] = KIND[a.kind] || KIND.act;
    const t = ((typeof S !== 'undefined' && S.tasks) || []).find((x) => x.id === a.taskId);
    const whereHtml = where ? (t ? `<a class="pcard-where" href="#/t/${e(t.id)}">${t.no ? '#' + t.no + ' ' : ''}${e(t.title)}</a>` : a.sessionId ? `<a class="pcard-where" href="#/s/${e(a.sessionId)}">打开会话</a>` : a.pushKey ? `<a class="pcard-where" href="#/sup/ask/${e(a.pushKey)}">来源 · Awen 聊天</a>` : '<a class="pcard-where" href="#/">Awen</a>') : '<span class="pcard-where"></span>';
    const exp = a.state === 'expired';
    const opts = a.options?.length ? a.options : ['我已做好'];
    const btns = exp
      ? `<button class="small-btn" data-uask="${e(a.id)}" data-act="retry">让它重新发起</button><button class="small-btn ghost" data-uask="${e(a.id)}" data-act="dismiss">不用了</button>`
      : `${a.url ? `<a class="small-btn" href="${e(a.url)}" target="_blank" rel="noopener">${a.kind === 'auth' ? '打开授权' : '打开链接'}</a>` : ''}${opts
          .map((o, i) => `<button class="small-btn${a.recommend ? (o === a.recommend && !a.url ? '' : ' ghost') : a.url || i ? ' ghost' : ''}" data-uask="${e(a.id)}" data-act="choice" data-choice="${e(o)}">${e(AwenCardMd.plain(o))}</button>`)
          .join('')}`;
    return `<div class="pcard need-item ua-item${a.kind === 'auth' && !exp ? ' urgent' : ''}${exp ? ' expired' : ''}" data-ua="${e(a.id)}" data-ua-sid="${e(a.sessionId || '')}" data-ua-key="${e(a.pushKey || '')}">
      <div class="pcard-head"><span class="ptag ${cls}">${label}</span>${whereHtml}${leftHtml(a) || `<span class="pcard-time">${typeof timeAgo === 'function' ? timeAgo(a.since) : ''}</span>`}</div>
      <div class="pcard-text ua-title">${e(AwenCardMd.plain(a.title))}</div>
      ${a.text && !exp ? `<div class="ua-text">${AwenCardMd.html(a.text)}</div>` : ''}
      ${a.code && !exp ? `<div><code class="ua-code">${e(a.code)}</code></div>` : ''}
      ${(a.kind === 'accept' || a.mediaFiles?.length) && !exp ? window.awenAccept?.html(a) ?? '' : ''}
      ${a.by === 'direct' ? '<div class="ua-by">Awen 没接上，原样转给你</div>' : ''}
      <div class="pcard-actions">${btns}</div></div>`;
  }

  // 从通知直接看原卡，不经过列表的同事项去重，也不把旧通知落到后来重用 id 的卡上。
  function focusHtml(key) {
    const a = S.uasks?.find(x => x.pushKey === key);
    const message = !S.gotState || !S.connected ? '正在同步待你处理…'
      : !a ? '这条请求已处理、已撤回或已过期。'
      : busy.has(a.id) ? '正在提交…' : '';
    return (message ? `<p role="status" class="needs-sub">${message}</p>` : itemHtml(a)) +
      '<p><a href="#/needs" class="small-btn ghost">查看全部待你处理</a></p>';
  }

  // 独立卡片不往聊天里另发消息。只在查看来源时，按首次挂卡时间插入临时标记。
  function showSource(tl, list, key) {
    if (!key || !tl || !list?.loaded || tl.querySelector('.ua-source') || tl.dataset.srcDone === key) return;
    // 聊天里的卡片（chatask.js，key 就是它的 chatKey）：滚过去就行；还没加载到就往前翻
    const card = window.AwenChatAsk?.cardEl(key);
    if (card) {
      tl.dataset.srcDone = key;
      requestAnimationFrame(() => card.isConnected && card.scrollIntoView({ block: 'center' }));
      return;
    }
    const inChat = S.uasks?.find(x => x.chatKey === key) ?? (S.sessions.size && [...S.sessions.values()].find(s => s.pending?.chatKey === key)?.pending);
    if (inChat && list.more) {
      const btn = tl.querySelector('.load-earlier');
      if (btn && !btn.disabled) void supEarlier(btn);
      return;
    }
    const a = S.uasks?.find(x => x.pushKey === key && !x.taskId && !x.sessionId);
    if (!a) {
      tl.insertAdjacentHTML('beforeend', '<p class="ua-source muted">这条请求已处理或已撤回。</p>');
      return;
    }
    if (list.more && list[0]?.ts > a.since) {
      const btn = tl.querySelector('.load-earlier');
      if (btn && !btn.disabled) void supEarlier(btn);
      return;
    }
    const after = list.find(x => x.ts > a.since);
    const next = after && [...tl.children].find(el => Number(el.dataset.seq) >= after.seq);
    // 聊天里本来就有这张卡（chatask.js）：滚过去就行，不另插一张
    const own = a.chatKey && [...tl.querySelectorAll('.sup-uask')].filter((el) => el.dataset.uk === a.chatKey).at(-1);
    if (own) {
      tl.dataset.srcDone = key;
      requestAnimationFrame(() => own.isConnected && own.scrollIntoView({ block: 'center' }));
      return;
    }
    const mark = document.createElement('div'); // 不整张做成链接：说明里自己有链接，不能套
    mark.className = 'ua-source pcard';
    mark.innerHTML = `<small>Awen · ${fmtClock(a.since)} 放进待你处理</small><strong>${e(AwenCardMd.plain(a.title))}</strong>${a.text ? `<div class="ua-text">${AwenCardMd.html(a.text)}</div>` : ''}<div class="pcard-actions"><a class="small-btn ghost" href="#/needs/${e(key)}">去处理</a></div>`;
    tl.querySelector('.sup-empty')?.remove();
    tl.insertBefore(mark, next || tl.querySelector('#working'));
    requestAnimationFrame(() => {
      if (mark.isConnected) mark.scrollIntoView({ block: 'center' });
    });
  }

  // 两个标签之间切换是平级的：替换当前这条历史，不叠（安卓返回键不在两个标签之间来回跳）；换页不滑动，只淡入内容（navanim.js navSibling）
  const switchTab = (to) => { const h = to === 'needs' ? '#/needs' : to === 'todo' ? '#/todo' : to === 'inbox' ? '#/inbox' : '#/'; if (location.hash !== h) location.replace(h); };
  document.addEventListener('click', (ev) => {
    const a = ev.target.closest?.('.ask-seg [data-asktab]');
    if (!a || ev.metaKey || ev.ctrlKey) return;
    ev.preventDefault();
    switchTab(a.dataset.asktab);
  });

  // 点按钮：先在界面上消掉（处理一条消一条），服务器回了错再放回来
  document.addEventListener('click', (ev) => {
    const b = ev.target.closest?.('[data-uask]');
    if (!b) return;
    ev.preventDefault();
    const id = b.dataset.uask;
    if (busy.has(id)) return;
    busy.add(id);
    const card = b.closest('.ua-item');
    const inChat = !!b.closest('.sup-uask, .ua-link'); // 聊天里的那张不滑走：等结果回来原地变成“已选”（chatask.js）
    const lock = (on) => { for (const x of card?.querySelectorAll('button[data-uask]') ?? []) x.disabled = on; };
    if (inChat) lock(true);
    else if (card) card.classList.add('gone');
    const back = () => { busy.delete(id); typeof onTasksChanged === 'function' && onTasksChanged(); typeof updateBadge === 'function' && updateBadge(); };
    setTimeout(back, 260); // 动画放完再重画（busy 里的不画）
    const sid = b.closest('[data-ua-sid]')?.dataset.uaSid;
    const key = card?.dataset.uaKey;
    request({ t: 'uask', id, act: b.dataset.act, ...(b.dataset.choice ? { choice: b.dataset.choice } : {}), ...(sid != null ? { sid } : {}), ...(key ? { key } : {}) }, 10000)
      .then(() => {
        S.uasks = (S.uasks || []).filter((a) => (key ? a.pushKey !== key : a.id !== id));
        if (!inChat && typeof toast === 'function') toast(b.dataset.act === 'retry' ? '已让它重新发起，会再提醒你' : '处理了，已消掉');
      })
      .catch((err) => {
        lock(false);
        if (typeof toast === 'function') toast(err?.message || '没发出去，再点一次', 'error');
      })
      .finally(() => { busy.delete(id); back(); });
  });

  // 倒计时：只改文字，不重画整页；到点了重画一次（服务器那边也会标过期）
  setInterval(() => {
    for (const el of document.querySelectorAll('[data-ua-exp]')) {
      const left = Number(el.dataset.uaExp) - Date.now();
      if (left <= 0) {
        el.outerHTML = '<span class="ua-left exp">已过期</span>';
        continue;
      }
      el.lastChild.textContent = `${fmtLeft(left)} 后过期`;
    }
  }, 1000);

  // 手机上聊天页往左滑到待你处理（往右滑是侧边栏的手势，不抢；侧边栏开着时不管；只认明显的横滑，不和上下滚动、输入框抢）
  let sx = 0, sy = 0, st = 0, on = false;
  document.addEventListener('touchstart', (ev) => {
    const tab = document.querySelector('#sup-chat .ask-seg [data-asktab="chat"].on');
    on = !!tab && tab.offsetParent !== null && ev.touches.length === 1 && !document.body.classList.contains('drawer-open') &&
      !ev.target.closest('#side, textarea, input, pre, code, .dl-grid, .board, .sheet');
    if (!on) return;
    sx = ev.touches[0].clientX; sy = ev.touches[0].clientY; st = Date.now();
  }, { passive: true });
  document.addEventListener('touchend', (ev) => {
    if (!on) return;
    on = false;
    const t = ev.changedTouches[0];
    const dx = t.clientX - sx, dy = t.clientY - sy;
    if (document.body.classList.contains('drawer-open') || Date.now() - st > 600 || dx > -70 || Math.abs(dy) > Math.abs(dx) * 0.6) return;
    switchTab('needs');
  }, { passive: true });

  // 件数变了（updateBadge 发的 errand-state）：只改标签上的数字，不重画聊天
  window.addEventListener('errand-state', () => {
    const n = typeof needsCount === 'function' ? needsCount() : 0;
    for (const b of document.querySelectorAll('.ask-seg [data-asktab="needs"]')) {
      const cur = b.querySelector('.ask-n:not(.td-n)');
      if (n && cur) cur.textContent = n;
      else if (n) b.insertAdjacentHTML('beforeend', `<b class="ask-n">${n}</b>`);
      else cur?.remove();
    }
  });

  window.AwenAskTab = { list, seg, sideLink, itemHtml, leftHtml, focusHtml, showSource };
})();
