'use strict';
// 收件箱（12-27 方向 B · 方案 B 单栏卡片时间流：来信分拣台账；存储与攒批在 relay/src/inbox.ts）：
// - 砍掉邮箱四栏状态机（还没看 / 没办完 / 办好的 / 已归档），只留来源筛选 + 按时间倒序的单栏卡片时间流；
// - 只要 Awen 已分拣（转成待办、开了/转给事项、发进聊天问用户或办完留痕），在收件箱即算分拣完成，不再亮「没办完」制造焦虑；
// - 仅对「还没看 / 处理异常」的极少数条目做轻量提醒，并可一键只看待关注或立即让 Awen 看；
// - 每条卡片默认只展示两块干净信息：① 来了什么（易懂短标题、摘要与附件胶囊）；② 分去哪了（一句人话结论 + 直达待办 / 事项 / 聊天卡片）；
// - 去掉内部查询指令卡片（如「查：请只读查看收件箱里的压缩包：/Users/...」）与列表重复按钮；
// - 点击卡片或底栏原地展开完整原文、附件预览，底部一行默认折叠「查看处理过程」收纳后台流水；
// - 手机与电脑端心智完全统一（同级切换无整页推入转场）；外部接入设置仍在 #/settings/hooks。
// app.js 只留接线：路由 #/inbox、S.inbox、ws 的 inbox 消息、左栏入口。
(function () {
  const e = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
  const I = {
    inbox: '<path d="M3 13l3-8h12l3 8v6H3z"/><path d="M3 13h5l1 3h6l1-3h5"/>',
    share: '<path d="M12 3v12M7 8l5-5 5 5M5 14v6h14v-6"/>',
    keyb: '<rect x="2" y="6" width="20" height="12" rx="2"/><path d="M6 10h.01M10 10h.01M14 10h.01M18 10h.01M7 14h10"/>',
    edit: '<path d="M4 20h4L19 9l-4-4L4 16z"/>',
    todo: '<rect x="4" y="4" width="16" height="16" rx="3"/><path d="M8 12l3 3 5-6"/>',
    task: '<path d="M5 4h14v16H5z"/><path d="M9 9h6M9 13h6M9 17h3"/>',
    arch: '<rect x="3" y="4" width="18" height="5" rx="1"/><path d="M5 9v10h14V9M10 13h4"/>',
    note: '<path d="M4 5h16v11H9l-5 4z"/>',
    key: '<circle cx="8" cy="15" r="4"/><path d="M11 12l9-9M17 6l3 3"/>',
    x: '<path d="M18 6 6 18M6 6l12 12"/>',
    trash: '<path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13M10 11v5M14 11v5"/>',
    file: '<path d="M6 3h8l4 4v14H6z"/><path d="M14 3v4h4"/>',
    clip: '<path d="m21.4 11.1-9.2 9.2a6 6 0 0 1-8.5-8.5l9.2-9.2a4 4 0 0 1 5.7 5.7l-9.2 9.2a2 2 0 0 1-2.8-2.8l8.5-8.5"/>',
    copy: '<rect x="9" y="9" width="12" height="12" rx="2"/><path d="M5 15V5a2 2 0 0 1 2-2h10"/>',
    redo: '<path d="M21 12a9 9 0 1 1-3-6.7L21 8"/><path d="M21 3v5h-5"/>',
    check: '<path d="m5 12 5 5 9-10"/>',
    right: '<path d="m9 18 6-6-6-6"/>',
    down: '<path d="m6 9 6 6 6-6"/>',
    play: '<path d="M7 5v14l11-7z"/>',
    bell: '<path d="M18 8a6 6 0 0 0-12 0c0 7-3 8-3 8h18s-3-1-3-8"/><path d="M10.3 20a2 2 0 0 0 3.4 0"/>',
  };
  const svg = (n, c = '') => `<svg class="ic ib-ic ${c}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">${I[n] || ''}</svg>`;
  const desk = () => typeof isDesk === 'function' && isDesk();
  const all = () => (typeof S !== 'undefined' && S.inbox) || [];
  const byId = (id) => all().find((x) => x.id === id);
  const req = (m) => request({ t: 'inbox', ...m }, 15000);
  const say = (t, type, act) => typeof toast === 'function' && toast(t, type, act);
  const fail = (err) => say(err?.message || '没成功，再试一次', 'err');
  const token = () => (typeof S !== 'undefined' && S.token) || '';
  const VIA = { share: ['share', '手机分享'], hotkey: ['keyb', '电脑快捷收集'], manual: ['edit', '手动投的'], hook: ['inbox', '外部接入'] };
  const V = { src: 'all', onlyAttn: false, showArch: false, open: new Set(), traceOpen: new Set(), focus: '', key: '' };

  /** 收件箱只做来信分拣台账，入口不挂审批红点或数字 */
  const count = () => 0;
  const fileUrl = (x, n, dl) => `/api/inbox/file?id=${encodeURIComponent(x.id)}&n=${n}${x.updatedAt ? `&v=${x.updatedAt}` : ''}&token=${encodeURIComponent(token())}${dl ? '&dl=1' : ''}`;
  const at = (x) => x.updatedAt || x.at;
  const pad = (n) => String(n).padStart(2, '0');
  function when(t) {
    const d = new Date(t), now = new Date();
    const diff = Math.round((new Date(now.getFullYear(), now.getMonth(), now.getDate()) - new Date(d.getFullYear(), d.getMonth(), d.getDate())) / 864e5);
    const hm = `${pad(d.getHours())}:${pad(d.getMinutes())}`;
    if (Date.now() - t < 60_000) return '刚刚';
    return diff === 0 ? hm : diff === 1 ? `昨天 ${hm}` : `${d.getMonth() + 1}-${pad(d.getDate())} ${hm}`;
  }
  const dayKey = (t) => { const d = new Date(t); return `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`; };
  const size = (n) => (n >= 1048576 ? `${(n / 1048576).toFixed(1)} MB` : n >= 1024 ? `${Math.round(n / 1024)} KB` : `${n} B`);
  const flat = (s) => String(s ?? '').replace(/\s+/g, ' ').trim();
  const isSelf = (x) => x.trust === 'self';
  const srcText = (x) => (isSelf(x) ? x.source || VIA[x.via][1] : x.source) + (x.from ? ` · ${x.from}` : '');

  // ---------- 易懂短标题：告别冰冷的「1 个文件」 ----------
  const COLD_TITLE = /^\d+\s*个(?:文件|图片|视频)$/;
  function fileKindLabel(f) {
    const name = String(f?.name || '');
    if (f?.kind === 'image') return '图片';
    if (f?.kind === 'video') return '视频';
    if (/\.(zip|tar|tgz|gz|rar|7z)$/i.test(name)) return '压缩包';
    if (/\.pdf$/i.test(name)) return 'PDF 文档';
    if (/\.(csv|xlsx?|numbers)$/i.test(name)) return '表格';
    if (/\.(md|markdown|docx?|txt|rtf)$/i.test(name)) return '文档';
    if (/\.(pptx?|key)$/i.test(name)) return '演示稿';
    return '附件';
  }
  const GENERIC_FILE = /^(?:clipboard|image|img|photo|screenshot|file|blob|upload)(?:[_-]?\d+)?(?:\.[a-z0-9]{1,5})?$/i;
  function fileTitleOf(x) {
    const fs = x.files || [];
    if (!fs.length) return '';
    const f0 = fs[0];
    const viaName = isSelf(x) ? (VIA[x.via]?.[1] || '分享') : (x.source || '来信');
    if (fs.length === 1) {
      const kind = fileKindLabel(f0);
      if (!f0.name || GENERIC_FILE.test(f0.name)) return `${viaName}的${kind}${f0.name ? `（${f0.name}）` : ''}`;
      return `${f0.name}（${kind}）`;
    }
    const allImg = fs.every((f) => f.kind === 'image');
    const allVid = fs.every((f) => f.kind === 'video');
    const unit = allImg ? '张图片' : allVid ? '段视频' : '个附件';
    if (!f0.name || GENERIC_FILE.test(f0.name)) return `${viaName}的 ${fs.length} ${unit}`;
    return `${f0.name} 等 ${fs.length} ${unit}`;
  }
  function titleOf(x) {
    const t = flat(x.title);
    if (t && !COLD_TITLE.test(t)) return t.slice(0, 140);
    const firstLine = String(x.text ?? '').split(/\r?\n/).map((l) => l.trim()).find(Boolean);
    if (firstLine && !COLD_TITLE.test(firstLine)) return firstLine.slice(0, 120);
    const ft = fileTitleOf(x);
    if (ft) return ft.slice(0, 140);
    if (x.url) return flat(x.url).slice(0, 140);
    return '一条来信';
  }

  // ---------- 过滤内部查询指令卡与路径噪音 ----------
  const LOCAL_PATH_RE = /(?:\/(?:Users|home|var|tmp|private)\/[^\s，。；、）)】"'`]+|[A-Za-z]:\\[^\s，。；、）)】"'`]+)/g;
  const isInternalQueryTask = (t) => !t || /^(?:查|接着办|快速查询)[:：]/.test(t.title || '') || /请只读查看|\/Users\/|\/home\/|[A-Za-z]:\\/.test(t.title || '');
  const isInternalQueryOutcome = (o) => !o || o.kind === 'query' || (o.auto && /^(?:让电脑去查|查)[:：]/.test(o.text || '')) || /请只读查看收件箱/.test(o.text || '');
  function cleanPaths(s) {
    return String(s ?? '').replace(LOCAL_PATH_RE, (m) => {
      const base = m.split(/[\\/]/).filter(Boolean).pop();
      return base ? base : '附件';
    });
  }

  // ---------- 来源：按名字自动成类 ----------
  const keyOf = (x) => (isSelf(x) ? 'self' : 'x:' + x.source);
  const hue = (n) => [...n].reduce((s, c) => (s * 31 + c.codePointAt(0)) >>> 0, 7) % 6;
  const face = (name, dead) => `<span class="ibs-av h${hue(name)}${dead ? ' off' : ''}">${e([...name][0] || '?')}</span>`;
  const avOf = (x) => (isSelf(x) ? `<span class="ibs-av self">${svg(VIA[x.via][0])}</span>` : face(x.source, isDead(x.source)));
  const isDead = (name) => !!HK.tokens?.some((t) => t.name === name && t.revokedAt) && !HK.tokens.some((t) => t.name === name && !t.revokedAt);
  function cats() {
    const m = new Map();
    for (const x of all()) {
      const k = keyOf(x);
      if (!m.has(k)) m.set(k, { k, name: k === 'self' ? '我投的' : x.source, self: k === 'self', dead: k !== 'self' && isDead(x.source), v: [] });
      m.get(k).v.push(x);
    }
    for (const t of HK.tokens ?? []) if (!t.revokedAt && !m.has('x:' + t.name)) m.set('x:' + t.name, { k: 'x:' + t.name, name: t.name, v: [] });
    const rank = (c) => (c.dead ? 2 : c.v.length ? 0 : 1);
    return [...m.values()].sort((a, b) => rank(a) - rank(b));
  }
  const allCat = () => ({ k: 'all', name: '全部', v: all() });
  const cur = () => (V.src === 'all' ? undefined : cats().find((c) => c.k === V.src)) ?? allCat();

  // ---------- 分拣状态归类（只区分极少数待看 / 异常，其余一律视为已分拣） ----------
  const rawLastOut = (x) => {
    const own = (x.outcomes || []).filter((o) => o.by !== 'system');
    return (own.length && x.status !== 'seen' ? own : (x.outcomes || [])).at(-1);
  };
  const cleanLastOut = (x) => {
    const outs = (x.outcomes || []).filter((o) => o.by !== 'system' && o.kind !== 'archive');
    const clean = outs.filter((o) => !isInternalQueryOutcome(o));
    return clean.at(-1) || (x.status === 'seen' ? (x.outcomes || []).at(-1) : outs.at(-1));
  };
  const handed = (x) => {
    const o = [...(x.outcomes || [])].reverse().find((v) => v.by === 'awen' && v.kind !== 'note' && v.kind !== 'archive' && !isInternalQueryOutcome(v));
    return o?.handed ? `已转给${o.refNo ? ` #${o.refNo}` : '事项'}` : '';
  };
  function attnKind(x) {
    if (x.status === 'arch') return null;
    if (x.status === 'wait') return 'wait';
    if (x.status === 'run' || x.status === 'nod') return 'run';
    const lo = rawLastOut(x);
    if (x.status === 'seen') return 'error';
    if (lo?.by === 'system' && /出错|没看成|没写去向|断了/.test(lo.text || '')) return 'error';
    if (x.status === 'hold' && /^(?:没查成|没办成|出错|读取失败)/.test(lo?.text || '')) return 'error';
    return null;
  }
  const isAttn = (x) => !!attnKind(x);
  const talkLabel = (x) => (x.talked ? '接着聊' : '和 Awen 聊');

  function left(due) {
    const s = Math.round((due - Date.now()) / 1000);
    return s <= 0 ? '马上来看' : s >= 60 ? `约 ${Math.ceil(s / 60)} 分钟后看` : `${s} 秒后看`;
  }

  // ---------- ② 分去哪了（人话结论 + 直达卡片） ----------
  function destCardsHtml(x, conclusionText) {
    const cards = [];
    const seenKeys = new Set();
    const add = (key, html) => { if (!seenKeys.has(key)) { seenKeys.add(key); cards.push(html); } };

    // 1. 关联事项卡（严格过滤「查：请只读查看...」内部查询指令卡！）
    if (x.task && !isInternalQueryTask(x.task)) {
      const no = x.task.no ? `#${x.task.no} ` : '';
      const sub = `${x.task.closed ? '事项已完结' : '已转入该事项'}${x.task.result ? ` · ${cleanPaths(x.task.result)}` : ''}`;
      add(`task:${x.task.id}`, `<a class="ib-dest" href="#/t/${encodeURIComponent(x.task.id)}">
        <span class="ib-dest-ic task">${svg('task')}</span>
        <span class="ib-dest-m"><b>${e(no + x.task.title)}</b><small>${e(sub)}</small></span>
        <span class="ib-dest-go">打开事项 ›</span>
      </a>`);
    }

    // 2. 关联待办卡
    const todoOut = [...(x.outcomes || [])].reverse().find((o) => o.kind === 'todo');
    if (todoOut) {
      add('todo', `<a class="ib-dest" href="#/todo">
        <span class="ib-dest-ic">${svg('todo')}</span>
        <span class="ib-dest-m"><b>${e(todoOut.refTitle || '已记入待办')}</b><small>待办 / 备忘录</small></span>
        <span class="ib-dest-go">打开待办 ›</span>
      </a>`);
    }

    // 3. 待你处理 / Awen 聊天确认直达卡（不挂「就这么办」）
    const openAsk = (x.outcomes || []).find((o) => o.kind === 'ask' && o.open);
    if (x.status === 'ask' || openAsk) {
      add('ask', `<a class="ib-dest" href="#/needs">
        <span class="ib-dest-ic ask">${svg('bell')}</span>
        <span class="ib-dest-m"><b>已挂进「待你处理」</b><small>前往查看并确认</small></span>
        <span class="ib-dest-go">去看看 ›</span>
      </a>`);
    } else if (x.status === 'decide' || /聊天里|发进聊天|在聊天/.test(conclusionText || '')) {
      add('chat', `<a class="ib-dest" href="#/" data-ib-chat>
        <span class="ib-dest-ic chat">${svg('note')}</span>
        <span class="ib-dest-m"><b>已在 Awen 聊天里等你确认</b><small>在聊天中直接点选回复即可</small></span>
        <span class="ib-dest-go">去聊天看 ›</span>
      </a>`);
    }

    return cards.slice(0, 2).join('');
  }

  function whereHtml(x) {
    const ak = attnKind(x);
    if (ak === 'wait') {
      const due = x.dueAt || Date.now();
      return `<div class="ib-where wait-tone inline-row">
        <div class="ib-where-line"><span class="ib-where-tag">等待分拣</span><span>刚收到，Awen <span data-ib-due="${due}">${left(due)}</span>一起分拣。</span></div>
        <div class="ib-where-acts"><button type="button" class="ib-wbtn" data-ib-now="${e(x.id)}">现在就看</button></div>
      </div>`;
    }
    if (ak === 'run') {
      return `<div class="ib-where wait-tone inline-row">
        <div class="ib-where-line"><span class="ib-spin"></span><span class="ib-where-tag">正在分拣</span><span>Awen 正在查看并分拣这条来信…</span></div>
      </div>`;
    }
    if (ak === 'error') {
      const lo = rawLastOut(x);
      const reason = cleanPaths(lo?.text || 'Awen 这次没分拣成功，点重试再看一次，或直接去聊天交代。');
      return `<div class="ib-where err-tone inline-row">
        <div class="ib-where-line"><span class="ib-where-tag">分拣异常</span><span>${e(reason)}</span></div>
        <div class="ib-where-acts">
          <button type="button" class="ib-wbtn" data-ib-redo="${e(x.id)}">${svg('redo')}重试</button>
          <button type="button" class="ib-wbtn ghost" data-ib-talk="${e(x.id)}">去聊</button>
        </div>
      </div>`;
    }
    if (x.status === 'keep') {
      return `<div class="ib-where note-tone inline-row">
        <div class="ib-where-line"><span class="ib-where-tag">只留底</span><span>这个来源设成了不自动打扰 Awen。</span></div>
        <div class="ib-where-acts"><button type="button" class="ib-wbtn ghost" data-ib-redo="${e(x.id)}">让 Awen 看</button></div>
      </div>`;
    }

    // 已分拣：一句人话结论 + 干净直达卡片
    const o = cleanLastOut(x);
    const hasOnlyQuery = !o && (x.outcomes || []).some((v) => isInternalQueryOutcome(v));
    let summary = '';
    if (x.status === 'decide' && x.decide?.text) {
      summary = cleanPaths(x.decide.text);
    } else if (o?.text && !isInternalQueryOutcome(o)) {
      const prefix = o.handed ? `已转给${o.refNo ? ` #${o.refNo}` : '事项'}：` : '';
      summary = prefix + cleanPaths(o.text);
    } else if (hasOnlyQuery) {
      summary = 'Awen 正在后台查验附件内容，稍后给出结论。';
    } else if (x.task && !isInternalQueryTask(x.task)) {
      summary = `已转入事项「${x.task.title}」。`;
    } else if (x.status === 'arch') {
      summary = '已归档留存。';
    } else {
      summary = '已分拣留痕。';
    }

    const dest = destCardsHtml(x, summary);
    const isChat = x.status === 'decide' || x.status === 'ask' || /聊天里|发进聊天|在聊天/.test(summary);
    const isNote = !dest && (x.status === 'note' || x.status === 'arch' || o?.kind === 'note');
    const tone = isChat ? 'chat-tone' : isNote ? 'note-tone' : '';
    const tag = isChat ? '已发进聊天' : isNote ? '已留痕' : '分去哪了';

    return `<div class="ib-where${tone ? ' ' + tone : ''}">
      <div class="ib-where-line"><span class="ib-where-tag">${tag}</span><span>${e(summary)}</span></div>
      ${dest}
    </div>`;
  }

  // ---------- ③ 折叠「查看处理过程」（后台执行流水默认收起） ----------
  function traceHtml(x) {
    const t = x.trace;
    if (!t) return '';
    const day = (s) => (dayKey(s) === dayKey(Date.now()) ? '' : `<i>${new Date(s).getMonth() + 1}-${pad(new Date(s).getDate())}</i>`);
    const li = (ts, b, r, c = '') => `<li class="${c}"><time>${ts ? day(ts) + pad(new Date(ts).getHours()) + ':' + pad(new Date(ts).getMinutes()) : ''}</time><div><b>${b}</b>${r ? `<small>${r}</small>` : ''}</div></li>`;
    const link = (s) => (s.ref?.kind === 'task' ? ` <a href="#/t/${encodeURIComponent(s.ref.id)}">打开 ›</a>` : '');
    const gap = t.gap ? li(0, t.gap === 'all' ? '没有过程记录' : '前面一段没有过程记录', '那时候系统还没开始记，只留下了结果记录', 'mute') : '';
    const rows = t.steps.map((s) => li(s.at, e(s.t) + (s.with ? `<u>${s.with} 条一起看的</u>` : ''), (s.r ? e(s.k === 'say' ? `“${s.r}”` : s.r) : '') + link(s), s.k === 'none' || s.k === 'gap' || s.fail ? 'mute' : ''));
    return `<section class="tr" aria-label="处理过程"><ul>${gap}${rows.join('')}</ul>${t.gap === 'all' ? '' : '<p>后台只读查验与系统执行流水默认折叠于此</p>'}</section>`;
  }

  function traceFoldHtml(x) {
    const t = x.trace;
    if (!t || (!t.steps?.length && !t.gap)) return '';
    const open = V.traceOpen.has(x.id);
    const n = t.steps?.length || 0;
    const lastAt = t.steps?.at(-1)?.at;
    const tail = lastAt ? `${when(lastAt)} 完成` : (t.gap === 'all' ? '历史记录' : '');
    return `<div class="ib-trace-fold${open ? ' open' : ''}">
      <button type="button" class="ib-trace-toggle" data-ib-trace="${e(x.id)}" aria-expanded="${open}">
        <span class="ib-trace-chev">${svg('right')}</span>
        <b>查看处理过程</b>
        ${n ? `<span>${n} 步</span>` : ''}
        ${tail ? `<small>${e(tail)}</small>` : ''}
      </button>
      <div class="ib-trace-body">${traceHtml(x)}</div>
    </div>`;
  }

  // ---------- 展开区：完整原文 + 附件预览 + 折叠过程 + 次要清理 ----------
  function expandHtml(x) {
    const imgs = (x.files || []).map((f, n) => ({ f, n })).filter(({ f }) => f.kind === 'image');
    const vids = (x.files || []).map((f, n) => ({ f, n })).filter(({ f }) => f.kind === 'video');
    const others = (x.files || []).map((f, n) => ({ f, n })).filter(({ f }) => f.kind === 'file');
    const rule = x.decide?.rule || cleanLastOut(x)?.rule;
    const parts = [];
    if (x.text) parts.push(`<div class="id-b">${e(x.text)}</div>`);
    if (x.url) parts.push(`<a class="ib-url" href="${e(x.url)}" target="_blank" rel="noopener noreferrer">${e(x.url)}</a>`);
    if (x.decide?.detail) parts.push(`<div class="id-d">${e(x.decide.detail)}</div>`);
    if (imgs.length) parts.push(`<div class="ib-imgs">${imgs.map(({ n }) => `<a href="${e(fileUrl(x, n))}" target="_blank" rel="noopener" class="media"><img src="${e(fileUrl(x, n))}" loading="lazy" alt=""></a>`).join('')}</div>`);
    for (const { f, n } of vids) parts.push(`<video class="ib-video" controls preload="none" src="${e(fileUrl(x, n))}"></video><div class="ib-mu">${e(f.name)} · ${e(size(f.size))}</div>`);
    for (const { f, n } of others) {
      const isMd = /\.(md|markdown)$/i.test(f.name || '') || /^text\/markdown/i.test(f.mime || '');
      const isPdf = f.mime === 'application/pdf' || /\.pdf$/i.test(f.name || '');
      const isPpt = /\.pptx?$/i.test(f.name);
      if (isMd || isPdf || isPpt) {
        parts.push(`<a class="ib-frow" href="${e(fileUrl(x, n))}" data-ib-preview="${isPpt ? 'ppt' : isMd ? 'md' : 'pdf'}" data-ib-id="${e(x.id)}" data-ib-n="${n}" data-ib-name="${e(f.name)}">${svg('file')}<div><div>${e(f.name)}</div><div class="ib-mu">${e(size(f.size))} · ${isMd ? '点开阅读' : '点开预览'}</div></div></a>`);
      } else {
        parts.push(`<a class="ib-frow" href="${e(fileUrl(x, n, true))}" download="${e(f.name)}" target="_blank" rel="noopener">${svg('file')}<div><div>${e(f.name)}</div><div class="ib-mu">${e(size(f.size))} · 点开下载</div></div></a>`);
      }
    }
    const origBlock = parts.length ? `<div class="ib-exp-lbl">完整原文${x.files?.length ? '与附件' : ''}</div>${parts.join('')}` : '';
    const ruleBlock = rule ? `<p class="id-r"><span>${rule.learned ? '按你上次的做法' : '按你的规矩'}：${e(rule.text)}</span><button type="button" data-ib-fix="${e(x.id)}">不对，改一下</button></p>` : '';
    const busy = x.status === 'run' || x.status === 'nod';
    const ops = busy ? '' : `<div class="ib-exp-ops">
      <button type="button" class="ib-exp-op" data-ib-arch="${e(x.id)}">${svg('arch')}${x.status === 'arch' ? '移回台账' : '归档'}</button>
      <button type="button" class="ib-exp-op del" data-ib-del="${e(x.id)}">${svg('trash')}删除</button>
    </div>`;
    return `<div class="ib-card-expand">${origBlock}${ruleBlock}${traceFoldHtml(x)}${ops}</div>`;
  }

  // ---------- 单条台账卡片 ----------
  function cardHtml(x, solo) {
    const open = V.open.has(x.id);
    const ak = attnKind(x);
    const title = titleOf(x);
    const body = flat(x.text);
    const showPreview = body && body !== title && !title.startsWith(body.slice(0, 40));
    const whoSrc = isSelf(x) ? (x.source || VIA[x.via][1]) : x.source;
    const whoSub = x.from ? (solo && !isSelf(x) ? '' : ` · ${x.from}`) : '';
    const whoMain = solo && !isSelf(x) && x.from ? x.from : whoSrc;
    const pill = ak === 'wait'
      ? `<span class="ib-pill is-wait">刚到 · <span data-ib-due="${x.dueAt || Date.now()}">${left(x.dueAt || Date.now())}</span></span>`
      : ak === 'run'
        ? '<span class="ib-pill is-run">分拣中</span>'
        : ak === 'error'
          ? '<span class="ib-pill is-err">分拣异常</span>'
          : x.status === 'arch'
            ? '<span class="ib-pill is-arch">已归档</span>'
            : '';

    const attChips = x.files?.length
      ? `<div class="ib-att-chips">${x.files.slice(0, 4).map((f) => `<span class="ib-att-chip">${svg(f.kind === 'image' ? 'file' : f.kind === 'video' ? 'play' : 'clip')}<span>${e(f.name || fileKindLabel(f))}</span></span>`).join('')}${x.files.length > 4 ? `<span class="ib-att-chip"><span>+${x.files.length - 4}</span></span>` : ''}</div>`
      : '';

    const hints = [
      x.files?.length ? `${x.files.length} 个附件` : '',
      x.trace?.steps?.length ? `${x.trace.steps.length} 步过程` : '',
    ].filter(Boolean).join(' · ');

    const cls = [
      'ib-card',
      open ? 'open' : '',
      ak === 'wait' ? 'attn-wait' : ak === 'error' ? 'attn-err' : '',
      V.focus === x.id ? 'focus' : '',
      x.status === 'arch' ? 'is-arch' : '',
    ].filter(Boolean).join(' ');

    return `<article class="${cls}" data-ib-card="${e(x.id)}">
      <div class="ib-card-top" data-ib-toggle="${e(x.id)}" tabindex="0" role="button" aria-expanded="${open}">
        <div class="ib-card-meta">
          ${avOf(x)}
          <div class="ib-card-who"><b>${e(whoMain)}</b>${whoSub ? `<span>${e(whoSub)}</span>` : ''}</div>
          ${pill}
          <span class="ib-card-time">${x.updatedAt ? '更新于 ' : ''}${e(when(at(x)))}</span>
        </div>
        <h3 class="ib-card-tt">${e(title)}</h3>
        ${showPreview ? `<p class="ib-card-prev">${e(body.slice(0, 180))}</p>` : ''}
        ${attChips}
      </div>
      ${whereHtml(x)}
      ${expandHtml(x)}
      <div class="ib-card-foot">
        <button type="button" class="ib-exp-btn" data-ib-toggle="${e(x.id)}" aria-expanded="${open}">
          <span class="ib-exp-chev">${svg('right')}</span>
          <span>${open ? '收起原文与过程' : '展开原文与处理过程'}</span>
          ${!open && hints ? `<span class="ib-exp-hint">（${e(hints)}）</span>` : ''}
        </button>
        <button type="button" class="ib-foot-talk" data-ib-talk="${e(x.id)}">${svg('note')}${talkLabel(x)}</button>
      </div>
    </article>`;
  }

  // ---------- 顶部摘要 + 来源筛选 + 轻量待关注胶囊 ----------
  function summaryText() {
    const items = all().filter((x) => x.status !== 'arch');
    if (!items.length) return '';
    const today = items.filter((x) => dayKey(at(x)) === dayKey(Date.now()));
    const sorted = today.filter((x) => !isAttn(x)).length;
    const attn = items.filter(isAttn).length;
    const parts = [today.length ? `今天收到 ${today.length} 条` : '今天没有新来信'];
    if (sorted) parts.push(`已分拣 ${sorted} 条`);
    if (attn) parts.push(`${attn} 条待关注`);
    else if (today.length) parts.push('全部处理干净');
    return parts.join(' · ');
  }

  function sumHtml() {
    if (desk()) return '';
    const txt = summaryText();
    return txt ? `<div class="ia">${e(txt)}</div>` : '';
  }

  function headHtml() {
    if (!all().length && !cats().length) return '';
    const cs = cats(), c = cur();
    const chip = (x) => `<button type="button" class="ib-chip${c.k === x.k ? ' on' : ''}${x.k !== 'all' && (x.dead || !x.v.length) ? ' dim' : ''}" data-ib-src="${e(x.k)}" aria-pressed="${c.k === x.k}">${e(x.name)}</button>`;
    let show = cs.slice(0, 7);
    if (c.k !== 'all' && !show.some((x) => x.k === c.k)) show = [c, ...show.slice(0, 6)];
    const attnN = c.v.filter((x) => x.status !== 'arch' && isAttn(x)).length;
    const attnBtn = attnN
      ? `<button type="button" class="ib-attn-pill${V.onlyAttn ? ' on' : ''}" data-ib-attn aria-pressed="${V.onlyAttn}"><span class="ib-attn-dot"></span>${V.onlyAttn ? '正在看待关注 · 点此看全部' : `${attnN} 条待关注`}</button>`
      : '';
    return `<div class="ib-toolbar">
      <div class="is-row"><div class="ib-chips">${[allCat(), ...show].map(chip).join('')}</div>${cs.length > 3 ? `<button type="button" class="is-all" data-ib-menu aria-label="全部来源">${svg('down')}</button>` : ''}</div>
      ${attnBtn}
    </div>`;
  }

  function listHtml() {
    const c = cur();
    if (!all().length && c.k === 'all') {
      return `<div class="ib-empty">${svg('inbox', 'big')}<b>收件箱是空的</b><div class="ib-mu">${desk() ? `按 ${e(hotkeyText())}，剪贴板里的东西就会到这` : '在别的 App 里点「分享 → Awen」，就会到这'}</div><a class="ib-b ghost sm" href="#/settings/hooks">接入别的来源</a></div>`;
    }
    const active = c.v.filter((x) => x.status !== 'arch');
    const archived = c.v.filter((x) => x.status === 'arch');
    if (V.onlyAttn && !active.some(isAttn)) V.onlyAttn = false;
    const shown = V.onlyAttn ? active.filter(isAttn) : active;
    const sorted = [...shown].sort((a, b) => at(b) - at(a));

    const out = [c.dead ? '<div class="is-note">这个来源已吊销，不会再有新消息，旧的照常能看。</div>' : ''];
    if (!sorted.length) {
      out.push(!c.v.length
        ? `<div class="ib-empty">${svg('inbox', 'big')}<b>「${e(c.name)}」还没有消息</b><div class="ib-mu">接好了，推来第一条就会出现在这</div></div>`
        : `<div class="ib-empty">${svg('check', 'big')}<b>${archived.length ? '当前台账已全部归档' : '没有需要关注的来信了'}</b></div>`);
    } else {
      let last = '', groupCards = [];
      const flush = () => { if (groupCards.length) out.push(`<div class="ib-feed">${groupCards.join('')}</div>`); groupCards = []; };
      for (const x of sorted) {
        const k = dayKey(at(x));
        if (k !== last) {
          flush();
          last = k;
          out.push(`<h3 class="ib-gh">${k === dayKey(Date.now()) ? '今天' : k === dayKey(Date.now() - 864e5) ? '昨天' : `${new Date(at(x)).getMonth() + 1} 月 ${new Date(at(x)).getDate()} 日`}</h3>`);
        }
        groupCards.push(cardHtml(x, c.k !== 'all'));
      }
      flush();
    }

    if (archived.length) {
      const archSorted = [...archived].sort((a, b) => at(b) - at(a));
      out.push(`<section class="ib-arch-sec${V.showArch ? ' open' : ''}">
        <div class="ib-arch-bar">
          <button type="button" class="ib-arch-toggle" data-ib-show-arch aria-expanded="${V.showArch}">
            <span class="ib-exp-chev">${svg('right')}</span><span>已归档（${archived.length} 条）</span>
          </button>
          ${V.showArch && c.k !== 'all' && archived.length > 1 ? '<button type="button" class="ib-arch-delall" data-ib-delall>全删除</button>' : ''}
        </div>
        ${V.showArch ? `<div class="ib-arch-list">${archSorted.map((x) => cardHtml(x, c.k !== 'all')).join('')}</div>` : ''}
      </section>`);
    }

    return out.join('');
  }
  const hotkeyText = () => (/Mac/i.test(navigator.platform) ? '⌥⌘J' : 'Ctrl+Alt+J');

  // ---------- 页面渲染（手机和电脑统一单栏时间流） ----------
  const onPage = () => typeof route === 'function' && ['inbox', 'ibx'].includes(route().name);
  const selId = () => (typeof route === 'function' && route().name === 'ibx' ? route().id : null);
  let lastDeepId = '';

  function render() {
    if (!HK.tokens) setTimeout(() => hkLoad().then(() => onPage() && HK.tokens && paint()), 0);
    const id = selId();
    if (id && id !== lastDeepId) {
      lastDeepId = id;
      const x = byId(id);
      if (x) {
        V.src = 'all';
        V.onlyAttn = false;
        V.open.add(id);
        if (x.status === 'arch') V.showArch = true;
        V.focus = id;
        seen(x);
      }
    } else if (!id) {
      lastDeepId = '';
    }

    const root = document.getElementById('ib-root');
    if (root && root.dataset.desk === String(desk())) {
      paint();
      if (id) scrollToCard(id);
      return;
    }

    const head = !desk() && window.AwenAskTab && typeof AwenDrawer !== 'undefined'
      ? `<header class="bar main-bar">${AwenDrawer.btn()}${typeof curMachineBar === 'function' ? curMachineBar() : ''}
        <button class="icon-btn" data-action="settings" aria-label="设置">${ic('settings')}</button>
        <button class="icon-btn" data-action="main-more" aria-label="更多：全部会话、设置">${ic('more')}</button></header>${AwenAskTab.seg('inbox', typeof needsCount === 'function' ? needsCount() : 0)}`
      : `<header class="bar">${desk() ? '' : `<button class="back" data-action="back" aria-label="返回">${ic('back')}</button>`}<div class="title">收件箱<small id="ib-sub"></small></div>
        <a class="ib-b ghost sm" href="#/settings/hooks">${svg('key')}外部接入</a></header>`;

    view.innerHTML = `<div class="ib-root${desk() ? ' desk' : ''}" id="ib-root" data-desk="${desk()}">${head}
      <div class="ib-body"><main class="page ib-page" id="ib-page"><div class="ib-inner"><div id="ib-batch"></div><div id="ib-fl"></div><div id="ib-list"></div>
      ${desk() ? '' : '<a class="ib-foot" href="#/settings/hooks">' + svg('key') + '外部接入：给别的软件、小脚本一个地址往这推 ›</a>'}</div></main></div></div>`;
    view.__html = null;
    paint();
    if (id) scrollToCard(id);
  }

  function scrollToCard(id) {
    requestAnimationFrame(() => {
      const el = document.querySelector(`[data-ib-card="${CSS.escape(id)}"]`);
      if (el) el.scrollIntoView({ behavior: 'smooth', block: 'center' });
    });
  }

  const put = (el, html) => { if (el && el.__html !== html) { el.innerHTML = html; el.__html = html; } };

  function paint() {
    if (!onPage()) return syncCounts();
    if (!document.getElementById('ib-root')) return render();
    if (V.src !== 'all' && !cats().some((c) => c.k === V.src)) V.src = 'all';
    const sub = document.getElementById('ib-sub');
    if (sub) sub.textContent = summaryText();
    put(document.getElementById('ib-batch'), sumHtml());
    const fl = document.getElementById('ib-fl'), sx = fl.querySelector('.ib-chips')?.scrollLeft ?? 0;
    put(fl, headHtml());
    const chips = fl.querySelector('.ib-chips');
    if (chips) chips.scrollLeft = sx;
    const list = document.getElementById('ib-list');
    put(list, listHtml());
    const k = `${V.src}|${V.onlyAttn ? 1 : 0}`;
    if (V.key && k !== V.key) { list.classList.remove('ib-fade'); void list.offsetWidth; list.classList.add('ib-fade'); }
    V.key = k;
    syncCounts();
  }

  const seen = (x) => { if (x?.unread) { x.unread = false; req({ op: 'read', id: x.id }).catch(() => {}); } };

  /** 彻底删掉的：聊天里指着它的引用也摘掉 */
  function forget(ids) {
    for (const id of ids) { V.open.delete(id); V.traceOpen.delete(id); if (V.focus === id) V.focus = ''; }
    for (const ev of S.events?.get(S.supervisor?.id) ?? []) {
      if (ev.inboxCards) { ev.inboxCards = ev.inboxCards.filter((c) => !ids.includes(c.id)); if (!ev.inboxCards.length) delete ev.inboxCards; }
      if (ev.inbox && ids.includes(ev.inbox.id)) delete ev.inbox;
    }
    for (const b of document.querySelectorAll('.icc-r, .td-qref[data-ib-open]')) if (ids.includes(b.dataset.ibOpen)) { const p = b.closest('.icc'); b.remove(); if (p && !p.children.length) p.remove(); }
    if (talk && ids.includes(talk.id)) talk = null;
  }

  function onList(m) {
    S.inbox = m.items ?? [];
    if (m.gone?.length) forget(m.gone);
    if (onPage()) paint();
    else syncCounts();
    paintTalk();
    paintCards();
  }

  function syncCounts() {
    const n = count();
    for (const b of document.querySelectorAll('[data-ib-count]')) { b.textContent = n; b.hidden = !n; }
  }
  function sideLink(active) {
    const n = count();
    return `<a class="side-link ib-side${active ? ' active' : ''}" href="#/inbox">${svg('inbox')}<span>收件箱</span><b class="side-count ib-count" data-ib-count${n ? '' : ' hidden'}>${n}</b></a>`;
  }
  function segTab(active) {
    const n = count();
    return `<a href="#/inbox" class="${active ? 'on' : ''}" data-asktab="inbox"${active ? ' aria-current="page"' : ''}><span>收件箱</span><b class="ib-n" data-ib-count${n ? '' : ' hidden'}>${n}</b></a>`;
  }

  // ---------- 弹层：全部来源 ----------
  function sheet(html, label) {
    closeSheet();
    const d = document.createElement('div');
    d.id = 'ib-sheet';
    d.innerHTML = `<div class="is-sh" role="dialog" aria-modal="true" aria-label="${e(label)}">${html}</div>`;
    d.addEventListener('click', (ev) => { if (ev.target === d) closeSheet(); });
    document.body.append(d);
  }
  const closeSheet = () => document.getElementById('ib-sheet')?.remove();
  document.addEventListener('keydown', (ev) => {
    if (ev.key === 'Escape') closeSheet();
    if ((ev.key === 'Enter' || ev.key === ' ') && ev.target.matches?.('.icc-r[data-ib-open]')) { ev.preventDefault(); openItem(ev.target.dataset.ibOpen); }
    if ((ev.key === 'Enter' || ev.key === ' ') && ev.target.matches?.('.ib-card-top[data-ib-toggle]')) { ev.preventDefault(); toggleCard(ev.target.dataset.ibToggle); }
  });
  window.addEventListener('hashchange', closeSheet);
  const srcSheet = () => sheet([allCat(), ...cats()].map((c) => `<button type="button" class="is-s${cur().k === c.k ? ' on' : ''}${c.k !== 'all' && (c.dead || !c.v.length) ? ' dim' : ''}" data-ib-src="${e(c.k)}">${c.k === 'all' || c.self ? `<span class="ibs-av self">${svg(c.self ? 'share' : 'inbox')}</span>` : face(c.name, c.dead)}<span class="is-sm">${e(c.name)}${c.dead ? '<i>已吊销</i>' : !c.v.length ? '<i>还没有消息</i>' : ''}</span></button>`).join(''), '全部来源');

  // ---------- 和 Awen 聊：带着这条进聊天 ----------
  let talk = null; // { id, fix }
  function talkStart(id, fix) {
    const x = byId(id);
    if (!x) return;
    talk = { id, fix: !!fix };
    window.AwenTodo?.talkTake?.();
    seen(x);
    if (typeof go === 'function') go('#/'); else location.hash = '#/';
    setTimeout(() => { paintTalk(); document.getElementById('msg')?.focus({ preventScroll: true }); }, 350);
  }
  function paintTalk() {
    const footer = document.getElementById('sup-chat') && document.querySelector('#sup-chat footer.composer, footer.composer');
    let bar = document.querySelector('footer.composer > .ic-bar');
    const x = talk && byId(talk.id);
    if (!footer || !x) return void bar?.remove();
    const said = x.decide?.text || cleanLastOut(x)?.text;
    const html = `${avOf(x)}<div data-ib-open="${e(x.id)}"><small>${talk.fix ? '改这条的做法' : '聊这条'} · ${e(srcText(x))}</small><b>${e(titleOf(x))}</b>${said ? `<span>Awen：${e(cleanPaths(said))}</span>` : ''}</div><button type="button" class="ib-x" data-ib-untalk aria-label="不带这条">${svg('x')}</button>`;
    if (!bar) { bar = document.createElement('div'); bar.className = 'ic-bar'; footer.prepend(bar); }
    put(bar, html);
  }
  let raf = 0;
  new MutationObserver(() => { if (!talk || raf) return; raf = requestAnimationFrame(() => { raf = 0; paintTalk(); }); }).observe(document.documentElement, { childList: true, subtree: true });
  /** 发出去的那条消息顶上的引用，点了回到原件 */
  const refHtml = (r) => `<button type="button" class="td-qref" data-ib-open="${e(r.id)}">${svg('inbox')}收件箱 · ${e(r.source)}：${e(r.title)}</button>`;

  // ---------- 聊天里 Awen 消息上的收件箱卡片：点了定位展开那一条 ----------
  const cardState = (x) => {
    const h = handed(x);
    if (h) return h;
    if (attnKind(x) === 'error') return '分拣异常';
    return ({ wait: '还没看', run: 'Awen 在看', nod: 'Awen 在办', decide: '待确认', ask: '待确认', done: '已分拣', doing: '已分拣', hold: '已分拣', note: '已留痕', arch: '已归档', keep: '只留底' })[x.status] || '已分拣';
  };
  function cardInner(id, title, source) {
    const x = byId(id);
    return `${x ? avOf(x) : `<span class="ibs-av self off">${svg('inbox')}</span>`}<span class="icc-m"><small>收件箱 · ${e(x ? srcText(x) : source)}</small><b>${e(x ? titleOf(x) : title)}</b></span><em>${e(x ? cardState(x) : '已经清掉了')}</em>`;
  }
  const cardsHtml = (ev) => `<div class="icc">${ev.inboxCards.map((c) => `<div class="icc-r" data-ib-open="${e(c.id)}" data-icc-t="${e(c.title)}" data-icc-s="${e(c.source)}" tabindex="0" role="button">${cardInner(c.id, c.title, c.source)}</div>`).join('')}</div>`;
  const paintCards = () => { for (const b of document.querySelectorAll('.icc-r')) put(b, cardInner(b.dataset.ibOpen, b.dataset.iccT, b.dataset.iccS)); };

  // ---------- 操作 ----------
  function openItem(id) {
    const x = byId(id);
    if (!x) return say('这一条已经清掉了');
    V.src = 'all';
    V.onlyAttn = false;
    V.open.add(id);
    if (x.status === 'arch') V.showArch = true;
    V.focus = id;
    seen(x);
    const to = `#/inbox/${encodeURIComponent(id)}`;
    if (onPage()) {
      paint();
      scrollToCard(id);
      if (location.hash !== to) location.replace(to);
      return;
    }
    location.hash = to;
  }

  function toggleCard(id) {
    const x = byId(id);
    if (!x) return;
    if (V.open.has(id)) {
      V.open.delete(id);
      if (V.focus === id) V.focus = '';
    } else {
      V.open.add(id);
      seen(x);
    }
    paint();
  }

  function archive(ids) {
    const back = byId(ids[0])?.status === 'arch';
    req({ op: back ? 'unarchive' : 'archive_many', ids }).then(() => say(back ? '移回台账了' : ids.length > 1 ? `归档了 ${ids.length} 条` : '归档了', '', { label: '撤销', fn: () => req({ op: back ? 'archive_many' : 'unarchive', ids }).catch(fail) })).catch(fail);
  }

  function del(ids) {
    if (!ids.length || !confirm(ids.length > 1 ? `彻底删除「${cur().name}」归档的 ${ids.length} 条？附件和处理记录一起删，找不回来。` : '彻底删除这条？附件和处理记录一起删，找不回来。')) return;
    req({ op: 'delete', ids }).then(() => say(ids.length > 1 ? `删了 ${ids.length} 条` : '删了')).catch(fail);
  }

  document.addEventListener('click', (ev) => {
    const pv = ev.target.closest?.('[data-ib-preview]');
    if (pv && window.AwenMdView) {
      ev.preventDefault();
      const x = byId(pv.dataset.ibId);
      const n = Number(pv.dataset.ibN);
      if (!x) return;
      const name = pv.dataset.ibName || '文件';
      const url = fileUrl(x, n, false);
      const dlUrl = fileUrl(x, n, true);
      if (pv.dataset.ibPreview === 'ppt') {
        window.awenImageViewer.slides({ name, url: dlUrl });
      } else if (pv.dataset.ibPreview === 'md') {
        window.AwenMdView.openMarkdownUrl({ title: name, path: name, url, downloadUrl: dlUrl });
      } else {
        window.AwenMdView.openModal({ title: name, path: name, downloadUrl: dlUrl, media: { kind: 'pdf', url, downloadUrl: dlUrl } });
      }
      return;
    }

    const t = ev.target.closest?.('[data-ib-src],[data-ib-attn],[data-ib-menu],[data-ib-toggle],[data-ib-trace],[data-ib-show-arch],[data-ib-now],[data-ib-arch],[data-ib-del],[data-ib-delall],[data-ib-redo],[data-ib-talk],[data-ib-fix],[data-ib-untalk],[data-ib-open],[data-ib-chat]');
    if (!t) return;
    if (t.dataset.ibChat != null) {
      ev.preventDefault();
      if (typeof go === 'function') go('#/'); else location.hash = '#/';
      return;
    }
    ev.preventDefault();
    const d = t.dataset;
    if (d.ibSrc) {
      closeSheet();
      V.src = d.ibSrc;
      V.onlyAttn = false;
      return paint();
    }
    if (d.ibAttn != null) { V.onlyAttn = !V.onlyAttn; return paint(); }
    if (d.ibMenu != null) return srcSheet();
    if (d.ibToggle) return toggleCard(d.ibToggle);
    if (d.ibTrace) {
      if (V.traceOpen.has(d.ibTrace)) V.traceOpen.delete(d.ibTrace);
      else V.traceOpen.add(d.ibTrace);
      return paint();
    }
    if (d.ibShowArch != null) { V.showArch = !V.showArch; return paint(); }
    if (d.ibNow != null) return void req({ op: 'now', ...(d.ibNow ? { id: d.ibNow } : {}) }).then(() => say('好，Awen 马上来看')).catch(fail);
    if (d.ibArch) return archive([d.ibArch]);
    if (d.ibDel) return del([d.ibDel]);
    if (d.ibDelall != null) return del(cur().v.filter((x) => x.status === 'arch').map((x) => x.id));
    if (d.ibRedo) return void req({ op: 'redo', id: d.ibRedo }).then(() => say('好，Awen 马上来看')).catch(fail);
    if (d.ibTalk) return talkStart(d.ibTalk);
    if (d.ibFix) return talkStart(d.ibFix, true);
    if (d.ibUntalk != null) { talk = null; return paintTalk(); }
    if (d.ibOpen) return openItem(d.ibOpen);
  });

  const withdraw = (id) => req({ op: 'withdraw', id });
  setInterval(() => { for (const el of document.querySelectorAll('[data-ib-due]')) el.textContent = left(Number(el.dataset.ibDue)); }, 1000);

  // ---------- 投进来（手机分享、电脑快捷收集） ----------
  async function blob(file) {
    const r = await fetch(`/api/inbox/blob?name=${encodeURIComponent(file.name || 'file')}`, { method: 'POST', headers: { authorization: `Bearer ${token()}`, 'content-type': file.type || 'application/octet-stream' }, body: file });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(j.error || `上传失败（${r.status}）`);
    return j.blob;
  }
  async function drop(o) {
    if (!token()) throw new Error('还没登录');
    const blobs = [];
    for (const f of o.files ?? []) blobs.push(await blob(f));
    for (const im of o.images ?? []) {
      const bin = atob(im.data);
      const u8 = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) u8[i] = bin.charCodeAt(i);
      blobs.push(await blob(new File([u8], im.name || 'clipboard.png', { type: im.mime || 'image/png' })));
    }
    const r = await fetch('/api/inbox', { method: 'POST', headers: { authorization: `Bearer ${token()}`, 'content-type': 'application/json' }, body: JSON.stringify({ text: o.text ?? '', via: o.via ?? 'manual', ...(o.source ? { source: o.source } : {}), blobs }) });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(j.error || `没投进去（${r.status}）`);
    return j.id;
  }

  // ---------- 设置 › 外部接入 ----------
  const HK = { tokens: null, err: '', fresh: null };
  async function hkLoad() {
    try { HK.tokens = (await req({ op: 'tokens' })).tokens; HK.err = ''; } catch (err) { HK.err = err.message; }
    if (/^#\/settings\/hooks/.test(location.hash)) hkPaint();
  }
  function hkPaint() {
    const el = document.getElementById('hk-page');
    if (el) el.innerHTML = hkBody();
  }
  const DOC = '/api/inbox/doc';
  async function copyDoc() {
    const text = fetch(DOC).then((r) => { if (!r.ok) throw new Error('说明没取到，再试一次'); return r.text(); });
    try {
      if (window.ClipboardItem && navigator.clipboard?.write) await navigator.clipboard.write([new ClipboardItem({ 'text/plain': text.then((s) => new Blob([s], { type: 'text/plain' })) })]);
      else await navigator.clipboard.writeText(await text);
      say('复制好了，发给你的 AI 就行');
    } catch { say('复制不了，点「打开看看」再手动复制', 'err'); }
  }
  const hookUrl = (t) => `${location.origin}/api/inbox/hook/${t}`;
  function hkBody() {
    if (HK.err) return `<p class="err-text small">${e(HK.err)}</p>`;
    if (!HK.tokens) return '<p class="muted small">加载中…</p>';
    const live = HK.tokens.filter((t) => !t.revokedAt), dead = HK.tokens.filter((t) => t.revokedAt);
    const fresh = HK.fresh ? `<div class="hk-new"><div><b>「${e(HK.fresh.name)}」建好了</b>，下面这个地址只显示这一次，先复制好：</div>
      <code class="hk-code" id="hk-url">${e(hookUrl(HK.fresh.token))}</code>
      <div class="ib-mu">把它和下面的「接入说明」一起交给你的 AI，它就能写好脚本往这推。</div>
      <div class="ib-acts"><button class="ib-b sm" data-hk-copy>${svg('copy')}复制地址</button><button class="ib-b sm ghost" data-hk-ok>好了</button></div></div>` : '';
    const readonlySwitch = (t) => `<div class="hk-read">允许自动只读查证
      <label class="sg-switch"><input type="checkbox" role="switch" aria-label="${e(t?.name || '新来源')}允许自动只读查证"
        ${t ? `data-hk-read="${e(t.id)}"` : 'id="hk-create-read"'}${t?.allowReadonly ? ' checked' : ''}><i></i></label></div>`;
    const row = (t) => `<div class="hk-row${t.revokedAt ? ' dead' : ''}"><span class="ib-av ext">${svg('key')}</span><div class="hk-mn"><div class="hk-t">${e(t.name)}</div>
      <div class="ib-mu">${t.revokedAt ? '已吊销，推不进来了' : `${when(t.createdAt)} 建的 · ${t.lastAt ? `上次 ${when(t.lastAt)}` : '还没用过'} · 共 ${t.count} 条`}</div>
      ${t.revokedAt ? '' : `<div class="hk-wake" role="group" aria-label="推来后叫不叫 Awen">${[[0, '叫 Awen 看'], [1, '只留底']].map(([q, l]) => `<button type="button" class="ib-chip${!!t.quiet === !!q ? ' on' : ''}" aria-pressed="${!!t.quiet === !!q}" data-hk-quiet="${q}" data-id="${e(t.id)}">${l}</button>`).join('')}</div>${readonlySwitch(t)}`}</div>
      ${t.revokedAt ? '' : `<button class="ib-b sm danger" data-hk-revoke="${e(t.id)}" data-name="${e(t.name)}">吊销</button>`}</div>`;
    return `<p class="muted small">每个来源一个地址，可单独吊销。只给信任的来源开启自动查证。收到来信后，Awen 会先只读查资料、备好建议，再到聊天里找你拍板，不会擅自改动或对外回复。选「只留底」时不会自动查。</p>
      ${fresh}
      <h3 class="ib-gh">在用的<small>${live.length} 个</small></h3><div class="hk-list">${live.length ? live.map(row).join('') : '<div class="ib-empty small">还没有</div>'}</div>
      <h3 class="ib-gh">新建一个</h3><form data-hk-form><div class="hk-form"><input id="hk-name" maxlength="40" placeholder="给这个来源起个名，比如：每日构建" autocomplete="off"><button class="ib-b sm" type="submit">生成</button></div>${readonlySwitch()}</form>
      <h3 class="ib-gh">接入说明</h3><div class="hk-list"><div class="hk-row"><span class="ib-av self">${svg('file')}</span><div class="hk-mn"><div class="hk-t">交给你的 AI，照着就能写脚本</div><div class="ib-mu">怎么推、怎么更新、怎么标处理完，都在里面</div>
        <div class="hk-wake"><button type="button" class="ib-b sm" data-hk-doccopy>复制说明</button><button type="button" class="ib-b sm ghost" data-hk-docopen>打开看看</button></div></div></div></div>
      ${desk() ? `<h3 class="ib-gh">电脑快捷收集</h3><p class="muted small">在桌面 App 里，任何地方按 <kbd>${e(hotkeyText())}</kbd>：剪贴板里的文字 / 图片带上，补一句回车就投进收件箱。</p>` : ''}
      ${dead.length ? `<h3 class="ib-gh">吊销了的<small>${dead.length} 个</small></h3><div class="hk-list">${dead.map(row).join('')}</div>` : ''}`;
  }
  window.ibSettingsPage = function () {
    if (!HK.tokens) setTimeout(hkLoad, 0);
    return `<div id="hk-page" class="hk-page">${hkBody()}</div>`;
  };
  window.ibHookCount = () => (HK.tokens ? `${HK.tokens.filter((t) => !t.revokedAt).length} 个` : '');
  document.addEventListener('change', async (ev) => {
    const input = ev.target;
    if (!input.matches?.('[data-hk-read]')) return;
    input.disabled = true;
    try {
      HK.tokens = (await req({ op: 'token_readonly', id: input.dataset.hkRead, allowReadonly: input.checked })).tokens;
    } catch (err) {
      input.checked = !input.checked;
      fail(err);
    } finally { input.disabled = false; }
  });
  document.addEventListener('submit', (ev) => {
    if (!ev.target.matches?.('[data-hk-form]')) return;
    ev.preventDefault();
    const name = document.getElementById('hk-name')?.value.trim();
    if (!name) return say('先起个名', 'err');
    req({ op: 'token_create', name, allowReadonly: ev.target.querySelector('#hk-create-read').checked }).then((r) => { HK.tokens = r.tokens; HK.fresh = { name, token: r.token }; hkPaint(); }).catch(fail);
  });
  document.addEventListener('click', (ev) => {
    const t = ev.target.closest?.('[data-hk-copy],[data-hk-ok],[data-hk-revoke],[data-hk-quiet],[data-hk-doccopy],[data-hk-docopen]');
    if (!t) return;
    ev.preventDefault();
    if (t.dataset.hkCopy != null) return void navigator.clipboard?.writeText(hookUrl(HK.fresh?.token ?? '')).then(() => say('复制好了'), () => say('复制不了，长按地址手动复制', 'err'));
    if (t.dataset.hkDoccopy != null) return void copyDoc();
    if (t.dataset.hkDocopen != null) return void window.AwenMdView?.openMarkdownUrl({ title: '收件箱接入说明', path: 'awen-inbox.md', url: DOC, downloadUrl: DOC });
    if (t.dataset.hkQuiet != null) {
      const quiet = t.dataset.hkQuiet === '1';
      return void req({ op: 'token_quiet', id: t.dataset.id, quiet }).then((r) => { HK.tokens = r.tokens; hkPaint(); say(quiet ? '以后只留底，不叫 Awen' : '以后推来就叫 Awen 看'); }).catch(fail);
    }
    if (t.dataset.hkOk != null) { HK.fresh = null; return hkPaint(); }
    if (t.dataset.hkRevoke) {
      if (!confirm(`吊销「${t.dataset.name}」？吊销后这个地址就推不进来了，收不回。`)) return;
      req({ op: 'token_revoke', id: t.dataset.hkRevoke }).then((r) => { HK.tokens = r.tokens; hkPaint(); say('吊销了'); }).catch(fail);
    }
  });

  window.AwenInbox = { render, onList, sideLink, segTab, count, drop, withdraw, syncCounts, refHtml, cardsHtml, talkPeek: () => (talk ? { inbox: talk.id, ...(talk.fix ? { inboxFix: true } : {}) } : undefined), talkTake: () => { talk = null; paintTalk(); } };
})();
