// 事项页标题栏下面那一条：现在的目标、终点（跟着 AI 按你的话改的实时变），改过名的再轻标“原名：…”。
// 曾用名（task.prevTitles，改标题时 relay 留下的旧标题，新的在前）：搜索时按旧名也能找到并标出“原名：…”。
(() => {
  const H = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
  const prevs = (t) => (Array.isArray(t?.prevTitles) ? t.prevTitles.filter((x) => typeof x === 'string' && x.trim()) : []);

  /** 关键词 q（已转小写）命中的那个曾用名；当前标题已经命中、或都没命中就是 '' */
  function hitPrev(t, q, cur = '') {
    if (!q || String(cur).toLowerCase().includes(q)) return '';
    return prevs(t).find((p) => p.toLowerCase().includes(q)) ?? '';
  }

  /** 搜索结果里跟在标题后面的“原名：…”（关键词加粗） */
  function hitHtml(prev, q) {
    if (!prev) return '';
    const i = q ? prev.toLowerCase().indexOf(q) : -1;
    const body = i < 0 ? H(prev) : `${H(prev.slice(0, i))}<b>${H(prev.slice(i, i + q.length))}</b>${H(prev.slice(i + q.length))}`;
    return `<span class="tt-hit" title="原名：${H(prev)}">原名：${body}</span>`;
  }

  /** 事项页标题下面那一行：最近一次的旧名；改过不止一次的鼠标停上去看全部 */
  function prevHtml(t) {
    const p = prevs(t);
    if (!p.length) return '';
    const all = p.length > 1 ? `更早：${p.slice(1).join('、')}` : '';
    return `<div class="tt-prev" title="${H(['原名：' + p[0], all].filter(Boolean).join('\n'))}"><span>原名：${H(p[0])}</span>${p.length > 1 ? `<small>等 ${p.length} 个</small>` : ''}</div>`;
  }

  const ENDPOINT = { deploy: '上线', main: '合进主分支', self: '按项目流程交付', local: '只在本地' };
  /** 展开看完整目标的事项（点那一条切换） */
  const open = new Set();

  /** 目标 + 终点那一行：目标一行截断，点开看全文；没有终点的（普通对话、别人授权的型号）不显示终点 */
  function metaHtml(t) {
    const goal = String(t?.goal ?? '').trim();
    const ep = t?.handoff?.endpoint && ENDPOINT[t.handoff.endpoint];
    const wide = open.has(t.id);
    return `<div class="tt-meta${wide ? ' open' : ''}" data-tid="${H(t.id)}" role="button" tabindex="0" aria-expanded="${wide}" title="${wide ? '收起' : '点开看完整目标'}">
      <span class="tt-k">目标</span><span class="tt-goal${goal ? '' : ' none'}">${goal ? H(goal) : '还没写'}</span>
      ${ep ? `<span class="tt-ep"><span class="tt-k">终点</span>${H(ep)}${t.discussing ? '<small>（讨论中）</small>' : ''}</span>` : ''}</div>`;
  }

  /** 执行会话页（直接对话的事项）：标题栏下面放 / 更新 / 去掉那一条 */
  function paintBar(t) {
    const bar = document.querySelector('.session > header.bar');
    if (!bar) return;
    let el = document.getElementById('s-prev');
    const html = t ? metaHtml(t) + prevHtml(t) : '';
    if (!html) return void el?.remove();
    if (!el) {
      el = document.createElement('div');
      el.id = 's-prev';
      el.className = 's-prev';
      el.addEventListener('click', (e) => {
        const m = e.target.closest('.tt-meta');
        if (!m) return;
        const id = m.dataset.tid;
        open.has(id) ? open.delete(id) : open.add(id);
        el.__t && paintBar(el.__t);
      });
      el.addEventListener('keydown', (e) => (e.key === 'Enter' || e.key === ' ') && e.target.closest('.tt-meta') && (e.preventDefault(), e.target.click()));
      bar.after(el);
    }
    el.__t = t;
    if (el.__html !== html) el.innerHTML = el.__html = html;
  }

  window.AwenTitles = { hitPrev, hitHtml, prevHtml, metaHtml, paintBar };
})();
