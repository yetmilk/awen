'use strict';

// ============ 快速查询（秘书的 quick_query，见 relay/src/quickquery.ts） ============
// 秘书聊天里“正在查”的那条（sup_msg，quick.state = running，没有正文）：接在 Awen 这一轮的话下面，只显示一行状态
// “在「电脑」上查 · 0:32”（转圈、计时）；查完（同一个查询后面有了结果：看不见的 quick_back，或兜底发的模板那条）变成“查过了 · 2 分 10 秒”。
// 失败 / 超时 / 只读查不了的不再误显示成“查过了”，而是显示“没查成 / 查超时了 / 只读查不了”。
// 只读查不完、系统自动转成事项接着查的（结果 state = tasked）：变成“已转事项继续查 · #395”（编号能点进事项），
// 事项查完一轮交回来 / 事项关了，再变成“查完了”。
// 连续触发的多条查询状态行会自动合并折叠成一条紧凑状态行（.qgroup），不再刷出多条带独立 Awen 头像的状态行；点开可逐条查看过程。
// 点开：一步步查了什么（读了哪些文件、跑了哪些命令，从查询会话里取）、查的什么、【停下，改成事项】（还在查时）。
// 结果交给 Awen（relay/src/quickback.ts），她消化后自己说，就是一条普通的 Awen 消息，不加标签。
// app.js 的 supMsgHtml 调 head(ev, list) 拿状态行，hideBody / hideOptions 让 running 那条不显示正文和按钮行，
// renderSupEvent 收到 quick_back 调 settle(ev)，追加 sup_msg 后调 mergeTail(tl) 合并相邻查询状态行。

