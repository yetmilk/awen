'use strict';

// ============ 设置 › 自动唤醒（12-21 用户选方案 A，稿子见 docs/proposals/awen-wakes/） ============
// 会叫醒 Awen 的定时都在这一页：Awen 挂的（待办 / 提醒 / 事项复查）、待办上设的叫醒、事项上的回头看。能看、能删（删完能撤销）。
// 数据走 ws：{ t: 'wakes', op: 'list' | 'cancel' | 'undo' }（relay/src/wakeboard.ts）。
// settings.js 只留接线（sub === 'wakes' 调 wkSettingsPage）；本文件在 app.js 之后加载，用到的全局函数都在调用时才取。
(() => {
  if (typeof ICONS !== 'undefined' && !ICONS.alarm) ICONS.alarm = '<circle cx="12" cy="13" r="8"/><path d="M12 9v4l2 2M5 3 2 6M19 3l3 3"/>';
  if (typeof ICONS !== 'undefined' && !ICONS.trash) ICONS.trash = '<path d="M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3"/>';
  const WK = { data: null, quota: null, loading: false, err: '', filter: 'all', open: new Set() };
  window.WK = WK;
  const KIND = { watch: ['wk-follow', '事项复查'], todo: ['wk-todo', '待办'], other: ['wk-other', '提醒'], follow: ['wk-follow', '事项回头看'] };
  const SRC = { user: '我的定时', system: '系统默认', legacy: '旧定时 · 占自主名额', awen: 'Awen 自主' };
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
  // cron 的：周期是“某几天 某个钟点”的，左边大字写钟点、下面写哪几天（每周一 / 工作日 / 每月 1 号）；别的写“定期”，周期写在下面那行
  const cronSplit = (w) => (w.repeat || '').match(/^(.+?) (\d{2}:\d{2})$/);
  const whenHtml = (w) => w.daily ? `<b>${esc(w.daily)}</b><span>每天</span>`
    : w.cron ? (cronSplit(w) ? `<b>${esc(cronSplit(w)[2])}</b><span>${esc(cronSplit(w)[1])}</span>` : `<b class="sm">定期</b>`)
    : w.after === 'restart' ? `<b>重启后</b><span>${esc(w.machineName || '电脑端')}</span>`
      : `<b>${w.at ? hm(w.at) : '—'}</b><span>${w.at ? dayText(w.at) : ''}</span>`;
  const whenText = (w) => w.daily ? `每天 ${w.daily}` : w.cron ? (w.repeat || w.cron) : w.after === 'restart' ? `电脑端「${w.machineName || ''}」重启后` : w.at ? `${dayText(w.at)} ${hm(w.at)}` : '';
  const titleOf = (w) => w.kind === 'watch' && w.taskTitle ? w.taskTitle : w.src === 'todo' ? `待办「${w.todoTitle || ''}」到点` : w.src === 'follow' ? `事项${w.taskNo ? ' #' + w.taskNo : ''}「${w.taskTitle || ''}」回头看` : '';
  const delLabel = (w) => w.src === 'follow' ? '取消回头看' : w.src === 'todo' ? '不叫了' : '删除';
  const srcHtml = (w) => {
    const parts = [];
    if (w.taskId) parts.push(`<a href="#/t/${encodeURIComponent(w.taskId)}">打开事项 ›</a>`);
    if (w.src === 'todo') parts.push('这条待办上设的');
    else if (w.src === 'awen') parts.push(`${(w.source && SRC[w.source]) || 'Awen 挂的'}${w.todoTitle ? ` · 关于「${esc(w.todoTitle)}」` : ''}`);
    return parts.join(' · ');
  };
  const claimBtn = (w) => (w.src === 'awen' && (w.source === 'legacy' || w.source === 'awen') ? `<button type="button" class="wk-claim" data-wk-claim="${esc(w.id)}">设为我的定时</button>` : '');
  const list = () => WK.data ?? [];
  const counts = () => ({ all: list().length, watch: list().filter(w => w.kind === 'watch').length, todo: list().filter((w) => w.kind === 'todo').length, other: list().filter((w) => w.kind === 'other').length, follow: list().filter((w) => w.kind === 'follow').length });

  function rowHtml(w) {
    const t = titleOf(w);
    return `<div class="wk-row${WK.open.has(w.id) ? ' open' : ''}" data-wk="${esc(w.id)}">
      <div class="wk-when">${whenHtml(w)}</div>
      <div class="wk-bd" data-wk-toggle="${esc(w.id)}">${t ? `<div class="wk-tt">${esc(t)}</div>` : ''}<div class="wk-nt${t ? ' sub' : ''}">${esc(w.note || '（没写备注）')}</div>
        <div class="wk-mt">${WK.filter === 'all' ? `<span class="wk-tag ${KIND[w.kind][0]}">${KIND[w.kind][1]}</span>` : ''}${w.cron && !cronSplit(w) ? `<span class="wk-rep">${esc(w.repeat || w.cron)}</span>` : ''}${w.next && (w.daily || w.cron) ? `<span class="wk-next">下次 ${dayText(w.next)} ${hm(w.next)}</span>` : ''}<span>${srcHtml(w)}</span>${claimBtn(w)}</div></div>
      <button type="button" class="wk-del" data-wk-del="${esc(w.id)}" aria-label="${delLabel(w)}" title="${delLabel(w)}">${ic('trash')}<span>${delLabel(w)}</span></button></div>`;
  }
  function bodyHtml() {
    if (!WK.data) return `<p class="muted small sg-empty">${WK.err ? esc(WK.err) : '正在读取…'}</p>`;
    const c = counts();
    const fs = [['all', '全部'], ['todo', '待办'], ['other', '提醒'], ['watch', '事项复查'], ['follow', '事项回头看']];
    const v = list().filter((w) => WK.filter === 'all' || w.kind === WK.filter);
    const daily = v.filter((w) => w.daily), cron = v.filter((w) => w.cron), once = v.filter((w) => !w.daily && !w.cron);
    const grp = (title, sub, xs) => xs.length ? `<h2 class="wk-gh">${title}<small>${sub}</small></h2><div class="list sg-list wk-list">${xs.map(rowHtml).join('')}</div>` : '';
    const sys = WK.filter === 'all' || WK.filter === 'todo'
      ? `<h2 class="wk-gh">系统自动的</h2><div class="list sg-list wk-list"><div class="wk-row"><div class="wk-when"><b class="sm">有变化时</b></div><div class="wk-bd"><div class="wk-tt">待办的前置做完、关联事项做完待验收、你改了截止</div><div class="wk-nt sub">系统叫 Awen 看要不要重排，一天最多 6 次。这个不能删。</div><div class="wk-mt"><span class="wk-tag wk-todo">待办</span></div></div></div></div>` : '';
    const q = WK.quota;
    const quotaBar = q && (q.used > 0 || q.legacy > 0)
      ? `<div class="wk-quota${q.used >= q.max ? ' full' : ''}">Awen 自主回查 ${q.used}/${q.max}${q.legacy ? `（含 ${q.legacy} 条旧定时，点「设为我的定时」可释放名额）` : ''}</div>` : '';
    return `<div class="wk-seg" role="tablist">${fs.map(([k, l]) => `<button type="button" class="wk-chip${WK.filter === k ? ' on' : ''}" data-wk-filter="${k}">${l}<span>${c[k]}</span></button>`).join('')}<span class="wk-total">共 ${c.all} 个</span></div>${quotaBar}
      <div class="wk-fade">${v.length ? grp('每天', `${daily.length} 个`, daily) + grp('定期', `${cron.length} 个`, cron) + grp('只叫一次', '叫过就没了', once) : `<div class="list sg-list"><p class="muted small sg-empty">${WK.filter === 'all' ? '现在没有挂着的定时' : '这一类现在没有'}</p></div>`}${sys}</div>`;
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
      if (r?.quota) WK.quota = r.quota;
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
      if (r?.quota) WK.quota = r.quota;
      paint();
      toast(w?.src === 'follow' ? '回头看取消了' : w?.src === 'todo' ? '这条待办到点不叫 Awen 了' : '删掉了', '', { label: '撤销', fn: () => undo(id) });
    } catch (err) {
      row?.classList.remove('gone');
      toast('没删成：' + (err?.message || err), 'error');
    }
  }
  async function setSource(id, source, undoable = false) {
    try {
      const r = await request({ t: 'wakes', op: 'source', id, source }, 10000);
      WK.data = r?.wakes ?? WK.data;
      if (r?.quota) WK.quota = r.quota;
      paint();
      if (undoable) toast('已设为我的定时，不占自主名额', '', { label: '撤销', fn: () => setSource(id, 'awen') });
      else toast(source === 'user' ? '已设为我的定时' : '已改回自主回查');
    } catch (err) {
      toast('没改成功：' + (err?.message || err), 'error');
    }
  }
  async function undo(id) {
    try {
      const r = await request({ t: 'wakes', op: 'undo', id }, 10000);
      WK.data = r?.wakes ?? WK.data;
      if (r?.quota) WK.quota = r.quota;
      paint();
    } catch (err) {
      toast('撤销失败：' + (err?.message || err), 'error');
    }
  }

  document.addEventListener('click', (ev) => {
    const t = ev.target.closest?.('[data-wk-filter],[data-wk-del],[data-wk-claim],[data-wk-toggle]');
    if (!t || ev.target.closest('a')) return;
    const d = t.dataset;
    if (d.wkFilter) { WK.filter = d.wkFilter; paint(); return; }
    if (d.wkClaim) { setSource(d.wkClaim, 'user', true); return; }
    if (d.wkToggle) { WK.open.has(d.wkToggle) ? WK.open.delete(d.wkToggle) : WK.open.add(d.wkToggle); t.closest('.wk-row')?.classList.toggle('open'); return; }
    if (d.wkDel) {
      const w = list().find((x) => x.id === d.wkDel);
      if (!w) return;
      const desc = w.src === 'follow' ? '这个事项到点不会再叫 Awen 回头看'
        : w.daily || w.cron ? `以后${w.daily ? `每天 ${w.daily}` : whenText(w)} 不会再叫 Awen。要是你规矩里写了这个节奏，她之后可能会重新挂上，彻底不要就顺手改规矩`
          : `${whenText(w)} 不会再叫 Awen`;
      setConfirm(`${delLabel(w)}「${gistText(titleOf(w) || w.note, 24)}」？`, delLabel(w), desc, () => cancel(w.id));
    }
  });
  // 待办 / 唤醒有变化（ws 的 todos 消息）：在这页上就重新拿一次
  const hook = () => {
    const T = window.AwenTodo;
    if (!T || T.__wk) return;
    const on = T.onList;
    T.onList = (m) => { on(m); if (onPage()) load(true); else { WK.data = null; WK.at = 0; } }; // 清了就得让下次能马上重新拿
    T.__wk = true;
  };
  hook();
})();
