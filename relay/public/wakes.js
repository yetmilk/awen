'use strict';

// ============ 设置 › 自动唤醒（12-21 用户选方案 A，稿子见 docs/proposals/awen-wakes/） ============
// 会叫醒 Awen 的定时都在这一页：Awen 挂的（待办 / 提醒）、待办上设的叫醒、事项上的回头看。能看、能删（删完能撤销）。
// 数据走 ws：{ t: 'wakes', op: 'list' | 'cancel' | 'undo' }（relay/src/wakeboard.ts）。
// settings.js 只留接线（sub === 'wakes' 调 wkSettingsPage）；本文件在 app.js 之后加载，用到的全局函数都在调用时才取。
(() => {
  if (typeof ICONS !== 'undefined' && !ICONS.alarm) ICONS.alarm = '<circle cx="12" cy="13" r="8"/><path d="M12 9v4l2 2M5 3 2 6M19 3l3 3"/>';
  if (typeof ICONS !== 'undefined' && !ICONS.trash) ICONS.trash = '<path d="M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3"/>';
  const WK = { data: null, loading: false, err: '', filter: 'all', open: new Set() };
  window.WK = WK;
  const KIND = { todo: ['wk-todo', '待办'], other: ['wk-other', '提醒'], follow: ['wk-follow', '事项回头看'] };
  const onPage = () => /^#\/settings\/wakes/.test(location.hash);
  const pad = (n) => String(n).padStart(2, '0');
  const hm = (t) => { const d = new Date(t); return `${pad(d.getHours())}:${pad(d.getMinutes())}`; };
  function dayText(t) {
    const d = new Date(t), now = new Date();
    const diff = Math.round((new Date(d.getFullYear(), d.getMonth(), d.getDate()) - new Date(now.getFullYear(), now.getMonth(), now.getDate())) / 864e5);
    if (diff === 0) return '今天';
    if (diff === 1) return '明天';
    return `${d.getMonth() + 1}-${pad(d.getDate())} 周${'日一二三四五六'[d.getDay()]}`;
  }
  const whenHtml = (w) => w.daily ? `<b>${esc(w.daily)}</b><span>每天</span>`
    : w.after === 'restart' ? `<b>重启后</b><span>${esc(w.machineName || '电脑端')}</span>`
      : `<b>${w.at ? hm(w.at) : '—'}</b><span>${w.at ? dayText(w.at) : ''}</span>`;
  const whenText = (w) => w.daily ? `每天 ${w.daily}` : w.after === 'restart' ? `电脑端「${w.machineName || ''}」重启后` : w.at ? `${dayText(w.at)} ${hm(w.at)}` : '';
  const titleOf = (w) => w.src === 'todo' ? `待办「${w.todoTitle || ''}」到点` : w.src === 'follow' ? `事项${w.taskNo ? ' #' + w.taskNo : ''}「${w.taskTitle || ''}」回头看` : '';
  const delLabel = (w) => w.src === 'follow' ? '取消回头看' : w.src === 'todo' ? '不叫了' : '删除';
  const srcHtml = (w) => w.src === 'todo' ? '这条待办上设的' : w.src === 'follow' ? `<a href="#/t/${encodeURIComponent(w.taskId)}">打开事项 ›</a>` : `Awen 挂的${w.todoTitle ? ` · 关于「${esc(w.todoTitle)}」` : ''}`;
  const list = () => WK.data ?? [];
  const counts = () => ({ all: list().length, todo: list().filter((w) => w.kind === 'todo').length, other: list().filter((w) => w.kind === 'other').length, follow: list().filter((w) => w.kind === 'follow').length });

  function rowHtml(w) {
    const t = titleOf(w);
    return `<div class="wk-row${WK.open.has(w.id) ? ' open' : ''}" data-wk="${esc(w.id)}">
      <div class="wk-when">${whenHtml(w)}</div>
      <div class="wk-bd" data-wk-toggle="${esc(w.id)}">${t ? `<div class="wk-tt">${esc(t)}</div>` : ''}<div class="wk-nt${t ? ' sub' : ''}">${esc(w.note || '（没写备注）')}</div>
        <div class="wk-mt">${WK.filter === 'all' ? `<span class="wk-tag ${KIND[w.kind][0]}">${KIND[w.kind][1]}</span>` : ''}<span>${srcHtml(w)}</span></div></div>
      <button type="button" class="wk-del" data-wk-del="${esc(w.id)}" aria-label="${delLabel(w)}" title="${delLabel(w)}">${ic('trash')}<span>${delLabel(w)}</span></button></div>`;
  }
  function bodyHtml() {
    if (!WK.data) return `<p class="muted small sg-empty">${WK.err ? esc(WK.err) : '正在读取…'}</p>`;
    const c = counts();
    const fs = [['all', '全部'], ['todo', '待办'], ['other', '提醒'], ['follow', '事项回头看']];
    const v = list().filter((w) => WK.filter === 'all' || w.kind === WK.filter);
    const daily = v.filter((w) => w.daily), once = v.filter((w) => !w.daily);
    const grp = (title, sub, xs) => xs.length ? `<h2 class="wk-gh">${title}<small>${sub}</small></h2><div class="list sg-list wk-list">${xs.map(rowHtml).join('')}</div>` : '';
    const sys = WK.filter === 'all' || WK.filter === 'todo'
      ? `<h2 class="wk-gh">系统自动的</h2><div class="list sg-list wk-list"><div class="wk-row"><div class="wk-when"><b class="sm">有变化时</b></div><div class="wk-bd"><div class="wk-tt">待办的前置做完、关联事项做完待验收、你改了截止</div><div class="wk-nt sub">系统叫 Awen 看要不要重排，一天最多 6 次。这个不能删。</div><div class="wk-mt"><span class="wk-tag wk-todo">待办</span></div></div></div></div>` : '';
    return `<div class="wk-seg" role="tablist">${fs.map(([k, l]) => `<button type="button" class="wk-chip${WK.filter === k ? ' on' : ''}" data-wk-filter="${k}">${l}<span>${c[k]}</span></button>`).join('')}<span class="wk-total">共 ${c.all} 个</span></div>
      <div class="wk-fade">${v.length ? grp('每天', `${daily.length} 个`, daily) + grp('只叫一次', '叫过就没了', once) : `<div class="list sg-list"><p class="muted small sg-empty">${WK.filter === 'all' ? '现在没有挂着的定时' : '这一类现在没有'}</p></div>`}${sys}</div>`;
  }
  function paint() {
    const el = document.getElementById('wk-body');
    if (el) el.innerHTML = bodyHtml();
  }
  async function load(force = false) {
    if (WK.loading || (!force && WK.at && Date.now() - WK.at < 3000)) return;
    WK.loading = true;
    WK.at = Date.now();
    try {
      const r = await request({ t: 'wakes', op: 'list' }, 10000);
      WK.data = r?.wakes ?? [];
      WK.err = '';
    } catch (err) {
      WK.err = '读取失败：' + (err?.message || err);
    } finally {
      WK.loading = false;
    }
    paint();
    if (/^#\/settings\/?$/.test(location.hash) && typeof renderSettings === 'function') renderSettings(); // 设置首页那行的个数
  }
  window.wkLoad = load;

  /** 设置 › 自动唤醒（renderSettings 调用） */
  window.wkSettingsPage = function () {
    setTimeout(load, 0);
    return `<p class="wk-lead">到点叫醒的是 Awen 本人：她起来按备注去办（排待办、提醒你、核对事项），不只是响一下。</p>
      <div id="wk-body">${bodyHtml()}</div>
      <div class="wk-ask"><span class="wk-av">A</span><div>想加一个或改时间，直接跟 Awen 说一句，比如“每天 9 点帮我过一遍待办”。</div></div>`;
  };
  /** 设置首页那一行右边的个数 */
  window.wkCount = () => (WK.data ? `${WK.data.length} 个` : '');

  async function cancel(id) {
    const w = list().find((x) => x.id === id);
    const row = document.querySelector(`.wk-row[data-wk="${CSS.escape(id)}"]`);
    row?.classList.add('gone');
    try {
      const r = await request({ t: 'wakes', op: 'cancel', id }, 10000);
      WK.data = r?.wakes ?? list().filter((x) => x.id !== id);
      paint();
      toast(w?.src === 'follow' ? '回头看取消了' : w?.src === 'todo' ? '这条待办到点不叫 Awen 了' : '删掉了', '', { label: '撤销', fn: () => undo(id) });
    } catch (err) {
      row?.classList.remove('gone');
      toast('没删成：' + (err?.message || err), 'error');
    }
  }
  async function undo(id) {
    try {
      const r = await request({ t: 'wakes', op: 'undo', id }, 10000);
      WK.data = r?.wakes ?? WK.data;
      paint();
    } catch (err) {
      toast('撤销失败：' + (err?.message || err), 'error');
    }
  }

  document.addEventListener('click', (ev) => {
    const t = ev.target.closest?.('[data-wk-filter],[data-wk-del],[data-wk-toggle]');
    if (!t || ev.target.closest('a')) return;
    const d = t.dataset;
    if (d.wkFilter) { WK.filter = d.wkFilter; paint(); return; }
    if (d.wkToggle) { WK.open.has(d.wkToggle) ? WK.open.delete(d.wkToggle) : WK.open.add(d.wkToggle); t.closest('.wk-row')?.classList.toggle('open'); return; }
    if (d.wkDel) {
      const w = list().find((x) => x.id === d.wkDel);
      if (!w) return;
      const desc = w.src === 'follow' ? '这个事项到点不会再叫 Awen 回头看'
        : w.daily ? `以后每天 ${w.daily} 不会再叫 Awen。要是你规矩里写了这个节奏，她之后可能会重新挂上，彻底不要就顺手改规矩`
          : `${whenText(w)} 不会再叫 Awen`;
      setConfirm(`${delLabel(w)}「${gistText(titleOf(w) || w.note, 24)}」？`, delLabel(w), desc, () => cancel(w.id));
    }
  });
  // 待办 / 唤醒有变化（ws 的 todos 消息）：在这页上就重新拿一次
  const hook = () => {
    const T = window.AwenTodo;
    if (!T || T.__wk) return;
    const on = T.onList;
    T.onList = (m) => { on(m); if (onPage()) load(true); else WK.data = null; };
    T.__wk = true;
  };
  hook();
})();