(() => {
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
  const clip = (s, n) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

  /** 这条是不是这个查询的结果（看不见的 quick_back，或兜底发的模板那条） */
  const isResult = (e, id) => (e.kind === 'quick_back' && e.id === id) || (e.kind === 'sup_msg' && e.quick?.id === id && e.quick.state !== 'running');
  /** 同一个查询后面的结果那条（按秘书聊天里已有的消息看） */
  function resultOf(list, id, seq) {
    return (list ?? []).find((e) => e.seq > seq && isResult(e, id));
  }
  const finished = (list, id, seq) => !!resultOf(list, id, seq);

  const tasksNow = () => (typeof S !== 'undefined' && Array.isArray(S?.tasks) ? S.tasks : []);
  const supList = () => (typeof S !== 'undefined' ? S.events?.get(S.supervisor?.id) : null) ?? [];

  /**
   * 这个查询现在到哪一步：
   * - null：还没结果（在查）
   * - over：查到了（at 结果到的时间）
   * - failed / timeout / needs_task / skipped：未查成 / 超时 / 只读查不了 / 已取消
   * - tasked：只读查不完已转成事项接着查（taskId；doneAt 事项查完一轮交回来的时间，closed 事项已经关了）。
   * 转事项后的第一条结果（state = tasked，不带 taskResult）只是“转了”，不是查完；之后同一个查询再来一条（事项结论的 quick_back / 兜底模板）才算查完。
   */
  function phaseOf(list, id, seq, tasks = tasksNow()) {
    const rs = (list ?? []).filter((e) => e.seq > seq && isResult(e, id)).sort((a, b) => a.seq - b.seq);
    if (!rs.length) return null;
    const stateOf = (e) => (e.kind === 'quick_back' ? e.state : e.quick.state);
    // 只要后续记录里出现过“转成事项接着查”（state = tasked 且不是最终 taskResult），以转事项阶段为准
    // （兼容系统自动转事项，也兼容查询先回 done/failed 后 Awen 调 create_task 转事项、或用户手动转事项）
    const ti = rs.findIndex((e) => stateOf(e) === 'tasked' && !e.taskResult);
    if (ti < 0) {
      const first = rs[0];
      const st = stateOf(first);
      if (st === 'failed' || st === 'timeout' || st === 'needs_task' || st === 'skipped') {
        return { kind: st, at: first.ts, ...(first.reason ? { reason: first.reason } : {}) };
      }
      return { kind: 'over', at: first.ts };
    }
    const first = rs[ti];
    const taskId = first.taskId ?? first.taskCards?.[0];
    const fin = rs.slice(ti + 1).find((e) => e.taskResult || stateOf(e) === 'tasked');
    const t = taskId ? tasks.find((x) => x.id === taskId) : undefined;
    return { kind: 'tasked', at: first.ts, taskId, task: t, ...(fin ? { doneAt: fin.ts } : {}), ...(t?.status === 'closed' ? { closed: true } : {}) };
  }

  /** 用了多久：“48 秒” / “2 分 10 秒” */
  function took(ms) {
    const s = Math.max(1, Math.round(ms / 1000));
    return s < 60 ? `${s} 秒` : `${Math.floor(s / 60)} 分${s % 60 ? ` ${s % 60} 秒` : '钟'}`;
  }
  /** 计时：“0:32” */
  function clock(ms) {
    const s = Math.max(0, Math.floor(ms / 1000));
    return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
  }

  /** running 的那条：没有正文（Awen 这一轮自己说话） */
  const running = (ev) => !!ev.quick && ev.quick.state === 'running';

  /** 转成的事项能点进去：有编号写编号（“转事项 #395”），还没拿到事项列表时整个词能点（“转事项”） */
  function taskRef(p, words, numWords = words) {
    const a = (label) => (p.taskId ? `<a class="qline-task" href="#/t/${esc(p.taskId)}">${label}</a>` : label);
    return p.task?.no ? `${numWords ? `${numWords} ` : ''}${a(`#${Number(p.task.no)}`)}` : a(words);
  }

  /** 状态行的样子：cls 哪一类（q-live 在查 / q-tasked 转事项接着查 / q-fail 未查成 / q-over 查过了），html 那一行字 */
  function view(p, startTs, old) {
    if (p?.kind === 'tasked') {
      if (p.doneAt) return { cls: 'q-over', html: `查完了 · ${taskRef(p, '转事项')} · 共 ${took(p.doneAt - startTs)}` };
      if (p.closed) return { cls: 'q-over', html: `${taskRef(p, '转成的事项')} 已结束` };
      return { cls: 'q-tasked', html: `已转事项继续查 · ${taskRef(p, '看事项', '')}` };
    }
    if (p?.kind === 'failed') return { cls: 'q-fail', html: `没查成 · ${took(p.at - startTs)}` };
    if (p?.kind === 'timeout') return { cls: 'q-fail', html: `查超时了 · ${took(p.at - startTs)}` };
    if (p?.kind === 'needs_task') return { cls: 'q-fail', html: `只读查不了 · ${took(p.at - startTs)}` };
    if (p?.kind === 'skipped') return { cls: 'q-over', html: '已取消查询' };
    if (p) return { cls: 'q-over', html: `查过了 · ${took(p.at - startTs)}` };
    if (old) return { cls: 'q-over', html: '查过了' };
    return null;
  }

  const endTsOf = (p) => (p?.kind === 'tasked' ? p.doneAt ?? p.at : p?.at);

  // 状态行不带查询原文（那是 Awen 写给查询的话，不是给你看的；点开“查的什么”能看）
  function liveText(q, ev) {
    return `${q.where ? `在「${esc(q.where)}」上查资料` : '在查资料'} · <span class="qline-clock">${clock(Date.now() - ev.ts)}</span>`;
  }

  /** 状态行（只给 running 那条；结果那条是 Awen 的普通消息，不加标签） */
  function head(ev, list) {
    const q = ev.quick;
    if (!running(ev)) return '';
    const p = phaseOf(list, q.id, ev.seq);
    const old = !p && Date.now() - ev.ts > 30 * 60_000; // 很久以前的、结果没在已加载的消息里：不再转圈
    const v = view(p, ev.ts, old);
    const live = !v;
    const spin = live ? '<span class="spinner" aria-hidden="true"></span>' : '';
    const stop = live && ev.options?.length
      ? `<button class="link qline-stop" data-action="sup-opt" data-seq="${ev.seq}" data-i="0">${esc(ev.options[0].label)}</button>`
      : '';
    const endAt = endTsOf(p);
    return `<details class="qline ${v ? v.cls : 'q-live'}${q.alone ? ' q-alone' : ''}" data-quick-head="${esc(q.id)}" data-quick-seq="${ev.seq}" data-quick-at="${ev.ts}"${q.where ? ` data-quick-where="${esc(q.where)}"` : ''}${endAt ? ` data-quick-end="${endAt}"` : ''}>
      <summary>${spin}<span class="qline-t">${v ? v.html : liveText(q, ev)}</span><span class="qline-more" aria-hidden="true"></span></summary>
      <div class="qline-body"><div class="qline-steps" data-quick-steps="${esc(q.id)}"><span class="qline-muted">正在取过程…</span></div>
        <details class="qline-q"><summary>查的什么</summary><div class="qline-qtext">${esc(q.q)}</div></details>${stop}</div></details>`;
  }

  /** 刷新外层连续查询合并组（.qgroup）的紧凑单行摘要 */
  function syncGroup(msgEl) {
    const g = msgEl?.querySelector?.(':scope > details.qgroup');
    if (!g) return;
    const items = [...g.querySelectorAll(':scope > .qgroup-list > details.qline')];
    const n = items.length;
    if (!n) return;
    const live = items.filter((x) => x.classList.contains('q-live'));
    const tasked = items.filter((x) => x.classList.contains('q-tasked'));
    const fail = items.filter((x) => x.classList.contains('q-fail'));
    const over = items.filter((x) => x.classList.contains('q-over'));
    const starts = items.map((x) => Number(x.dataset.quickAt || 0)).filter(Boolean);
    const ends = items.map((x) => Number(x.dataset.quickEnd || 0)).filter(Boolean);
    const startMin = starts.length ? Math.min(...starts) : 0;
    const endMax = ends.length ? Math.max(...ends) : 0;
    const span = startMin && endMax && endMax >= startMin ? endMax - startMin : 0;

    let cls = 'q-over';
    let html = '';
    let showSpin = false;
    if (live.length) {
      cls = 'q-live';
      showSpin = true;
      const cur = live[live.length - 1];
      const where = cur.dataset.quickWhere;
      const at = Number(cur.dataset.quickAt || Date.now());
      html = `${where ? `在「${esc(where)}」上查资料` : '在查资料'} · <span class="qline-clock">${clock(Date.now() - at)}</span> · 第 ${n} 次`;
    } else if (tasked.length) {
      cls = 'q-tasked';
      const cur = tasked[tasked.length - 1];
      const a = cur.querySelector(':scope > summary .qline-task');
      const refHtml = a ? a.outerHTML : '';
      html = `已转事项继续查${refHtml ? ` · ${refHtml}` : ''} · 共 ${n} 次查询`;
    } else if (fail.length === n) {
      cls = 'q-fail';
      html = `没查成 · 共 ${n} 次${span ? ` · ${took(span)}` : ''}`;
    } else if (fail.length > 0 && over.length > 0) {
      cls = 'q-over';
      html = `查过了 · 共 ${n} 次（${fail.length} 次未成）${span ? ` · ${took(span)}` : ''}`;
    } else {
      cls = 'q-over';
      html = `查过了 · 共 ${n} 次${span ? ` · ${took(span)}` : ''}`;
    }

    for (const c of ['q-live', 'q-tasked', 'q-fail', 'q-over']) g.classList.toggle(c, c === cls);
    const sum = g.querySelector(':scope > summary');
    if (!sum) return;
    const spin = sum.querySelector(':scope > .spinner');
    if (showSpin && !spin) sum.insertAdjacentHTML('afterbegin', '<span class="spinner" aria-hidden="true"></span>');
    else if (!showSpin && spin) spin.remove();
    const t = sum.querySelector(':scope > .qline-t');
    if (t && t.innerHTML !== html) t.innerHTML = html;
  }

  /** 判断一条时间线元素是不是纯快速查询状态行（无正文、无操作栏） */
  const isPureQuickMsg = (el) =>
    !!el &&
    el.classList?.contains('sup-quick') &&
    el.hasAttribute?.('data-no-qa') &&
    (!!el.querySelector?.(':scope > details.qline') || !!el.querySelector?.(':scope > details.qgroup'));

  /**
   * 合并时间线末尾相邻的纯快速查询状态行：
   * 连续触发 2 次及以上 quick_query（中间没有用户消息或 Awen 正文回复）时，
   * 收拢到同一条紧凑状态行（.qgroup），不再刷出多条带独立 Awen 头像的状态行；
   * 仅 1 条时保持原本单行 .qline 样式不变。
   */
  function mergeTail(tl) {
    if (!tl || !tl.children) return;
    const kids = [...tl.children].filter((x) => x.id !== 'working');
    if (kids.length < 2) return;
    const cur = kids[kids.length - 1];
    const prev = kids[kids.length - 2];
    if (!isPureQuickMsg(cur) || !isPureQuickMsg(prev)) return;

    const curLine = cur.querySelector(':scope > details.qline');
    if (!curLine) return;

    let g = prev.querySelector(':scope > details.qgroup');
    if (!g) {
      const firstLine = prev.querySelector(':scope > details.qline');
      if (!firstLine) return;
      const alone = firstLine.classList.contains('q-alone');
      firstLine.classList.remove('q-alone');
      prev.classList.add('sup-qgroup');
      if (alone) prev.classList.add('q-alone-group');
      const doc = tl.ownerDocument ?? document;
      g = doc.createElement('details');
      g.className = `qline qgroup${alone ? ' q-alone' : ''}`;
      g.innerHTML = '<summary><span class="qline-t"></span><span class="qline-more" aria-hidden="true"></span></summary><div class="qgroup-list"></div>';
      const listEl = g.querySelector('.qgroup-list');
      firstLine.replaceWith(g);
      listEl.appendChild(firstLine);
    }

    curLine.classList.remove('q-alone');
    g.querySelector(':scope > .qgroup-list').appendChild(curLine);
    cur.remove();
    syncGroup(prev);
  }

  /** 按现在的消息和事项状态更新一行（extra：刚到、可能还没进列表的那条） */
  function refresh(h, extra) {
    const seq = Number(h.dataset.quickSeq);
    let list = supList();
    if (extra && !list.some((e) => e.seq === extra.seq)) list = [...list, extra];
    const p = phaseOf(list, h.dataset.quickHead, seq);
    const v = view(p, Number(h.dataset.quickAt), false);
    if (!v) return;
    const endAt = endTsOf(p);
    if (endAt) h.dataset.quickEnd = String(endAt);
    const wasLive = h.classList.contains('q-live');
    for (const c of ['q-live', 'q-tasked', 'q-fail', 'q-over']) h.classList.toggle(c, c === v.cls);
    if (wasLive) {
      h.querySelector(':scope > summary .spinner')?.remove();
      h.querySelector('.qline-stop')?.remove();
    }
    const t = h.querySelector(':scope > summary .qline-t');
    if (t && t.innerHTML !== v.html) t.innerHTML = v.html;
    if (wasLive && h.open) loadSteps(h);
    const grp = h.closest?.('.sup-qgroup');
    if (grp) syncGroup(grp);
  }

  /** 结果到了：之前那行改成“查过了 · 用时” / “没查成 · 用时” / “已转事项继续查”，收起停下按钮 */
  function settle(ev) {
    const q = ev.kind === 'quick_back' ? { id: ev.id, state: ev.state } : ev.quick;
    if (!q || q.state === 'running') return;
    setTimeout(() => {
      for (const h of document.querySelectorAll(`[data-quick-head="${CSS.escape(q.id)}"]`)) {
        if (Number(h.dataset.quickSeq) >= ev.seq) continue;
        if ((h.classList.contains('q-over') || h.classList.contains('q-fail')) && q.state !== 'tasked') continue;
        refresh(h, ev);
      }
    }, 0);
  }

  /** 一步的说法：读了哪个文件、跑了什么命令 */
  function stepText(e) {
    const i = e.input ?? {};
    const short = (p) => String(p ?? '').split(/[\\/]/).filter(Boolean).slice(-2).join('/');
    switch (e.name) {
      case 'Read': return `看 ${short(i.file_path)}`;
      case 'Glob': return `找文件 ${i.pattern ?? ''}`;
      case 'Grep': return `搜 “${i.pattern ?? ''}”`;
      case 'WebFetch': return `看网页 ${String(i.url ?? '').replace(/^https?:\/\//, '').split('/')[0]}`;
      case 'WebSearch': return `搜网页 “${i.query ?? ''}”`;
      case 'Bash':
      case 'PowerShell': {
        const cmd = String(i.command ?? '').replace(/^\S*(?:ba|z)?sh\s+-l?c\s+/, '').replace(/^(['"])([\s\S]*)\1$/, '$2');
        return i.description ? String(i.description) : `跑 ${cmd}`;
      }
      case 'TodoWrite': return '';
      default: return e.name.startsWith('mcp__errand__') ? '' : e.name.replace(/^mcp__/, '').replace(/__/g, ' · ');
    }
  }

  /** 取查询工人的过程（它的会话），列在展开的那块里 */
  async function loadSteps(h) {
    const box = h.querySelector('[data-quick-steps]');
    if (!box || typeof request !== 'function') return;
    try {
      const { events } = await request({ t: 'history', sessionId: h.dataset.quickHead, limit: 300 });
      const steps = (events ?? []).filter((e) => e.kind === 'tool').map(stepText).filter(Boolean);
      const live = h.classList.contains('q-live');
      box.innerHTML = steps.length
        ? `<ol>${steps.map((s, k) => `<li${live && k === steps.length - 1 ? ' class="cur"' : ''}>${esc(clip(s, 90))}</li>`).join('')}</ol>`
        : `<span class="qline-muted">${live ? '刚开始查…' : '没有用到文件和命令'}</span>`;
    } catch {
      box.innerHTML = '<span class="qline-muted">过程取不到了</span>';
    }
  }

  // 点开时取过程；还在查的每秒走表、开着的每 3 秒刷新一次过程；转成事项接着查的每秒对一下事项（编号、关没关）
  document.addEventListener('toggle', (e) => {
    const h = e.target;
    if (h instanceof HTMLElement && h.matches?.('details.qline[data-quick-head]') && h.open) loadSteps(h);
  }, true);
  let tick = 0;
  setInterval(() => {
    tick++;
    for (const h of document.querySelectorAll('details.qline.q-live[data-quick-head]')) {
      const c = h.querySelector(':scope > summary .qline-clock');
      if (c) c.textContent = clock(Date.now() - Number(h.dataset.quickAt));
      if (h.open && tick % 3 === 0) loadSteps(h);
    }
    for (const g of document.querySelectorAll('.sup-qgroup')) {
      if (g.querySelector(':scope > details.qgroup.q-live')) syncGroup(g);
    }
    for (const h of document.querySelectorAll('details.qline.q-tasked[data-quick-head]')) refresh(h);
  }, 1000);

  /** 按钮的提示 */
  function tip(o) {
    return o.quick.act === 'task' ? '开一个事项接着办（带上已经查到的）' : '不开事项';
  }

  /** running 那条：按钮在展开的那块里，不再单独一行 */
  const hideOptions = (ev) => running(ev);
  /** running 那条：不显示正文（老消息里的“我先只读查一下……”也不显示） */
  const hideBody = (ev) => running(ev);

  window.awenQuick = { head, settle, tip, hideOptions, hideBody, finished, phaseOf, mergeTail, syncGroup };
})();
