// Awen 聊天里的确认卡：没开事项、和 Awen 聊着时要你点头的，只在这里点（顶上引用你当时说的那句）；事项的都在“待你处理”（relay/src/chatasks.ts）。用 asktab.js / 待你处理的同一张卡片画。
// 还挂着 → 完整卡片、当场能点；处理了 → 原地变成“已选：X”。app.js 只留接线：supMsgHtml 调 html，supChrome / uask_done 调 paint，needsItems 跳过带 chatKey 的。
(function () {
  const e = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
  const events = () => S.events.get(S.supervisor?.id) ?? [];
  /** 还挂着的那一件：卡片（S.uasks）或事项自己在等你的（会话的 pending） */
  function liveHtml(key) {
    const a = (S.uasks || []).find((x) => x.chatKey === key);
    if (a) return AwenAskTab.itemHtml(a, { where: !!a.taskId, chat: true });
    const s = pendingSessions().find((x) => x.pending.chatKey === key);
    return s ? decisionCard(s, { chat: false }) : '';
  }

  function resultText(d) {
    switch (d?.outcome) {
      case 'choice': return `已选：${AwenCardMd.plain(d.choice || '我弄好了')}`;
      case 'dismiss': return '已选：不用了';
      case 'retry': return '已选：让它重新发起';
      case 'expired': return '已过期';
      case 'replied': return '你已在事项里回复';
      case 'withdrawn': return '已撤回，不用处理';
      default: return '已处理';
    }
  }

  function cardHtml(ev) {
    const list = events(), key = ev.uask.key;
    const done = list.find((x) => x.kind === 'uask_done' && x.key === key);
    // 同一件后来又放了一张在下面：上面这张不再能点
    if (list.some((x) => x.uask?.key === key && x.seq > ev.seq)) return `<div class="pcard ua-done"><div class="ua-title">${e(AwenCardMd.plain(ev.title))}</div><div class="ua-res muted">已更新，看下面那张</div></div>`;
    const now = done ? '' : liveHtml(key);
    if (now) return now;
    if (!done && !S.gotState) return `<div class="pcard ua-done"><div class="ua-title">${e(AwenCardMd.plain(ev.title))}</div><div class="ua-res muted">正在同步…</div></div>`;
    const title = done?.title || ev.title;
    const text = done ? done.text : ev.text === ev.title ? '' : String(ev.text ?? '').slice(String(ev.title ?? '').length).trim();
    const picked = done && ['choice', 'dismiss', 'retry'].includes(done.outcome);
    return `<div class="pcard ua-done"><div class="ua-title">${e(AwenCardMd.plain(title))}</div>
      ${text ? `<details><summary>看说明</summary><div class="ua-text">${AwenCardMd.html(text)}</div></details>` : ''}
      <div class="ua-res${picked ? '' : ' muted'}" role="status">${picked && typeof ic === 'function' ? ic('ok') : ''}${e(resultText(done))}</div></div>`;
  }

  /** 照规矩来聊天喊他时，话下面带着的那张「待你处理」卡片（ev.askCard）：卡片还在「待你处理」，这里也能点；处理了收成一行 */
  function linkInner(ev) {
    const key = ev.askCard, done = events().find((x) => x.kind === 'uask_done' && x.key === key);
    if (done) return `<div class="ua-res" role="status">${e(resultText(done))}</div>`;
    const a = (S.uasks || []).find((x) => x.pushKey === key || x.wake?.called === key);
    if (a) return AwenAskTab.itemHtml(a, { where: !!a.taskId, chat: true });
    const s = pendingSessions().find((x) => `s:${x.id}:${x.pending.since}` === key);
    if (s) return decisionCard(s, { chat: false });
    return `<div class="ua-res muted">${S.gotState ? '已处理' : '正在同步…'}</div>`;
  }
  function linkHtml(ev) {
    const h = linkInner(ev);
    drawn.set(ev.seq, sig(h));
    return `<div class="ua-link" data-ak="${ev.seq}">${h}</div>`;
  }

  const drawn = new Map(); // seq → 上次画的内容
  function html(ev) {
    const h = cardHtml(ev);
    drawn.set(ev.seq, sig(h));
    return `<div class="msg assistant sup-msg sup-uask" data-seq="${ev.seq}" data-uk="${e(ev.uask.key)}" data-no-qa="1"><div class="sup-who">${ic('mark')}<span>Awen</span><time>${fmtClock(ev.ts)}</time></div>${window.AwenQuote?.block(ev.replyTo, { time: true }) ?? ''}<div class="ua-slot">${h}</div></div>`;
  }

  // 只比内容：倒计时、“几分钟前”自己会变，不算；免得点到一半被重画
  const sig = (h) => h.replace(/<span class="(?:ua-left"|pcard-time")[^>]*>.*?<\/span>/g, '');
  /** 跟着现在的情况原地重画（处理了、改了、过期了） */
  function paint() {
    bar();
    const els = document.querySelectorAll('#timeline .sup-uask[data-uk]'), links = document.querySelectorAll('#timeline .ua-link[data-ak]');
    if (!els.length && !links.length) return;
    const by = new Map(events().map((x) => [x.seq, x]));
    for (const el of links) {
      const ev = by.get(Number(el.dataset.ak));
      if (!ev) continue;
      const h = linkInner(ev), s = sig(h);
      if (drawn.get(ev.seq) === s) continue;
      el.innerHTML = h;
      drawn.set(ev.seq, s);
    }
    for (const el of els) {
      const ev = by.get(Number(el.dataset.seq)), slot = el.querySelector('.ua-slot');
      if (!ev?.uask || !slot) continue;
      const h = cardHtml(ev), s = sig(h);
      if (drawn.get(ev.seq) === s) continue;
      const open = slot.querySelector('details')?.open;
      slot.innerHTML = h;
      drawn.set(ev.seq, s);
      if (open && slot.querySelector('details')) slot.querySelector('details').open = true;
    }
  }

  // ---- 还没点、又被后面的话顶上去的：聊天顶上一小条，点了跳回那张（它不在「待你处理」里，不能找不着） ----
  const bySeq = (key) => events().findLast((x) => x.uask?.key === key);
  const cardEl = (key) => [...document.querySelectorAll('#timeline .sup-uask')].filter((x) => x.dataset.uk === key).at(-1);
  function buried(key) {
    const ev = bySeq(key);
    if (ev && !events().some((x) => x.kind === 'user' && x.seq > ev.seq)) return false;
    const box = document.getElementById('timeline')?.getBoundingClientRect(), r = cardEl(key)?.getBoundingClientRect();
    return !(box && r && r.bottom > box.top + 40 && r.top < box.bottom - 40);
  }
  function bar() {
    const wrap = document.querySelector('#sup-chat .timeline-wrap');
    if (!wrap) return;
    const list = events();
    const keys = S.gotState && list.length ? [...(S.uasks || []).filter((a) => !a.chatHeld).map((a) => a.chatKey), ...pendingSessions().map((s) => s.pending.chatKey)].filter((k) => k && buried(k)) : [];
    let b = wrap.querySelector('.ask-jump');
    if (!keys.length) return void b?.remove();
    if (!b) {
      wrap.insertAdjacentHTML('beforeend', '<button type="button" class="ask-jump"></button>');
      b = wrap.querySelector('.ask-jump');
    }
    b.dataset.key = keys[0];
    const text = `还有 ${keys.length} 件等你点`;
    if (b.textContent !== text) b.innerHTML = `${ic('bell')}<span>${text}</span>`;
  }
  let raf = 0;
  document.addEventListener('scroll', (ev) => { if (ev.target?.id === 'timeline' && !raf) raf = requestAnimationFrame(() => { raf = 0; bar(); }); }, { capture: true, passive: true });
  document.addEventListener('click', (ev) => {
    const b = ev.target.closest?.('.ask-jump');
    if (!b) return;
    const el = cardEl(b.dataset.key);
    if (el) el.scrollIntoView({ block: 'center' });
    else location.hash = '#/sup/ask/' + b.dataset.key; // 还没加载到那一段：asktab.js showSource 往前翻
  });

  window.AwenChatAsk = { html, linkHtml, paint, cardEl };
})();
