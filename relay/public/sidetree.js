// 左栏事项树 / 手机事项列表的工人子行、“工人和电脑”按电脑分组（方案 A：保持树形，细化层级、状态、收起）。
// 状态不只靠颜色：每种状态一个形状图标 + 文字（在跑 / 等你 / 出错 / 做完 / 排队 / 等待中）。
// app.js 只调这里的函数拼 HTML；展开 / 收起的状态也记在这里（S 在 app.js 里，点击走 ORCH_ACTIONS）。
(function () {
  const LABEL = { run: '在跑', wait: '等你', failed: '出错', done: '做完', queued: '排队', waiting: '等待中', idle: '' };
  const RANK = { wait: 0, failed: 1, run: 2, queued: 3, waiting: 4, done: 5, idle: 6 };
  const PATHS = {
    run: '<circle cx="8" cy="8" r="5.5" stroke-dasharray="22 13" class="spin"/>',
    wait: '<circle cx="8" cy="8" r="6.5" fill="currentColor" stroke="none"/><path d="M8 4.6v4.2" stroke="#fff" stroke-width="1.8"/><circle cx="8" cy="11.3" r="1" fill="#fff" stroke="none"/>',
    failed: '<circle cx="8" cy="8" r="6.5" fill="currentColor" stroke="none"/><path d="m5.6 5.6 4.8 4.8m0-4.8-4.8 4.8" stroke="#fff" stroke-width="1.7"/>',
    done: '<path d="m3.5 8.4 2.9 2.9 6.1-6.3" stroke-width="2"/>',
    waiting: '<circle cx="8" cy="8" r="6"/><path d="M8 4.8V8l2.2 1.4"/>',
    queued: '<circle cx="8" cy="8" r="6" stroke-dasharray="2.2 2.2"/>',
    idle: '<circle cx="8" cy="8" r="3" fill="currentColor" stroke="none"/>',
  };
  const stOf = (st) => (PATHS[st] ? st : 'idle');
  /** 状态图标（形状区分，颜色跟状态） */
  const icon = (st) =>
    `<svg class="sti sti-${stOf(st)}" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" aria-hidden="true">${PATHS[stOf(st)]}</svg>`;
  /** 状态胶囊：图标 + 文字；compactDone 时“做完”只画对勾（左栏窄，给标题留地方） */
  function chip(st, { compactDone = false } = {}) {
    st = stOf(st);
    if (st === 'idle') return '';
    if (compactDone && st === 'done') return `<span class="stc stc-done stc-ic" title="做完了" aria-label="做完了">${icon(st)}</span>`;
    return `<span class="stc stc-${st}" aria-label="${LABEL[st]}">${icon(st)}<span>${LABEL[st]}</span></span>`;
  }
  /** 一组状态里最要紧的那个 */
  const worst = (sts) => sts.slice().sort((a, b) => (RANK[a] ?? 9) - (RANK[b] ?? 9))[0] ?? 'idle';
  /** 收起时事项右边的小计数：出错 / 等你的带图标，其余只写个数 */
  function count(sts) {
    if (!sts.length) return '';
    const w = worst(sts);
    return `<span class="side-tcnt" title="${sts.length} 个会话">${w === 'failed' || w === 'wait' ? icon(w) : ''}${sts.length}</span>`;
  }
  /** 手机：事项卡片右侧的“N 个工人 ⌄ / 收起 ⌃”胶囊 */
  function pill(tid, sts, open, esc) {
    const w = worst(sts);
    return `<button class="tl-ws${open ? ' open' : ''}" data-action="tl-ws" data-tid="${esc(tid)}" aria-expanded="${open}" title="${open ? '收起会话' : '展开会话'}">${
      open ? '<span>收起</span>' : `<span class="tl-wsn">${w === 'failed' || w === 'wait' ? icon(w) : ''}${sts.length} 个会话</span>`
    }<svg class="tl-wsc" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${open ? 'm6 15 6-6 6 6' : 'm6 9 6 6 6-6'}"/></svg></button>`;
  }
  /** “工人和电脑”折叠条右边：N 等你 · M 在跑 */
  function foldSum(nWait, nRun) {
    return `${nWait ? `<span class="fs-w">${icon('wait')}${nWait} 等你</span>` : ''}${nRun ? `<span class="fs-r">${icon('run')}${nRun} 在跑</span>` : ''}`;
  }
  /** 一台电脑右边的统计：等你、在跑、共几个 */
  function machStats(sts, total) {
    const nw = sts.filter((s) => s === 'wait' || s === 'failed').length;
    const nr = sts.filter((s) => s === 'run').length;
    return `<span class="side-mst">${nw ? `<span class="fs-w">${icon('wait')}${nw}</span>` : ''}${nr ? `<span class="fs-r">${icon('run')}${nr}</span>` : ''}<span class="side-mn">${total} 个</span></span>`;
  }
  /** 按要紧程度排：等你、出错、在跑在前 */
  const byRank = (statusOf) => (a, b) => (RANK[statusOf(a)] ?? 9) - (RANK[statusOf(b)] ?? 9) || b.updatedAt - a.updatedAt;

  // 手机事项列表：展开了哪些事项（只在这次打开页面期间记住）、刚看过哪一行（从详情返回时高亮）
  const mExp = new Set();
  let seen = null;
  document.addEventListener(
    'click',
    (e) => {
      const a = e.target.closest?.('.task-home a.tline, .task-home a.tl-kid');
      if (a) seen = a.getAttribute('href');
    },
    true,
  );

  /** 手机事项列表的一个事项：原来的一行 + 右侧工人胶囊 + 展开的工人子行（用 app.js 的全局函数） */
  function taskItem(t, opts) {
    /* global taskLineHtml, taskSessions, sessStatus, shortTitle, esc, PENDING_SHORT, timeAgo */
    const ss = taskSessions(t).filter((s) => !s.archivedAt);
    const href = '#/t/' + t.id;
    const line = taskLineHtml(t, opts); // opts：灰字、项目名（quietlist.js）
    if (t.direct || !ss.length) return `<div class="tl-item${seen === href ? ' seen' : ''}">${line}</div>`;
    const open = mExp.has(t.id);
    const kids = !open ? '' : `<div class="tl-kids">${ss
      .map((s) => {
        const st = sessStatus(s);
        const h = '#/s/' + s.id;
        const meta = s.pending ? `${s.pending.held ? '等 Awen 定' : PENDING_SHORT[s.pending.kind] ?? '等你'}：${AwenCardMd.plain(s.pending.text).split('\n')[0]}` : timeAgo(s.updatedAt);
        return `<a class="tl-kid${seen === h ? ' seen' : ''}" href="${esc(h)}"><span class="tl-kmain"><span class="tl-kt">${esc(shortTitle(s.title))}</span><small>${esc(meta)}</small></span>${chip(st)}</a>`;
      })
      .join('')}</div>`;
    return `<div class="tl-item has-ws${open ? ' open' : ''}${seen === href ? ' seen' : ''}"><div class="tl-head">${line}${pill(t.id, ss.map(sessStatus), open, esc)}</div>${kids}</div>`;
  }
  const collapseAllBtn = () => (mExp.size ? '<button class="link small tl-collapse" data-action="tl-ws" data-tid="*">全部收起</button>' : '');

  window.AwenSide = {
    LABEL, icon, chip, worst, count, pill, foldSum, machStats, byRank, mExp, taskItem, collapseAllBtn,
    get seen() { return seen; },
    set seen(v) { seen = v; },
  };
})();
