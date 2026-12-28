'use strict';
// 「以后照这个做」：Awen 刚记进「我的规矩」的一条，在聊天里当场能改、能撤、能恢复；收件箱里「Awen 照着办的做法」也用它。
// 做法就是规矩里的一行（relay/src/inboxlearn.ts、ruleline.ts），不另存一套。
(function () {
  const e = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
  const btn = (act, label) => `<button type="button" data-ln-act="${act}">${label}</button>`;
  const inner = (r, bare) => {
    if (r.undone) return `<p><b>改回原样了</b>${e(r.text)}</p>`;
    const head = r.off ? '删掉了这条' : r.changed ? '做法改好了' : '以后照这个做';
    const was = !r.off && r.before?.length ? `<div class="ln-was"><span>原来${r.before.length > 1 ? `是 ${r.before.length} 条` : ''}</span>${r.before.map((x) => `<del>${e(x.text)}</del>`).join('')}</div>` : '';
    return `<p>${bare && !r.off ? '' : `<b>${head}</b>`}${e(r.text)}</p>${was}<div class="ln-acts">${r.off ? btn('on', '恢复') : btn('edit', '改') + (was ? btn('back', '改回原样') : '') + btn('off', '撤掉')}</div>`;
  };
  /** 一条；seq + i 是聊天里哪条消息的第几张；bare：清单里用，不写标题 */
  const card = (r, seq, i, bare) => `<div class="ln-card${r.off ? ' off' : ''}" data-ln-text="${e(r.text)}" data-ln-sec="${e(r.section || '')}"${seq != null ? ` data-ln-seq="${+seq}" data-ln-i="${+i}"` : ''}${bare ? ' data-ln-bare="1"' : ''}>${inner(r, bare)}</div>`;
  const html = (ev) => {
    const all = (ev.learned ?? []).map((r, i) => card(r, ev.seq, i));
    // 一次动了很多条：先看前几条，其余点开看
    return all.length <= 4 ? all.join('') : all.slice(0, 3).join('') + `<details class="ln-more"><summary>还有 ${all.length - 3} 条</summary>${all.slice(3).join('')}</details>`;
  };
  const fail = (err) => typeof toast === 'function' && toast(err?.message || '没存上，再试一次', 'err');
  function put(el, r) {
    const bare = el.dataset.lnBare === '1';
    // 聊天里的原消息也跟着换，重画时不变回去
    if (el.dataset.lnSeq && typeof S !== 'undefined') {
      const ev = S.events?.get(S.supervisor?.id)?.find((x) => x.seq === +el.dataset.lnSeq);
      if (ev?.learned) ev.learned = ev.learned.map((x, i) => (i === +el.dataset.lnI ? r : x));
    }
    el.dataset.lnText = r.text;
    if (r.section) el.dataset.lnSec = r.section;
    el.classList.toggle('off', !!r.off);
    el.innerHTML = inner(r, bare);
  }
  async function act(el, a, to) {
    if (el.dataset.busy) return;
    el.dataset.busy = '1';
    try {
      const d = el.dataset;
      put(el, await request({ t: 'inbox', op: 'rule', act: a, text: d.lnText, ...(to != null ? { to } : {}), section: d.lnSec, ...(d.lnSeq ? { seq: +d.lnSeq, i: +d.lnI } : {}) }, 15000));
    } catch (err) { fail(err); } finally { delete el.dataset.busy; }
  }
  document.addEventListener('click', (ev) => {
    const b = ev.target.closest?.('[data-ln-act]');
    if (!b) return;
    ev.preventDefault();
    ev.stopPropagation();
    const el = b.closest('.ln-card');
    const a = b.dataset.lnAct;
    if (a === 'edit') {
      el.innerHTML = `<textarea rows="3" maxlength="200" aria-label="改做法">${e(el.dataset.lnText)}</textarea><div class="ln-acts"><button type="button" data-ln-act="save">存好</button><button type="button" data-ln-act="cancel">不改了</button></div>`;
      return el.querySelector('textarea').focus();
    }
    const cur = () => (el.dataset.lnSeq && typeof S !== 'undefined' && S.events?.get(S.supervisor?.id)?.find((x) => x.seq === +el.dataset.lnSeq)?.learned?.[+el.dataset.lnI]) || { text: el.dataset.lnText, section: el.dataset.lnSec };
    if (a === 'cancel') return put(el, cur());
    if (a === 'save') {
      const v = el.querySelector('textarea').value.trim();
      return v && v !== el.dataset.lnText ? void act(el, 'edit', v) : put(el, cur());
    }
    void act(el, a);
  });
  window.AwenLearned = { html, card };
})();
