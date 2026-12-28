'use strict';
// “在等”不再摊给用户（2026-12-24，用户定稿第 2 版，docs/proposals/watch-quiet/）：
// - 列表和左栏只把“在跑”的摊开；等别人 / 等时间 / 等 Awen / 停了 / 观察中收进「Awen 在盯着」，用户暂停、先放着、聊到一半的收进「已暂停」，默认都收起、不标红。
// - 等用户定的照常列在自己项目下面、不折叠，只用灰字标“等你”，不标红（红点只在「待你处理」）。没关闭的事项在左栏恰好出现一次。
// - 左栏收在各自项目下面；全部事项里每行写项目名。
// - 关了、还挂着复查的算做完：列表和事项页写“今天 17:48 再核对一次”，事项页能点「不用核对了」。
// app.js / projpage.js 只调这里；分组 where()、文字 trim()/when() 是纯逻辑，relay/src/quietlist.test.ts 用 vm 测。
(function (root) {
  /* global S, esc, ic, AwenBoard, AwenProj, AwenSide, needsItems, taskState, taskParked, taskWatching, taskPending, taskSessions, sysWaiting, boardHhmm, timeAgo, request, toast, scheduleShell, render, route, updateSessionHeader */

  const LABEL = { watch: 'Awen 在盯着', paused: '已暂停' };

  /**
   * 一件事项放哪：run 在跑 / ask 等用户定 / watch / paused / done。
   * f：{ closed, takenOver, paused 用户暂停或先放着, board relay 算的看板状态, asked 待你处理里有它, watching 观察中；没有 board（旧流程的事项、刚开的）时看会话：needs 有待处理, running 有在跑的、或刚开还没算出状态 }
   */
  function where(f) {
    if (f.closed) return 'done';
    if (f.takenOver) return 'watch';
    if (f.paused) return 'paused';
    const b = f.board;
    if (b ? b.kind === 'working' : f.running) return 'run';
    if (f.asked) return 'ask'; // Awen 挂的卡看板状态里没有，也算等你
    if (!b) return f.needs ? 'ask' : f.watching ? 'watch' : 'paused';
    if (b.kind === 'waiting' && b.on === 'user') return 'ask';
    // 聊到一半等用户接着说：没人在盯；排队等拍板的系统会自动放出来，算盯着
    if (b.on === 'next' && !/^排队等你拍板/.test(b.text ?? '')) return 'paused';
    return 'watch';
  }

  /** 去掉给系统看的主语：「执行 AI「接短信」在等：小林给模板」→「等小林给模板」 */
  function trim(text) {
    return String(text ?? '')
      .replace(/(?:执行 AI|事项)(?:「[^」]*」)?在等：\s*(等)?/g, '等')
      .replace(/(?:执行 AI|事项)「[^」]*」/g, '')
      .trim();
  }

  /** 今天 17:48 / 明天 10:00 / 12月27日 10:00（不是今年的带年份） */
  function when(at, now) {
    const d = new Date(at), n = new Date(now);
    const day = (x) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
    const gap = Math.round((day(d) - day(n)) / 86400000);
    const hm = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
    if (gap === 0) return `今天 ${hm}`;
    if (gap === 1) return `明天 ${hm}`;
    return `${d.getFullYear() === n.getFullYear() ? '' : d.getFullYear() + '年'}${d.getMonth() + 1}月${d.getDate()}日 ${hm}`;
  }

  /** 待你处理里有卡的事项 */
  const askedIds = () => new Set(needsItems().map((i) => i.taskId).filter(Boolean));

  function of(t, asked = askedIds()) {
    const pend = t.board ? [] : taskPending(t); // 等额度、等自动继续、归 Awen 判断的不算等你（和 needsItems 一个口径）
    return where({
      closed: t.status === 'closed', takenOver: !!t.takenOver, paused: !!t.pauseState || taskParked(t), board: t.board, asked: asked.has(t.id),
      needs: pend.some((s) => !sysWaiting(s) && !root.AwenNeedsFilter?.hidden(s, S.tasks)), running: !t.board && (!!t.direct || taskSessions(t).some((s) => !s.archivedAt && s.state === 'running')), watching: taskWatching(t) || pend.length > 0,
    });
  }

  /** 分好组，各组按最近有动静的在前 */
  function groups(tasks) {
    const asked = askedIds();
    const g = { run: [], ask: [], watch: [], paused: [], done: [] };
    for (const t of [...tasks].sort((a, b) => b.updatedAt - a.updatedAt)) g[of(t, asked)].push(t);
    return g;
  }

  /** 关了的事项还挂着的复查（没到点的最近一个） */
  function recheck(t) {
    if (t.status !== 'closed') return undefined;
    return (S.todoMeta?.wakes ?? [])
      .filter((w) => w.kind === 'watch' && w.taskId === t.id && (w.at ?? w.next) > Date.now())
      .map((w) => ({ id: w.id, at: w.at ?? w.next }))
      .sort((a, b) => a.at - b.at)[0];
  }

  /** 等你定的一句话：执行 AI 问的用它的问题，Awen 挂的卡用卡片标题 */
  function askText(t) {
    const st = taskState(t);
    if (st.warn) return st.text;
    const card = needsItems().find((i) => i.taskId === t.id)?.a;
    return card?.title ? `等你处理：${card.title}` : st.text;
  }

  /** 等你定的、收起来的和做完的一行：灰点、不标红的一句话（tag 是左栏行尾的灰字）；在跑的返回 undefined（用 app.js 原来的） */
  function state(t, k) {
    if (k === 'done') {
      const r = recheck(t);
      return { dot: 'done', text: '已完成' + (r ? ` · ${when(r.at, Date.now())} 再核对一次` : '') };
    }
    if (k === 'ask') return { dot: 'waiting', text: askText(t), tag: '等你' };
    if (k === 'paused' && t.pauseState) return { dot: 'paused', text: `${timeAgo(t.pauseState.at)}暂停的` };
    if (k !== 'watch' && k !== 'paused') return undefined;
    const board = t.board && !taskParked(t) && !t.takenOver;
    return { dot: 'paused', text: trim(board ? AwenBoard.stateLine(t.board, Date.now(), boardHhmm) : taskState(t).text) };
  }

  /** 给一批行写项目名用（和左栏同一套分法）；只有一个项目、或不属于哪个项目时不写 */
  function namer() {
    const of = (x) => AwenProj.groupOfTask(x, S.sessions, S.projects);
    const many = new Set(S.tasks.map((x) => of(x).key)).size > 1;
    return (t) => {
      const g = many ? of(t) : AwenProj.OTHER;
      return g.key === AwenProj.OTHER.key ? '' : g.name;
    };
  }

  // ---------- 全部事项 / 项目页 ----------

  const open = new Set(); // 点开了的折叠（只在这次打开页面期间记住，默认都收着）

  const rows = (list, k, name) => `<div class="list tlines">${list.map((t) => AwenSide.taskItem(t, { as: state(t, k), proj: name(t) })).join('')}</div>`;

  /** 在跑的、等你定的摊开，后面两行折叠；scope 区分是哪一页的折叠 */
  function listHtml(g, { scope = 'all', proj = true, tail = '' } = {}) {
    const name = proj ? namer() : () => '';
    const fold = (k) => {
      if (!g[k].length) return '';
      const key = `${scope}:${k}`, on = open.has(key);
      return `<button type="button" class="qt-fold" data-action="quiet-fold" data-k="${esc(key)}" aria-expanded="${on}"><span>${LABEL[k]}</span><i>${g[k].length}</i><span class="chev${on ? ' open' : ''}">${ic('right')}</span></button>${on ? rows(g[k], k, name) : ''}`;
    };
    const folds = fold('watch') + fold('paused') + tail;
    const top = [['run', '在跑'], ['ask', '等你定']].filter(([k]) => g[k].length)
      .map(([k, label], i) => `<div class="tgroup-h">${label}${i ? '' : AwenSide.collapseAllBtn()}</div>${rows(g[k], k, name)}`).join('');
    return top + (folds ? `<div class="qt-folds">${folds}</div>` : '');
  }

  // ---------- 左栏：收在各自项目下面 ----------

  const side = new Map(); // `${项目}:${k}` → 用户点开 / 收起过；没点过的：正看着的事项在里面才展开

  let lastCur = null;

  /** 一个项目下面的全部事项：在盯着的、已暂停的折叠，其余（在跑的、等你定的）直接列出来，一件不漏 */
  function sideHtml(key, items, curTask, row) {
    // 换到别的事项：它所在那一组以前手动收起过也重新展开
    const cur = items.find((x) => x.t.id === curTask);
    if (cur && curTask !== lastCur) {
      lastCur = curTask;
      if (side.get(`${key}:${cur.k}`) === false) side.delete(`${key}:${cur.k}`);
    }
    const shown = items.filter((x) => !LABEL[x.k]).map((x) => row(x.t, state(x.t, x.k))).join('');
    return shown + Object.keys(LABEL).map((k) => {
      const list = items.filter((x) => x.k === k);
      if (!list.length) return '';
      const id = `${key}:${k}`, on = side.get(id) ?? list.some((x) => x.t.id === curTask);
      return `<button type="button" class="qt-side" data-action="quiet-side" data-k="${esc(id)}" aria-expanded="${on}"><span class="chev${on ? ' open' : ''}">${ic('right')}</span><span>${LABEL[k]}</span><i>${list.length}</i></button>${on ? `<div class="qt-kids">${list.map((x) => row(x.t, state(x.t, k))).join('')}</div>` : ''}`;
    }).join('');
  }

  // ---------- 事项页：几点再核对一次 ----------

  function recheckHtml(t) {
    const r = t && recheck(t);
    return r ? `<div class="note muted qt-line"><span>${esc(when(r.at, Date.now()))} 再核对一次</span><button type="button" class="link" data-action="quiet-norecheck" data-id="${esc(r.id)}">不用核对了</button></div>` : '';
  }

  /** 定时变了（到点、取消、新挂）：正看着的页面跟着变 */
  function sync() {
    const r = route().name;
    if (r === 'session') updateSessionHeader();
    else if (r === 'tasks') render();
  }

  const ACTIONS = {
    'quiet-fold': (el) => {
      const k = el.dataset.k;
      open.has(k) ? open.delete(k) : open.add(k);
      render();
    },
    'quiet-side': (el) => {
      side.set(el.dataset.k, el.getAttribute('aria-expanded') !== 'true');
      scheduleShell();
    },
    'quiet-norecheck': async (el) => {
      el.disabled = true;
      try {
        await request({ t: 'wakes', op: 'cancel', id: 'w:' + el.dataset.id }, 10000);
        if (S.todoMeta?.wakes) S.todoMeta.wakes = S.todoMeta.wakes.filter((w) => w.id !== el.dataset.id);
        sync();
      } catch (err) {
        el.disabled = false;
        toast('没取消成：' + (err?.message || err), 'err');
      }
    },
  };

  root.AwenQuiet = { LABEL, ACTIONS, where, trim, when, of, groups, state, namer, listHtml, sideHtml, recheck, recheckHtml, sync };
})(typeof window !== 'undefined' ? window : globalThis);
