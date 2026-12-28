'use strict';
// 约分工、一起过规矩（relay/src/together.ts）：聊天里一条条问，答过的收成一行；待你处理的卡片上说这类事归谁定，连着几次照推荐了当场问放不放。
(function () {
  const e = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
  const list = () => S.events.get(S.supervisor?.id) ?? [];
  /** 这一步现在怎么样：said 答过了 / gone 又问了一遍或者跳过去了 / 还在问 */
  function stateOf(ev) {
    const t = ev.together, all = list();
    if (!t || t.end) return {};
    if (all.some((x) => x.kind === 'sup_msg' && x.seq > ev.seq && x.together?.run === t.run && x.together.i === t.i)) return { gone: true };
    const c = all.find((x) => x.kind === 'sup_choice' && x.of === ev.seq && x.said);
    if (c) return { said: c.said };
    return all.some((x) => x.kind === 'sup_msg' && x.seq > ev.seq && x.together?.run === t.run) ? { gone: true } : {};
  }
  /** 答过的收成一行；还在问的返回空，照普通消息画 */
  function past(ev) {
    const s = stateOf(ev);
    if (s.gone) return `<div class="sup-msg tg-gone" data-tg="${+ev.seq}" data-seq="${+ev.seq}" data-no-qa="1" hidden></div>`;
    return s.said ? `<div class="msg sup-msg tg-done" data-tg="${+ev.seq}" data-seq="${+ev.seq}" data-no-qa="1">${ic('ok')}<span>${e(s.said)}</span></div>` : '';
  }
  const head = (ev) => (ev.together?.of > 1 ? `<div class="tg-n">第 ${+ev.together.n} 条，共 ${+ev.together.of} 条</div>` : '');
  /** 有新的一步 / 答了一条：前面的跟着收起来 */
  function repaint() {
    const tl = document.querySelector('#timeline');
    if (!tl) return;
    for (const el of tl.querySelectorAll('[data-tg]:not(.tg-gone):not(.tg-done)')) {
      const ev = list().find((x) => x.seq === +el.dataset.tg);
      if (ev) el.outerHTML = supMsgHtml(ev);
    }
  }

  /** 这类事是哪个项目的；不属于项目的写通用 */
  const sec = (c) => (c.project ? `项目：${c.project}` : '通用');
  const find = (key) => (S.classes ?? []).find((c) => c.key === key);
  /** 够次数了：在待你处理里当场问（不算件数、不加红点） */
  const offers = () => (S.classes ?? []).filter((c) => c.offer).map((c) => `<div class="tg-offer" data-tg-key="${e(c.key)}">
    <p><b>${e(sec(c))}</b><br>你连着 ${+c.n} 次都同意我的。<b>${e(c.name)}</b>，以后我直接定？花钱、对外发的还是先问你。</p>
    <div class="tg-acts"><button type="button" class="small-btn" data-tg-give="1">以后你定</button><button type="button" class="small-btn ghost" data-tg-give="0">还是先问我</button></div></div>`).join('');
  document.addEventListener('click', async (x) => {
    const b = x.target.closest?.('[data-tg-give]');
    if (!b) return;
    const box = b.closest('[data-tg-key]'), all = [...box.querySelectorAll('button')];
    all.forEach((y) => (y.disabled = true));
    try {
      const r = await request({ t: 'class_op', key: box.dataset.tgKey, give: b.dataset.tgGive === '1' }, 15000);
      toast(r?.note || '记下了');
    } catch (err) {
      toast(err.message || '没记上，再试一次', 'err');
      all.forEach((y) => (y.disabled = false));
    }
  });
  window.AwenTogether = { past, head, repaint, offers };
})();
