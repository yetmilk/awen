// 待办（12-21 用户选的电脑 A + 手机 A，稿子见 docs/proposals/awen-todo/；存储和提醒在 relay/src/usertodos.ts）：
// - 电脑：左栏「待你处理」下面加「待办」（绿色数字 = 今天要办 / 已过期的），整页清单按时间分组，顶上一句话快速添加，
//   点一条右侧出详情栏改，鼠标移上去有「转成事项 / 删除」；
// - 手机：Awen 页顶上「聊天｜待你处理｜待办」三段（asktab.js 的 seg），待办页底下常驻添加框，右滑完成、左滑出「转事项 / 删除」，
//   点开从底部弹出编辑；
// - 转成事项：写好的那段话作为你的话发给 Awen，她开事项；关联上事项后这条显示事项号，事项关了自动勾掉；
// - 到点提醒：推送由 relay 发；页面开着时这里再弹一张卡（完成 / 推迟 1 小时 / 打开）。
// app.js 只留接线：路由 #/todo、S.todos、ws 的 todos 消息、左栏入口。
//
// 12-21 智能排期（用户选电脑 C + 手机 C，稿子见 docs/proposals/awen-todo-plan/）：
// - 待办页按天排：电脑是今天起 5 天 + “以后 · 没排上”的周视图（每天有承载量条，拖到别的天 = 你定的，Awen 重排时不挪）；
//   手机顶上一条日期条，点哪天看哪天的先后；
// - 每条带“谁来干”、前置、Awen 排的理由、关联事项现在的状态（做完待验收就变）、催办话术、到点叫醒 Awen；
// - 「让 Awen 重新排」作为你的话发给她；她排完顶上出“调了几条”，能撤销；
// - 「和 Awen 聊这条」：回到聊天，输入框上方带着这条待办；聊天里的待办卡片能勾、能点开、能开事项。
(function () {
  const e = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
  const I = {
    check: '<path d="M20 6 9 17l-5-5"/>',
    alarm: '<circle cx="12" cy="13" r="8"/><path d="M12 9v4l2 2M5 3 2 6M19 3l3 3"/>',
    clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
    user: '<circle cx="12" cy="8" r="4"/><path d="M4 21a8 8 0 0 1 16 0"/>',
    rocket: '<path d="M5 15c-1.5 1.3-2 5-2 5s3.7-.5 5-2c.7-.8.7-2.1-.1-2.9a2.2 2.2 0 0 0-2.9-.1z"/><path d="m12 15-3-3a22 22 0 0 1 2-3.9A12.9 12.9 0 0 1 22 2c0 2.7-.8 7.5-6 11a22.4 22.4 0 0 1-4 2z"/><path d="M9 12H4s.6-3 2-4c1.6-1 5 0 5 0M12 15v5s3-.6 4-2c1-1.6 0-5 0-5"/>',
    trash: '<path d="M3 6h18M8 6V4h8v2M6 6l1 14h10l1-14"/>',
    x: '<path d="M18 6 6 18M6 6l12 12"/>',
    plus: '<path d="M12 5v14M5 12h14"/>',
    todo: '<rect x="3" y="4" width="18" height="17" rx="3"/><path d="m7.5 11 2 2 4-4M8 17h8"/>',
    chat: '<path d="M21 12a8 8 0 0 1-11.6 7.1L4 20l1-4.6A8 8 0 1 1 21 12z"/>',
    spark: '<path d="M12 3v4M12 17v4M3 12h4M17 12h4M6 6l2.5 2.5M15.5 15.5 18 18M6 18l2.5-2.5M15.5 8.5 18 6"/>',
    refresh: '<path d="M21 12a9 9 0 1 1-3-6.7L21 8"/><path d="M21 3v5h-5"/>',
    back: '<path d="M9 14 4 9l5-5"/><path d="M4 9h11a5 5 0 0 1 0 10h-3"/>',
    copy: '<rect x="9" y="9" width="12" height="12" rx="2"/><path d="M5 15V5a2 2 0 0 1 2-2h10"/>',
    pin: '<path d="M12 17v5M9 4h6l-1 6 3 3H7l3-3z"/>',
  };
  const svg = (n, c = '') => `<svg class="ic td-ic ${c}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">${I[n] || ''}</svg>`;
  const CK = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round">${I.check}</svg>`;
  const desk = () => typeof isDesk === 'function' && isDesk();
  const all = () => (typeof S !== 'undefined' && S.todos) || [];
  const byId = (id) => all().find((x) => x.id === id);
  const req = (m) => request({ t: 'todo', ...m }, 10000);
  const say = (t, type, act) => typeof toast === 'function' && toast(t, type, act);
  const fail = (err) => say(err?.message || '没存上，再试一次', 'error');

  let sel = null; // 电脑端详情栏里开着的
  let filter = 'all';
  let showDone = false;

  // ---------- 时间 ----------
  const day0 = (t) => { const d = new Date(t); d.setHours(0, 0, 0, 0); return +d; };
  const dayDiff = (t) => Math.round((day0(t) - day0(Date.now())) / 864e5);
  const WK = '日一二三四五六';
  const hm = (t) => { const d = new Date(t); return `${d.getHours()}:${String(d.getMinutes()).padStart(2, '0')}`; };
  function dueText(x) {
    if (x.at == null) return '';
    const dd = dayDiff(x.at), d = new Date(x.at), tm = x.hasTime !== false ? ' ' + hm(x.at) : '';
    let s;
    if (dd === 0) s = '今天'; else if (dd === 1) s = '明天'; else if (dd === 2) s = '后天'; else if (dd === -1) s = '昨天';
    else if (dd > 0 && dd < 7) s = '周' + WK[d.getDay()]; else if (dd >= 7 && dd < 14) s = '下周' + WK[d.getDay()];
    else s = `${d.getFullYear() !== new Date().getFullYear() ? d.getFullYear() + '年' : ''}${d.getMonth() + 1}月${d.getDate()}日`;
    return s + tm;
  }
  const isOver = (x) => !x.done && x.at != null && (x.hasTime !== false ? x.at < Date.now() : dayDiff(x.at) < 0);
  // ---------- 排期：按天 ----------
  const ymd = (t) => { const d = new Date(t); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
  const dayOff = (n) => { const d = new Date(); d.setHours(12, 0, 0, 0); d.setDate(d.getDate() + n); return ymd(+d); };
  /** 这条排在哪天：Awen / 你排的日子，没排就看截止那天 */
  const dayOf = (x) => x.plan?.day || (x.at != null ? ymd(x.at) : null);
  const DAYS = 5; // 今天起显示几天
  /** 放在哪一列：0..4 是今天起第几天（排的日子过了还没做的放今天），later 以后 / 没排上 */
  function colOf(x) {
    const d = dayOf(x);
    if (!d) return 'later';
    for (let i = 0; i < DAYS; i++) if (d === dayOff(i)) return i;
    return d < dayOff(0) ? 0 : 'later';
  }
  const lateOf = (x) => { const d = dayOf(x); return !!d && d < dayOff(0); };
  const dayName = (i) => (i === 0 ? '今天' : i === 1 ? '明天' : '周' + WK[new Date(Date.now() + i * 864e5).getDay()]);
  const dayNum = (i) => new Date(Date.now() + i * 864e5).getDate();
  const inCol = (c) => open().filter((x) => colOf(x) === c).sort((a, b) => (dayOf(a) ?? '9') .localeCompare(dayOf(b) ?? '9') || (a.plan?.order ?? 999) - (b.plan?.order ?? 999) || (a.at ?? 9e15) - (b.at ?? 9e15) || a.createdAt - b.createdAt);
  const meta = () => (typeof S !== 'undefined' && S.todoMeta) || {};
  const cap = () => meta().capacity || 5;
  const LANE = { ai: 'AI 先跑', ok: '要你拍板', me: '你自己做', other: '等别人' };
  function bucket(x) {
    if (x.done) return 'done';
    if (x.at == null) return 'none';
    if (isOver(x)) return 'over';
    const dd = dayDiff(x.at);
    return dd <= 0 ? 'today' : dd === 1 ? 'tom' : dd < 7 ? 'week' : 'later';
  }
  const BK = [['over', '已过期'], ['today', '今天'], ['tom', '明天'], ['week', '这周'], ['later', '以后'], ['none', '没定时间']];
  const open = () => all().filter((x) => !x.done);
  const todayN = () => open().filter((x) => colOf(x) === 0 || ['over', 'today'].includes(bucket(x))).length;
  const toLocalInput = (t) => (t == null ? '' : new Date(t - new Date(t).getTimezoneOffset() * 6e4).toISOString().slice(0, 16));

  // ---------- 项目 ----------
  function projects() {
    const names = new Set();
    for (const p of (typeof S !== 'undefined' && S.projects) || []) if (!p.chat && p.name) names.add(p.name);
    for (const x of all()) if (x.project) names.add(x.project);
    return [...names];
  }
  const PCOL = ['#2f5d4d', '#46707c', '#a8650f', '#7a5a9c', '#b3412e', '#5b7f16'];
  const pcol = (name) => { let h = 0; for (const c of name) h = (h * 31 + c.charCodeAt(0)) >>> 0; return PCOL[h % PCOL.length]; };

  // ---------- 一句话添加：明晚8点 / 下周一 / #项目 / @负责人 ----------
  function parseQuick(s0) {
    let t = s0, at = null, hasTime = false, project = null, who = null;
    const pm = t.match(/#(\S+)/);
    if (pm) {
      const q = pm[1].toLowerCase();
      const hit = projects().find((n) => n.toLowerCase() === q) ?? projects().find((n) => n.toLowerCase().startsWith(q));
      project = hit ?? pm[1];
      t = t.replace(pm[0], '');
    }
    const wm = t.match(/@(\S+)/);
    if (wm) { who = wm[1]; t = t.replace(wm[0], ''); }
    const d = new Date();
    let hit = false;
    const dm = t.match(/(今天|今晚|明天|明晚|明早|后天|下周[一二三四五六日天]|周[一二三四五六日天])(?:之前|以前|前(?![台端面后往]))?/); // “周五前把…”：连“前”一起去掉
    if (dm) {
      hit = true;
      const w = dm[1];
      if (w.startsWith('明')) d.setDate(d.getDate() + 1);
      else if (w === '后天') d.setDate(d.getDate() + 2);
      else if (w.includes('周')) {
        const tgt = WK.indexOf(w.slice(-1).replace('天', '日'));
        const add = w.startsWith('下周') ? ((8 - d.getDay()) % 7 || 7) + ((tgt + 6) % 7) : ((tgt - d.getDay() + 7) % 7 || 7);
        d.setDate(d.getDate() + add);
      }
      if (w.endsWith('晚')) { d.setHours(20, 0, 0, 0); hasTime = true; }
      else if (w === '明早') { d.setHours(9, 0, 0, 0); hasTime = true; }
      else d.setHours(9, 0, 0, 0);
      t = t.replace(dm[0], '');
    }
    const tm = t.match(/(\d{1,2})(?:[:：](\d{2})|点半?)/);
    if (tm && +tm[1] < 24) {
      hit = true;
      let h = +tm[1];
      const m = tm[2] ? +tm[2] : tm[0].includes('半') ? 30 : 0;
      if (((dm && dm[1].endsWith('晚')) || /下午|晚上/.test(t)) && h < 12) h += 12;
      d.setHours(h, m, 0, 0);
      hasTime = true;
      if (!dm && +d < Date.now()) d.setDate(d.getDate() + 1); // 只说了钟点、已经过了：算明天
      t = t.replace(tm[0], '').replace(/下午|晚上|上午/, '');
    }
    if (hit) at = +d;
    return { title: t.replace(/\s+/g, ' ').trim(), at, hasTime, project, who };
  }
  function qaPreview() {
    const i = document.getElementById('td-qa'), h = document.getElementById('td-qh');
    if (!i || !h) return;
    const v = i.value.trim();
    if (!v) { h.innerHTML = desk() ? '<span>回车添加 · 可以写「明晚8点」「下周一」「#项目」「@负责人」</span>' : ''; return; }
    const p = parseQuick(v), a = [];
    if (p.at != null) a.push(`<span class="td-pv">${svg('clock')}${dueText({ at: p.at, hasTime: p.hasTime })}${p.hasTime ? ' 提醒' : ''}</span>`);
    if (p.project) a.push(`<span class="td-pv">${e(p.project)}</span>`);
    if (p.who) a.push(`<span class="td-pv">${svg('user')}${e(p.who)} 负责</span>`);
    h.innerHTML = a.join('');
  }
  function addQuick() {
    const i = document.getElementById('td-qa');
    const v = i?.value.trim();
    if (!v) return;
    const p = parseQuick(v);
    const item = { title: p.title || v, ...(p.at != null ? { at: p.at, hasTime: p.hasTime, remind: p.hasTime } : {}), ...(p.project ? { project: p.project } : {}), ...(p.who ? { who: p.who } : {}) };
    i.value = '';
    qaPreview();
    req({ op: 'add', item }).then((x) => {
      if (filter !== 'all' && filter !== 'today') filter = 'all';
      if (x) pday = colOf(x); // 手机：跳到新加的那天
      flashId = x?.id;
      const look = x && awenUp();
      if (look) { placing.set(x.id, Date.now()); setTimeout(paint, 3 * 60_000 + 500); }
      paint();
      say(look ? '收到，Awen 看看放哪天合适' : '加好了' + (x?.at != null ? `，${dueText(x)}${x.remind ? ' 提醒你' : ''}` : ''));
    }).catch((err) => { i.value = v; fail(err); });
    i.focus();
  }
  let flashId = null;
  // 刚加的、Awen 正在看放哪天：她排好了 / 过了 3 分钟就不显示（电脑不在线、没接电脑的不说“在看”）
  const placing = new Map();
  const awenUp = () => ((typeof S !== 'undefined' && S.machines) || []).some((m) => m.online);
  function placingNow(x) {
    const t = placing.get(x.id);
    if (!t) return false;
    if (x.plan || x.taskId || x.done || Date.now() - t > 3 * 60_000) { placing.delete(x.id); return false; }
    return true;
  }

  // ---------- 片段 ----------
  // 点了转成事项、还没关联上事项：10 分钟内显示“已交给 Awen”；过了还没关联上，放出“转成事项”能再转一次
  const converting = (x) => !!x.convertAt && !x.taskId && !x.done && Date.now() - x.convertAt < 10 * 60_000;
  function taskChip(x) {
    if (x.taskId) {
      const t = ((typeof S !== 'undefined' && S.tasks) || []).find((y) => y.id === x.taskId);
      const b = t?.board;
      const st = !t ? '' : t.status === 'closed' ? '已关闭' : b?.on === 'close' ? '做完了 · 待你验收' : b?.on === 'user' ? '在等你' : '在办';
      const cls = t?.status === 'closed' ? ' off' : b?.on === 'close' || b?.on === 'user' ? ' wait' : '';
      return `<a class="td-task${cls}" href="#/t/${e(x.taskId)}" data-td-stop>${t?.status === 'closed' || cls ? '' : '<i></i>'}${t ? `${t.no ? '#' + t.no + ' ' : ''}${st}` : '事项'}</a>`;
    }
    if (converting(x)) return '<span class="td-task wait"><i></i>已交给 Awen</span>';
    return '';
  }
  /** 前置里还没做完的 */
  function depsOpen(x) {
    return (x.after ?? []).map((r) => {
      if (r.startsWith('task:')) { const t = ((typeof S !== 'undefined' && S.tasks) || []).find((y) => y.id === r.slice(5)); return t && t.status !== 'closed' ? `#${t.no ?? ''} ${t.title}` : null; }
      const y = byId(r);
      return y && !y.done ? y.title : null;
    }).filter(Boolean);
  }
  /** 人名超过 2 个缩成「xyz 等 3 人」（完整名单放 title 里悬停看） */
  function whoShort(who) {
    const ns = String(who).split(/\s*[、,，;；/]\s*/).filter(Boolean);
    return ns.length > 2 ? `${ns[0]} 等 ${ns.length} 人` : String(who);
  }
  function metaHtml(x, short) {
    const a = [];
    if (x.lane && !x.done) a.push(x.lane === 'other' && x.who ? `<span class="td-lane other" title="${e(LANE.other + ' · ' + x.who)}">${LANE.other} · ${e(whoShort(x.who))}</span>` : `<span class="td-lane ${e(x.lane)}">${LANE[x.lane] ?? ''}</span>`);
    if (x.plan?.by === 'user' && !x.done) a.push(`<span class="td-pinned" title="你定的日子，Awen 重排时不挪">${svg('pin')}你定的</span>`);
    if (lateOf(x) && !x.done) a.push('<span class="td-due over">排的日子过了</span>');
    for (const d of depsOpen(x).slice(0, 2)) a.push(`<span class="td-dep">等「${e(d)}」</span>`);
    if (x.at != null) {
      const o = isOver(x), t = !o && bucket(x) === 'today';
      a.push(`<span class="td-due${o ? ' over' : t ? ' today' : ''}">${svg(x.remind ? 'alarm' : 'clock')}${dueText(x)}${o ? ' · 过期' : ''}</span>`);
    }
    if (x.who && x.lane !== 'other') a.push(`<span class="td-who" title="${e(x.who)} 负责">${svg('user')}<span>${e(whoShort(x.who))} 负责</span></span>`);
    if (x.wake && x.wake.firedAt !== x.wake.at && !x.done) a.push(`<span class="td-due">${svg('alarm')}${dueText({ at: x.wake.at, hasTime: true })} 叫醒 Awen</span>`);
    if (x.project && !short) a.push(`<span class="td-proj"><i style="background:${pcol(x.project)}"></i>${e(x.project)}</span>`);
    const tc = taskChip(x);
    if (tc) a.push(tc);
    if (x.from && !short) a.push(`<span class="td-from">来自${e(x.from)}</span>`);
    if (x.talkSeqs?.length && !short) a.push(`<button class="td-src" data-td-jump="${x.talkSeqs.at(-1)}">${svg('chat')}聊过 ↩</button>`);
    else if (x.chatSeq && !short) a.push(`<button class="td-src" data-td-jump="${x.chatSeq}">来自聊天 ↩</button>`);
    if (placingNow(x)) a.push('<span class="td-placing"><i class="td-spin"></i>Awen 在看放哪天…</span>');
    const why = x.plan?.why && !x.done ? `<div class="td-why">${svg('spark')}<span>${e(x.plan.why)}</span></div>` : '';
    return (a.length ? `<div class="td-meta">${a.join('')}</div>` : '') + why;
  }
  const ckHtml = (x) => `<button class="td-ck${x.done ? ' on' : ''}${isOver(x) ? ' over' : ''}" data-td-ck="${e(x.id)}" role="checkbox" aria-checked="${!!x.done}" aria-label="${x.done ? '改回没做' : '标记完成'}">${CK}</button>`;
  function rowHtml(x) {
    const ops = desk() && !x.done ? `<div class="td-ops"><button class="td-tobtn" data-td-talk="${e(x.id)}">${svg('chat')}和 Awen 聊</button>${x.taskId || converting(x) ? '' : `<button class="td-tobtn" data-td-convert="${e(x.id)}">${svg('rocket')}转成事项</button>`}<button class="td-iconbtn" title="删除" data-td-del="${e(x.id)}">${svg('trash')}</button></div>`
      : !desk() && !x.done ? `<button class="td-talkb" data-td-talk="${e(x.id)}" aria-label="和 Awen 聊这条">${svg('chat')}</button>` : '';
    return `<div class="td-row${x.done ? ' done' : ''}${sel === x.id && desk() ? ' sel' : ''}${flashId === x.id ? ' flash' : ''}" data-td-row="${e(x.id)}">
      ${ckHtml(x)}
      <div class="td-bd" data-td-open="${e(x.id)}"><div class="td-tt">${e(x.title)}</div>${x.note ? `<div class="td-nt">${e(x.note.split('\n')[0])}</div>` : ''}${metaHtml(x)}</div>${ops}</div>`;
  }
  function swHtml(x) {
    if (desk()) return rowHtml(x);
    const acts = `${x.taskId || converting(x) || x.done ? '' : `<button class="td-sw-cv" data-td-convert="${e(x.id)}">${svg('rocket')}转事项</button>`}<button class="td-sw-del" data-td-del="${e(x.id)}">${svg('trash')}删除</button>`;
    return `<div class="td-sw" data-td-sw="${e(x.id)}"><div class="td-under"><div class="td-under-l">${svg('check')}${x.done ? '改回没做' : '完成'}</div><div class="td-under-r">${acts}</div></div>${rowHtml(x)}</div>`;
  }
  function passFilter(x) {
    if (filter === 'all') return true;
    if (filter === 'today') return ['over', 'today'].includes(bucket(x));
    if (filter === 'other') return !!x.who;
    if (filter === 'ai') return !!(x.taskId || converting(x));
    return x.project === filter.slice(2);
  }
  function filtersHtml() {
    const o = open();
    const f = [['all', '全部', o.length], ['today', '今天', todayN()], ['other', '等别人', o.filter((x) => x.who).length], ['ai', '已交给 AI', o.filter((x) => x.taskId || converting(x)).length]];
    const ps = [...new Set(o.map((x) => x.project).filter(Boolean))].map((p) => ['p:' + p, p, o.filter((x) => x.project === p).length]);
    if (filter.startsWith('p:') && !ps.some((p) => p[0] === filter)) filter = 'all';
    return `<div class="td-filters">${[...f, ...ps].filter(([k, , n]) => n || k === 'all' || k === filter).map(([k, l, n]) => `<button class="td-chip${filter === k ? ' on' : ''}" data-td-filter="${e(k)}">${e(l)} <span>${n}</span></button>`).join('')}</div>`;
  }
  function listHtml() {
    const gs = BK.map(([k, l]) => ({ k, l, it: all().filter((x) => bucket(x) === k && passFilter(x)) })).filter((g) => g.it.length);
    let h = gs.map((g) => `<div class="td-gh${g.k === 'over' ? ' over' : ''}">${g.l}<span>${g.it.length}</span></div><div class="td-list">${g.it.map(swHtml).join('')}</div>`).join('');
    if (!gs.length) h = `<div class="empty-state">${all().length ? '这里没有要办的了 🎉' : '还没有待办或备忘<br><small class="muted">在下面写一句就能加，比如「明晚8点 跟小何对接口」；也可以直接跟 Awen 说</small>'}</div>`;
    const dl = all().filter((x) => x.done && passFilter(x));
    if (dl.length) h += `<div class="td-gh">已完成<span>${dl.length}</span><button data-td-done-toggle>${showDone ? '收起' : '展开'}</button></div>${showDone ? `<div class="td-list">${dl.map(swHtml).join('')}</div>` : ''}`;
    return h;
  }
  // ---------- 按天排（电脑周视图 / 手机日期条） ----------
  let pday = 0; // 手机：看哪天（0..4 / 'later'）
  function capHtml(c) {
    if (c === 'later') return '<div class="td-cap"><span>以后 · 没排上</span></div>';
    const xs = inCol(c), n = xs.length, mins = xs.reduce((m, x) => m + (x.est || 30), 0);
    return `<div class="td-cap"><span>${n}/${cap()} 件</span><span class="td-bar"><i class="${n >= cap() ? 'full' : ''}" style="width:${Math.min(100, (n / cap()) * 100)}%"></i></span><span>约 ${(mins / 60).toFixed(1)} 小时</span></div>`;
  }
  function cardHtml(x) {
    return `<div class="td-card${sel === x.id ? ' sel' : ''}${flashId === x.id ? ' flash' : ''}" draggable="true" data-td-drag="${e(x.id)}" data-td-row="${e(x.id)}">
      ${ckHtml(x)}<div class="td-bd" data-td-open="${e(x.id)}"><div class="td-tt">${e(x.title)}</div>${metaHtml(x, true)}</div></div>`;
  }
  function weekHtml() {
    const cols = [...Array.from({ length: DAYS }, (_, i) => i), 'later'];
    return `<div class="td-week">${cols.map((c) => `<div class="td-dayc${c === 0 ? ' today' : ''}" data-td-drop="${c}">
      <div class="td-dh">${c === 'later' ? '以后 · 没排上' : `${dayName(c)} <small>${dayNum(c)} 日</small>`}</div>${c === 'later' ? '' : capHtml(c)}
      <div class="td-cards">${inCol(c).map(cardHtml).join('') || '<div class="td-empty muted small">空</div>'}</div></div>`).join('')}</div>`;
  }
  function stripHtml() {
    const cols = [...Array.from({ length: DAYS }, (_, i) => i), 'later'];
    return `<div class="td-strip">${cols.map((c) => { const n = inCol(c).length; return `<button class="${pday === c ? 'on' : ''}" data-td-day="${c}">${c === 'later' ? '以后' : dayName(c)}<b>${c === 'later' ? '…' : dayNum(c)}</b><span class="td-dots">${'<i></i>'.repeat(Math.min(n, 4))}</span></button>`; }).join('')}</div>`;
  }
  function dayListHtml() {
    const xs = inCol(pday);
    return `${pday === 'later' ? '' : capHtml(pday)}<div class="td-list">${xs.map(swHtml).join('') || `<div class="empty-state small">${pday === 'later' ? '没有以后 / 没排上的' : '这天没排'}</div>`}</div>`;
  }
  function doneHtml() {
    const dl = all().filter((x) => x.done);
    if (!dl.length) return '';
    return `<div class="td-gh">已完成<span>${dl.length}</span><button data-td-done-toggle>${showDone ? '收起' : '展开'}</button></div>${showDone ? `<div class="td-list">${dl.map(swHtml).join('')}</div>` : ''}`;
  }
  // Awen 上一次排期：调了哪些（一天内、没撤销、没点知道了）
  let planBusy = 0;
  const seenPlan = () => { try { return +localStorage.getItem('td-plan-seen') || 0; } catch { return 0; } };
  function bannerHtml() {
    const l = meta().last;
    if (planBusy && Date.now() - planBusy < 3 * 60_000 && !(l && l.at > planBusy)) return `<div class="td-banner"><span class="td-spin"></span><div>交给 Awen 了，她在重新排…</div></div>`;
    planBusy = 0;
    if (!l || l.undone || l.at <= seenPlan() || Date.now() - l.at > 864e5) return '';
    const rows = l.changes.slice(0, 6).map((c) => `<li>「${e(c.title)}」${c.from ? e(c.from) : '没排'} → ${c.to ? e(c.to) : '不排'}${c.why ? `<small>（${e(c.why)}）</small>` : ''}</li>`).join('');
    return `<div class="td-banner"><span class="td-av">A</span><div style="flex:1;min-width:0"><b>Awen ${hhmm(l.at)} 调了 ${l.changes.length} 条</b>${l.note ? `<span class="muted"> · ${e(l.note)}</span>` : ''}<ul>${rows}</ul>${l.changes.length > 6 ? `<div class="muted small">还有 ${l.changes.length - 6} 条</div>` : ''}
      <div class="td-bacts"><button class="td-b sm ghost" data-td-undoplan>撤销</button><button class="td-b sm ghost" data-td-seen="${l.at}">知道了</button></div></div></div>`;
  }
  const hhmm = (t) => { const d = new Date(t); return `${d.getHours()}:${String(d.getMinutes()).padStart(2, '0')}`; };
  const headBtns = () => `<div class="td-hbtns"><button class="td-b sm ghost" data-td-wakes>${svg('alarm')}Awen 什么时候来看</button><button class="td-b sm" data-td-replan>${svg('refresh')}让 Awen 重新排</button></div>`;
  function wakesLayer() {
    // 只列跟待办有关的；其他提醒在 设置 › 自动唤醒（wakes.js）
    const all = meta().wakes ?? [];
    const isTodo = (w) => (w.kind ? w.kind === 'todo' : !!w.todoId || /待办/.test(w.note || ''));
    const ws = all.filter(isTodo);
    const others = all.length - ws.length;
    const tw = open().filter((x) => x.wake && x.wake.firedAt !== x.wake.at);
    const rows = [
      ...ws.map((w) => `<div class="td-wk"><b>${w.daily ? '每天 ' + e(w.daily) : w.cron ? e(w.repeat || w.cron) : e(dueText({ at: w.at, hasTime: true }))}</b><div>${e(w.note)}${w.todoId && byId(w.todoId) ? `<small>关于「${e(byId(w.todoId).title)}」</small>` : ''}${w.cron && w.next ? `<small>下次 ${e(dueText({ at: w.next, hasTime: true }))}</small>` : ''}</div></div>`),
      ...tw.map((x) => `<div class="td-wk"><b>${e(dueText({ at: x.wake.at, hasTime: true }))}</b><div>「${e(x.title)}」到点叫醒 Awen${x.wake.note ? '：' + e(x.wake.note) : ''}<small>这条待办上设的</small></div></div>`),
    ];
    openLayer('wakes', `<h3>${svg('alarm')}Awen 什么时候来看待办<button class="td-x" data-td-close>关闭</button></h3>
      <div class="td-scroll"><div class="td-hint" style="margin-bottom:8px">到点叫醒的是 Awen 本人：她会过一遍待办、重排、备好材料再找你。每天几点来看写在你的规矩里，改规矩或者跟她说一句就变。</div>
      <div class="td-list">${rows.join('') || '<div class="td-wk"><div class="muted">还没有。直接跟她说“每天早上 9 点帮我过一遍待办”就行。</div></div>'}
      <div class="td-wk"><b>有变化时</b><div>前置做完、关联事项做完待验收、你改了截止：系统叫 Awen 看要不要重排<small>一天最多 6 次</small></div></div></div>
      <a class="td-wk-more" href="#/settings/wakes" data-td-stop>${svg('alarm')}<span>${others ? `其他定时（${others} 个，比如生活提醒）和事项回头看` : '生活提醒、事项回头看这些'}在设置里管</span><b>全部唤醒 ›</b></a></div>
      <div class="td-foot"><a class="td-b sm ghost" href="#/settings/rules" data-td-stop>去改规矩</a><button class="td-b sm" data-td-close>好的</button></div></div>`);
  }

  // ---------- 和 Awen 聊这条 / 跳回聊天 ----------
  let talk = null; // { id, title }
  function talkStart(id) {
    const x = byId(id);
    if (!x) return;
    talk = { id: x.id, title: x.title };
    closeLayer();
    if (typeof go === 'function') go('#/'); else location.hash = '#/';
    setTimeout(() => { paintTalk(); document.getElementById('msg')?.focus({ preventScroll: true }); }, 350);
  }
  function paintTalk() {
    const footer = document.querySelector('#sup-chat footer.composer') || (document.getElementById('sup-chat') && document.querySelector('footer.composer'));
    let bar = document.querySelector('footer.composer > .td-tbar');
    if (!footer || !talk) return void bar?.remove();
    const html = `<div class="qbar-in"><b>关于待办</b><span>${e(talk.title)}</span></div><button type="button" class="qbar-x" data-td-untalk aria-label="不带这条待办">×</button>`;
    if (!bar) { bar = document.createElement('div'); bar.className = 'td-tbar'; footer.prepend(bar); }
    if (bar.__html !== html) { bar.innerHTML = html; bar.__html = html; }
  }
  let traf = 0;
  new MutationObserver(() => { if (!talk || traf) return; traf = requestAnimationFrame(() => { traf = 0; paintTalk(); }); }).observe(document.documentElement, { childList: true, subtree: true });
  function jumpChat(seq) {
    closeLayer();
    const onChat = () => document.querySelector('#sup-chat #timeline');
    if (!onChat()) { if (typeof go === 'function') go('#/'); else location.hash = '#/'; }
    let n = 0;
    const tick = () => { if (onChat() && window.AwenQuote?.jump) return void window.AwenQuote.jump(+seq); if (++n < 30) setTimeout(tick, 150); };
    setTimeout(tick, 200);
  }

  // ---------- 聊天里的待办卡片 ----------
  function cardsHtml(ev) {
    return `<div class="td-ccard" data-td-ccard="${e((ev.todoCards ?? []).join(','))}">${cardsInner(ev.todoCards ?? [])}</div>`;
  }
  function cardsInner(ids) {
    const rows = ids.map((id) => {
      const x = byId(id);
      if (!x) return '<div class="td-crow gone muted small">（这条已经删了）</div>';
      const d = dayOf(x);
      const when = d ? (colOf(x) === 'later' ? d.slice(5).replace('-', '/') : dayName(colOf(x))) : '';
      const btn = x.done ? '' : x.lane === 'ai' && !x.taskId && !converting(x) ? `<button class="td-tobtn" data-td-convert="${e(x.id)}">${svg('rocket')}开事项</button>` : x.chase ? `<button class="td-tobtn" data-td-copy="${e(x.id)}">${svg('copy')}催办话术</button>` : '';
      return `<div class="td-crow${x.done ? ' done' : ''}" data-td-row="${e(x.id)}">${ckHtml(x)}<div class="td-bd" data-td-open="${e(x.id)}"><div class="td-tt">${e(x.title)}</div>${metaHtml({ ...x, plan: x.plan ? { ...x.plan, why: undefined } : undefined }, true).replace('<div class="td-meta">', `<div class="td-meta">${when ? `<span class="td-when">排在${e(when)}</span>` : ''}`)}${x.chase && !x.done && x.lane === 'other' ? `<div class="td-chase">${e(x.chase)}</div>` : ''}</div>${btn}</div>`;
    }).join('');
    return `<div class="td-chead">${svg('todo')}<b>待办</b><span>${ids.length} 条</span><a href="#/todo">在待办里看 →</a></div>${rows}`;
  }
  function paintCards() {
    for (const c of document.querySelectorAll('[data-td-ccard]')) { const h = cardsInner(c.dataset.tdCcard.split(',').filter(Boolean)); if (c.__h !== h) { c.innerHTML = h; c.__h = h; } }
  }
  function refHtml(t) {
    return `<button class="td-qref" data-td-open="${e(t.id)}">${svg('todo')}关于待办：${e(t.title)}</button>`;
  }
  function copyChase(id) {
    const x = byId(id);
    if (!x?.chase) return;
    if (typeof copyText === 'function') copyText(x.chase); else navigator.clipboard?.writeText(x.chase);
    say('催办话术复制好了，去发给对方吧');
  }

  // ---------- 拖到别的天（电脑） ----------
  let dragId = null;
  document.addEventListener('dragstart', (ev) => { const c = ev.target.closest?.('[data-td-drag]'); if (!c) return; dragId = c.dataset.tdDrag; ev.dataTransfer.setData('text/plain', dragId); ev.dataTransfer.effectAllowed = 'move'; c.classList.add('dragging'); });
  document.addEventListener('dragend', () => { dragId = null; document.querySelectorAll('.td-card.dragging, .td-dayc.over').forEach((n) => n.classList.remove('dragging', 'over')); });
  document.addEventListener('dragover', (ev) => { const c = dragId && ev.target.closest?.('[data-td-drop]'); if (!c) return; ev.preventDefault(); document.querySelectorAll('.td-dayc.over').forEach((n) => n !== c && n.classList.remove('over')); c.classList.add('over'); });
  document.addEventListener('drop', (ev) => {
    const c = dragId && ev.target.closest?.('[data-td-drop]');
    if (!c) return;
    ev.preventDefault();
    const id = dragId, col = c.dataset.tdDrop === 'later' ? 'later' : +c.dataset.tdDrop;
    // 放在哪张卡前面：先后跟着变
    const before = ev.target.closest('[data-td-drag]')?.dataset.tdDrag;
    const list = col === 'later' ? [] : inCol(col).filter((y) => y.id !== id);
    const bi = before ? list.findIndex((y) => y.id === before) : -1;
    const order = col === 'later' ? undefined : bi < 0 ? list.length : bi - 0.5;
    pin(id, col === 'later' ? null : dayOff(col), order);
  });
  function pin(id, day, order) {
    const x = byId(id);
    if (!x) return;
    if (day) x.plan = { ...(x.plan ?? {}), day, order, by: 'user', at: Date.now() }; else delete x.plan;
    flashId = id;
    paint();
    req({ op: 'pin', id, day, ...(order != null ? { order } : {}) }).then(() => say(day ? `排到${(() => { for (let i = 0; i < DAYS; i++) if (dayOff(i) === day) return dayName(i); return day; })()}了（你定的，Awen 不挪）` : '不排了')).catch(fail);
  }

  const qaHtml = (ph) => `<div class="td-qadd">${svg('plus', 'td-qplus')}<input id="td-qa" placeholder="${e(ph)}" autocomplete="off" enterkeyhint="done" maxlength="300"><button class="td-qgo" data-td-qa>添加</button></div><div class="td-qhint" id="td-qh"></div>`;

  // 到点叫醒 Awen 的几个选项：[key, 文字, 能不能选]
  function wakeAt(x, k) {
    const d0 = dayOf(x);
    const base = d0 ? new Date(d0 + 'T00:00:00') : null;
    if (k === 'h1') return x.at != null && x.hasTime !== false ? x.at - 3600_000 : null;
    if (k === 'eve' && base) { const d = new Date(base); d.setDate(d.getDate() - 1); d.setHours(21, 0, 0, 0); return +d; }
    if (k === 'morn' && base) { const d = new Date(base); d.setHours(8, 30, 0, 0); return +d; }
    return null;
  }
  const wakeOpts = (x) => [['off', '不用', true], ['h1', '提前 1 小时', wakeAt(x, 'h1') > Date.now()], ['eve', '前一晚 21:00', wakeAt(x, 'eve') > Date.now()], ['morn', '当天 8:30', wakeAt(x, 'morn') > Date.now()]];
  const wakeKey = (x) => (!x.wake ? 'off' : ['h1', 'eve', 'morn'].find((k) => wakeAt(x, k) === x.wake.at) ?? '');

  // ---------- 编辑 ----------
  function editorHtml(x) {
    const quick = [['tonight', '今晚 8 点'], ['tom', '明天上午'], ['mon', '下周一'], ['none', '不定时间']];
    const ps = projects();
    return `<div class="td-ed" data-td-ed="${e(x.id)}">
      <textarea class="td-ti" rows="1" data-f="title" maxlength="300">${e(x.title)}</textarea>
      ${x.from ? `<div class="td-from">来自${e(x.from)}</div>` : ''}
      <label class="td-fl"><span class="td-lb">备注</span><textarea class="td-no" data-f="note" placeholder="写点细节…" maxlength="4000">${e(x.note || '')}</textarea></label>
      <div class="td-fl"><span class="td-lb">项目</span><div class="td-opts"><button class="td-chip${!x.project ? ' on' : ''}" data-td-proj="">不挂项目</button>${ps.map((p) => `<button class="td-chip${x.project === p ? ' on' : ''}" data-td-proj="${e(p)}"><i class="td-pdot" style="background:${pcol(p)}"></i>${e(p)}</button>`).join('')}</div></div>
      <div class="td-fl"><span class="td-lb">时间</span><div class="td-opts">${quick.map(([k, l]) => `<button class="td-chip" data-td-when="${k}">${l}</button>`).join('')}</div>
        <div class="td-f2"><input type="datetime-local" data-f="at" value="${toLocalInput(x.at)}"><span class="td-hint">${x.at != null ? dueText(x) : '没定时间'}</span></div></div>
      <div class="td-fl"><div class="td-f2"><span class="td-lb" style="flex:1">到点提醒我${x.at == null ? '（先定个时间）' : ''}</span><button class="td-sw-btn${x.remind && x.at != null ? ' on' : ''}" data-td-remind role="switch" aria-checked="${!!(x.remind && x.at != null)}" aria-label="到点提醒"></button></div>
        ${x.remind && x.at != null ? '<div class="td-hint">到点推送到手机；页面开着时也会弹出来，能直接点完成或推迟</div>' : ''}</div>
      <div class="td-fl"><span class="td-lb">谁负责</span><div class="td-f2"><button class="td-chip${!x.who ? ' on' : ''}" data-td-me>我自己</button><input class="td-txt" data-f="who" placeholder="别人负责就写名字" value="${e(x.who || '')}" maxlength="40"></div></div>
      <div class="td-fl"><span class="td-lb">谁来干 <small class="muted">Awen 先判断，你点了就按你的</small></span><div class="td-opts">${Object.entries(LANE).map(([k, l]) => `<button class="td-chip${x.lane === k ? ' on' : ''}" data-td-lane="${k}">${l}</button>`).join('')}</div></div>
      <div class="td-fl"><span class="td-lb">排在哪天 <small class="muted">${x.plan?.by === 'user' ? '你定的，Awen 重排时不挪' : x.plan ? 'Awen 排的，会跟着变化调' : '还没排'}</small></span>
        <div class="td-opts">${Array.from({ length: DAYS }, (_, i) => `<button class="td-chip${x.plan?.day === dayOff(i) ? ' on' : ''}" data-td-pin="${dayOff(i)}">${dayName(i)}</button>`).join('')}<button class="td-chip${!x.plan ? ' on' : ''}" data-td-pin="">不排</button></div>
        ${x.plan?.why ? `<div class="td-whybox">${svg('spark')}${e(x.plan.why)}</div>` : ''}</div>
      ${x.after?.length ? `<div class="td-fl"><span class="td-lb">前置 <small class="muted">这些做完才能开始</small></span><div class="td-opts">${x.after.map((r) => { const y = r.startsWith('task:') ? null : byId(r); const t = r.startsWith('task:') ? ((typeof S !== 'undefined' && S.tasks) || []).find((z) => z.id === r.slice(5)) : null; return `<span class="td-chip">${y ? `${y.done ? '✓ ' : ''}${e(y.title)}` : t ? `${t.status === 'closed' ? '✓ ' : ''}#${t.no ?? ''} ${e(t.title)}` : '（已删）'}</span>`; }).join('')}</div></div>` : ''}
      <div class="td-fl"><span class="td-lb">到点叫醒 Awen <small class="muted">她提前准备，不只是响一下</small></span><div class="td-opts">${wakeOpts(x).map(([k, l, ok]) => `<button class="td-chip${k === wakeKey(x) ? ' on' : ''}" data-td-wake="${k}"${ok ? '' : ' disabled'}>${l}</button>`).join('')}</div>
        ${x.wake ? `<div class="td-hint">${dueText({ at: x.wake.at, hasTime: true })} Awen 会醒来，翻相关事项和聊天把要用的整理好，再提醒你${x.wake.firedAt === x.wake.at ? '（已经叫过了）' : ''}</div>` : ''}</div>
      ${x.chase ? `<div class="td-fl"><span class="td-lb">催办话术 <small class="muted">Awen 备好的</small></span><div class="td-chase">${e(x.chase)}</div><div><button class="td-b sm ghost" data-td-copy="${e(x.id)}">${svg('copy')}复制</button></div></div>` : ''}
      ${x.taskId || converting(x) ? `<div class="td-taskbox">${svg('rocket')}${x.taskId ? `关联事项 ${taskChip(x)}` : '已交给 Awen 开事项，开好会关联到这里'}</div>` : ''}
      ${x.chatSeq || x.talkSeqs?.length ? `<div class="td-opts">${x.chatSeq ? `<button class="td-chip" data-td-jump="${x.chatSeq}">${svg('back')}回到那段聊天</button>` : ''}${x.talkSeqs?.length ? `<button class="td-chip" data-td-jump="${x.talkSeqs.at(-1)}">${svg('chat')}和 Awen 聊过</button>` : ''}</div>` : ''}
      <div class="td-acts">${x.done ? '' : `<button class="td-b" data-td-talk="${e(x.id)}">${svg('chat')}和 Awen 聊这条</button>`}${x.taskId || converting(x) || x.done ? '' : `<button class="td-b ghost" data-td-convert="${e(x.id)}">${svg('rocket')}转成事项</button>`}<button class="td-b ghost" data-td-ck="${e(x.id)}">${x.done ? '改回没做' : '完成'}</button><span style="flex:1"></span><button class="td-b danger" data-td-del="${e(x.id)}">${svg('trash')}删除</button></div>
    </div>`;
  }
  function patch(id, p) {
    const x = byId(id);
    if (x) Object.assign(x, p); // 先改本地，界面马上跟上；服务器回来的整张表会再覆盖
    for (const [k, v] of Object.entries(p)) if (v == null && x) delete x[k];
    paint();
    return req({ op: 'update', id, patch: p }).catch(fail);
  }
  function setWhen(id, k) {
    if (k === 'none') return patch(id, { at: null, remind: false });
    const d = new Date();
    let hasTime = true;
    if (k === 'tonight') { if (d.getHours() >= 20) d.setDate(d.getDate() + 1); d.setHours(20, 0, 0, 0); }
    if (k === 'tom') { d.setDate(d.getDate() + 1); d.setHours(10, 0, 0, 0); }
    if (k === 'mon') { d.setDate(d.getDate() + ((8 - d.getDay()) % 7 || 7)); d.setHours(9, 0, 0, 0); hasTime = false; }
    return patch(id, { at: +d, hasTime, remind: hasTime });
  }
  function toggle(id) {
    const x = byId(id);
    if (!x) return;
    const done = !x.done;
    document.querySelectorAll(`[data-td-ck="${CSS.escape(id)}"]`).forEach((b) => b.classList.toggle('on', done));
    setTimeout(() => {
      x.done = done;
      if (done) x.doneAt = Date.now();
      paint();
    }, done ? 320 : 0);
    req({ op: 'done', id, done }).then(() => {
      if (done) say('完成了一条', '', { label: '撤销', fn: () => req({ op: 'done', id, done: false }).catch(fail) });
    }).catch(fail);
  }
  function del(id) {
    const x = byId(id);
    if (!x) return;
    if (sel === id) sel = null;
    closeSheet();
    S.todos = all().filter((y) => y !== x);
    paint();
    req({ op: 'delete', id }).then(() => say('删掉了', '', { label: '撤销', fn: () => req({ op: 'restore', item: x }).catch(fail) })).catch(fail);
  }

  // ---------- 转成事项 ----------
  function convert(id) {
    const x = byId(id);
    if (!x) return;
    closeSheet(true);
    const ps = projects();
    openLayer('td-cv', `<h3>${svg('rocket')}转成事项，交给 AI 去办<button class="td-x" data-td-close>取消</button></h3>
      <div class="td-hint" style="margin-bottom:6px">下面这段会作为你的话发给 Awen，她开事项去办；可以先改改再发。</div>
      <textarea class="td-say" id="td-say" maxlength="4000">${e([x.title, x.note].filter(Boolean).join('\n'))}</textarea>
      <div class="td-row2">项目 <select id="td-cvp"><option value="">Awen 判断</option>${ps.map((p) => `<option${x.project === p ? ' selected' : ''}>${e(p)}</option>`).join('')}</select></div>
      <div class="td-hint" style="margin-top:6px">开好事项会关联到这条；事项关了，这条自动勾掉。</div>
      <div class="td-foot"><button class="td-b ghost" data-td-close>取消</button><button class="td-b" data-td-convert-go="${e(id)}">开事项</button></div>`);
  }
  function convertGo(id) {
    const text = document.getElementById('td-say')?.value ?? '';
    const project = document.getElementById('td-cvp')?.value || undefined;
    closeLayer();
    const x = byId(id);
    if (x) { x.convertAt = Date.now(); if (project) x.project = project; }
    paint();
    req({ op: 'convert', id, text, ...(project ? { project } : {}) }).then(() => say('交给 Awen 了，她开好事项会关联到这条')).catch(fail);
  }

  // ---------- 弹层（手机底部抽屉 / 电脑居中） ----------
  function openLayer(kind, html) {
    let m = document.getElementById('td-mask');
    if (!m) {
      document.body.insertAdjacentHTML('beforeend', '<div id="td-mask" class="td-mask"></div><div id="td-layer" class="td-layer"></div>');
      m = document.getElementById('td-mask');
    }
    const l = document.getElementById('td-layer');
    l.className = `td-layer ${desk() ? 'center' : 'sheet'}`;
    l.dataset.kind = kind;
    l.innerHTML = (desk() ? '' : '<div class="td-grab"></div>') + html;
    requestAnimationFrame(() => { m.classList.add('on'); l.classList.add('on'); });
  }
  function closeLayer() {
    document.getElementById('td-mask')?.classList.remove('on');
    const l = document.getElementById('td-layer');
    if (l) { l.classList.remove('on'); delete l.dataset.kind; delete l.dataset.id; }
  }
  function openSheet(id) {
    const x = byId(id);
    if (!x) return;
    openLayer('ed', `<h3>待办 / 备忘录<button class="td-x" data-td-close>完成</button></h3><div class="td-scroll">${editorHtml(x)}</div>`);
    document.getElementById('td-layer').dataset.id = id;
  }
  function closeSheet(keepMask) {
    const l = document.getElementById('td-layer');
    if (l?.dataset.kind === 'ed') { if (keepMask) { l.classList.remove('on'); delete l.dataset.kind; } else closeLayer(); }
  }

  // ---------- 页面 ----------
  const onPage = () => typeof route === 'function' && route().name === 'todo';
  function render() {
    const root = document.getElementById('td-root');
    if (root && root.dataset.desk === String(desk())) return paint();
    const n = typeof needsCount === 'function' ? needsCount() : 0;
    const head = !desk() && window.AwenAskTab && typeof AwenDrawer !== 'undefined'
      ? `<header class="bar main-bar">${AwenDrawer.btn()}${typeof curMachineBar === 'function' ? curMachineBar() : ''}
        <button class="icon-btn" data-action="settings" aria-label="设置">${ic('settings')}</button>
        <button class="icon-btn" data-action="main-more" aria-label="更多：全部会话、设置">${ic('more')}</button></header>${AwenAskTab.seg('todo', n)}`
      : `<header class="bar">${desk() ? '' : `<button class="back" data-action="back" aria-label="返回">${ic('back')}</button>`}<div class="title">待办 / 备忘录<small id="td-sub"></small></div></header>`;
    view.innerHTML = `<div class="td-root${desk() ? ' desk' : ''}" id="td-root" data-desk="${desk()}">${head}
      <div class="td-body"><main class="page td-page" id="td-page">${desk() ? `<div class="td-top">${qaHtml('丢给 Awen 一句，她来排：周三前定发版范围 #项目')}${headBtns()}</div>` : headBtns()}<div id="td-banner"></div><div id="td-fl"></div><div id="td-lists"></div>${desk() ? '' : '<div class="td-tip muted small">右滑完成 · 左滑转事项 / 删除 · 点开改排在哪天</div>'}</main>
      ${desk() ? '<aside class="td-detail" id="td-detail"></aside>' : ''}</div>
      ${desk() ? '' : `<div class="td-fab">${qaHtml('丢给 Awen 一句：明晚8点 对接口 #项目')}</div>`}</div>`;
    view.__html = null;
    paint();
    qaPreview();
  }
  function paint() {
    if (!onPage() || !document.getElementById('td-root')) return paintLayer();
    const sub = document.getElementById('td-sub');
    if (sub) sub.textContent = `${open().length} 件没做${todayN() ? ` · 今天 ${todayN()} 件` : ''}`;
    const bn = document.getElementById('td-banner');
    if (bn) bn.innerHTML = bannerHtml();
    const fl = document.getElementById('td-fl');
    if (fl) fl.innerHTML = desk() ? '' : stripHtml();
    const ls = document.getElementById('td-lists');
    if (ls) ls.innerHTML = (desk() ? weekHtml() : dayListHtml()) + doneHtml();
    bindSwipe();
    if (flashId) { document.querySelector(`[data-td-row="${CSS.escape(flashId)}"]`)?.scrollIntoView({ block: 'nearest', behavior: 'smooth' }); flashId = null; }
    const dt = document.getElementById('td-detail');
    if (dt) {
      if (sel && !byId(sel)) sel = null;
      const typing = dt.contains(document.activeElement) && /TEXTAREA|INPUT/.test(document.activeElement.tagName);
      if (!typing) dt.innerHTML = sel ? `<div class="td-dtop">详情<button class="td-iconbtn" data-td-unsel title="关上">${svg('x')}</button></div>${editorHtml(byId(sel))}` : '';
      dt.classList.toggle('on', !!sel);
    }
    paintLayer();
    syncCounts();
  }
  // 手机编辑抽屉开着：跟着数据更新（正在打字时不动）
  function paintLayer() {
    const l = document.getElementById('td-layer');
    if (l?.dataset.kind !== 'ed') return;
    const x = byId(l.dataset.id);
    if (!x) return closeLayer();
    if (l.contains(document.activeElement) && /TEXTAREA|INPUT/.test(document.activeElement.tagName)) return;
    const sc = l.querySelector('.td-scroll');
    if (sc) sc.innerHTML = editorHtml(x);
  }
  /** 左栏和顶上标签的数字（不重画整页） */
  function syncCounts() {
    const n = todayN();
    for (const b of document.querySelectorAll('[data-td-count]')) { b.textContent = n; b.hidden = !n; }
  }
  function sideLink(active) {
    const n = todayN();
    return `<a class="side-link td-side${active ? ' active' : ''}" href="#/todo">${svg('todo')}<span>待办 / 备忘录</span><b class="side-count td-count" data-td-count${n ? '' : ' hidden'} title="今天要办 / 已过期">${n}</b></a>`;
  }
  // short：四段（加了收件箱）时只写“待办”、不带图标
  function segTab(active, short) {
    const n = todayN();
    return `<a href="#/todo" class="${active ? 'on' : ''}" data-asktab="todo"${active ? ' aria-current="page"' : ''}>${short ? '' : svg('todo')}<span>${short ? '待办' : '待办/备忘录'}</span><b class="ask-n td-n" data-td-count${n ? '' : ' hidden'}>${n}</b></a>`;
  }

  // ---------- 到点提醒（页面开着时） ----------
  function remindCard(ids) {
    const x = ids.map(byId).find((y) => y && !y.done);
    if (!x) return;
    let c = document.getElementById('td-notif');
    if (!c) { document.body.insertAdjacentHTML('beforeend', '<div id="td-notif" class="td-notif"></div>'); c = document.getElementById('td-notif'); }
    c.className = `td-notif ${desk() ? 'dk' : 'ph'}`;
    c.innerHTML = `<div class="td-nh">${svg('alarm')}待办 / 备忘录 · 到点提醒<button class="td-iconbtn" data-td-nclose aria-label="关上">${svg('x')}</button></div><div class="td-nt">${e(x.title)}</div>
      <div class="td-nb">${[dueText(x), x.project, x.note].filter(Boolean).map(e).join(' · ')}</div>
      <div class="td-na"><button class="td-b sm" data-td-nf="done" data-id="${e(x.id)}">${svg('check')}完成</button><button class="td-b sm ghost" data-td-nf="snooze" data-id="${e(x.id)}">推迟 1 小时</button><button class="td-b sm ghost" data-td-nf="open" data-id="${e(x.id)}">打开</button></div>`;
    requestAnimationFrame(() => c.classList.add('on'));
    clearTimeout(c._t);
    c._t = setTimeout(() => c.classList.remove('on'), 60_000);
  }

  // ---------- 手机：左右滑 ----------
  function bindSwipe() {
    if (desk()) return;
    for (const box of document.querySelectorAll('.td-sw')) {
      if (box._b) continue;
      box._b = true;
      const row = box.querySelector('.td-row');
      const id = box.dataset.tdSw;
      let sx = 0, sy = 0, dx = 0, on = false, lock = null;
      row.addEventListener('touchstart', (ev) => {
        if (ev.target.closest('[data-td-ck],a')) return;
        sx = ev.touches[0].clientX; sy = ev.touches[0].clientY; dx = 0; on = true; lock = null;
        row.classList.add('drag');
      }, { passive: true });
      row.addEventListener('touchmove', (ev) => {
        if (!on) return;
        const mx = ev.touches[0].clientX - sx, my = ev.touches[0].clientY - sy;
        if (lock == null && (Math.abs(mx) > 8 || Math.abs(my) > 8)) lock = Math.abs(mx) > Math.abs(my) ? 'x' : 'y';
        if (lock !== 'x') return;
        dx = Math.max(-170, Math.min(150, mx + (row._open || 0)));
        row.style.transform = `translateX(${dx}px)`;
      }, { passive: true });
      const end = () => {
        if (!on) return;
        on = false;
        row.classList.remove('drag');
        if (lock !== 'x') return;
        row._swiped = Date.now();
        if (dx > 90) { row.style.transform = 'translateX(100%)'; setTimeout(() => toggle(id), 160); }
        else if (dx < -60) { const w = box.querySelector('.td-under-r').offsetWidth; row.style.transform = `translateX(${-w}px)`; row._open = -w; }
        else { row.style.transform = ''; row._open = 0; }
      };
      row.addEventListener('touchend', end);
      row.addEventListener('touchcancel', end);
    }
  }
  // 待你处理往左滑到待办（和聊天往左滑到待你处理一样；往右滑是侧边栏的手势，不抢）
  let px = 0, py = 0, pt = 0, pon = false;
  document.addEventListener('touchstart', (ev) => {
    const tab = document.querySelector('.ask-seg [data-asktab="needs"].on');
    pon = !!tab && tab.offsetParent !== null && ev.touches.length === 1 && !document.body.classList.contains('drawer-open') && !ev.target.closest('#side, textarea, input, pre, code');
    if (!pon) return;
    px = ev.touches[0].clientX; py = ev.touches[0].clientY; pt = Date.now();
  }, { passive: true });
  document.addEventListener('touchend', (ev) => {
    if (!pon) return;
    pon = false;
    const t = ev.changedTouches[0];
    const dx = t.clientX - px, dy = t.clientY - py;
    if (Date.now() - pt > 600 || dx > -70 || Math.abs(dy) > Math.abs(dx) * 0.6) return;
    if (location.hash !== '#/todo') location.replace('#/todo');
  }, { passive: true });

  // ---------- 事件 ----------
  document.addEventListener('click', (ev) => {
    const t = ev.target.closest?.('[data-td-ck],[data-td-del],[data-td-convert],[data-td-convert-go],[data-td-close],[data-td-open],[data-td-filter],[data-td-done-toggle],[data-td-qa],[data-td-unsel],[data-td-proj],[data-td-when],[data-td-remind],[data-td-me],[data-td-nf],[data-td-nclose],[data-td-stop],[data-td-talk],[data-td-untalk],[data-td-jump],[data-td-copy],[data-td-day],[data-td-replan],[data-td-wakes],[data-td-undoplan],[data-td-seen],[data-td-lane],[data-td-pin],[data-td-wake],#td-mask');
    if (!t) return;
    const d = t.dataset;
    if ('tdStop' in d) { closeLayer(); return; } // 事项号链接：照常跳转
    const sw = t.closest('.td-row');
    if (sw?._swiped && Date.now() - sw._swiped < 400) return;
    ev.preventDefault();
    if (t.id === 'td-mask' || 'tdClose' in d) return closeLayer();
    if ('tdNclose' in d) return document.getElementById('td-notif')?.classList.remove('on');
    if (d.tdNf) {
      document.getElementById('td-notif')?.classList.remove('on');
      const id = d.id;
      if (d.tdNf === 'done') return toggle(id);
      if (d.tdNf === 'snooze') return req({ op: 'snooze', id, minutes: 60 }).then((x) => say('推迟到 ' + dueText(x))).catch(fail);
      sel = id;
      if (!onPage()) go('#/todo'); else paint();
      if (!desk()) setTimeout(() => openSheet(id), 350);
      return;
    }
    if (d.tdTalk) return talkStart(d.tdTalk);
    if ('tdUntalk' in d) { talk = null; return paintTalk(); }
    if (d.tdJump) return jumpChat(d.tdJump);
    if (d.tdCopy) return copyChase(d.tdCopy);
    if (d.tdDay != null) { pday = d.tdDay === 'later' ? 'later' : +d.tdDay; return paint(); }
    if ('tdReplan' in d) { planBusy = Date.now(); paint(); return req({ op: 'replan' }).then(() => say('交给 Awen 了，她排好会在这里告诉你调了什么')).catch((err) => { planBusy = 0; paint(); fail(err); }); }
    if ('tdWakes' in d) return wakesLayer();
    if ('tdUndoplan' in d) return req({ op: 'undo_plan' }).then(() => say('撤销了这次排期')).catch(fail);
    if (d.tdSeen) { try { localStorage.setItem('td-plan-seen', d.tdSeen); } catch {} return paint(); }
    if (d.tdCk) { const inSheet = t.closest('.td-layer'); toggle(d.tdCk); if (inSheet) closeLayer(); return; }
    if (d.tdDel) return del(d.tdDel);
    if (d.tdConvert) return convert(d.tdConvert);
    if (d.tdConvertGo) return convertGo(d.tdConvertGo);
    if (d.tdFilter) { filter = d.tdFilter; return paint(); }
    if ('tdDoneToggle' in d) { showDone = !showDone; return paint(); }
    if ('tdQa' in d) return addQuick();
    if ('tdUnsel' in d) { sel = null; return paint(); }
    if (d.tdOpen) {
      if (!byId(d.tdOpen)) return say('这条待办已经删了');
      if (desk() && onPage()) { sel = sel === d.tdOpen ? null : d.tdOpen; return paint(); }
      if (desk()) return openSheet(d.tdOpen);
      const row = t.closest('.td-row');
      if (row?._open) { row.style.transform = ''; row._open = 0; return; }
      return openSheet(d.tdOpen);
    }
    const ed = t.closest('[data-td-ed]');
    if (!ed) return;
    const id = ed.dataset.tdEd, x = byId(id);
    if (!x) return;
    if (d.tdProj != null) return patch(id, { project: d.tdProj || null });
    if (d.tdWhen) return setWhen(id, d.tdWhen);
    if ('tdMe' in d) { ed.querySelector('[data-f="who"]').value = ''; return patch(id, { who: null }); }
    if ('tdRemind' in d) return x.at == null ? setWhen(id, 'tonight') : patch(id, { remind: !x.remind });
    if (d.tdLane) return patch(id, { lane: x.lane === d.tdLane ? null : d.tdLane });
    if (d.tdPin != null) return pin(id, d.tdPin || null);
    if (d.tdWake) { const at = d.tdWake === 'off' ? null : wakeAt(x, d.tdWake); return patch(id, { wake: at ? { at, note: '' } : null }); }
  });
  // 文字字段：停手 600ms 或离开输入框就存
  const timers = new Map();
  function saveField(el) {
    const ed = el.closest('[data-td-ed]');
    const f = el.dataset.f;
    if (!ed || !f || f === 'at') return;
    const id = ed.dataset.tdEd, x = byId(id);
    const v = el.value.trim();
    if (!x || (x[f] || '') === v) return;
    if (f === 'title' && !v) return;
    x[f] = v || undefined;
    if (f === 'title') document.querySelectorAll(`[data-td-row="${CSS.escape(id)}"] .td-tt`).forEach((n) => (n.textContent = v));
    req({ op: 'update', id, patch: { [f]: v || null } }).catch(fail);
  }
  document.addEventListener('input', (ev) => {
    if (ev.target.id === 'td-qa') return qaPreview();
    const el = ev.target;
    if (!el.closest?.('[data-td-ed]') || !el.dataset.f) return;
    if (el.classList.contains('td-ti')) { el.style.height = 'auto'; el.style.height = el.scrollHeight + 'px'; }
    clearTimeout(timers.get(el));
    timers.set(el, setTimeout(() => saveField(el), 600));
  });
  document.addEventListener('focusout', (ev) => {
    const el = ev.target;
    if (el.closest?.('[data-td-ed]') && el.dataset.f && el.dataset.f !== 'at') { clearTimeout(timers.get(el)); saveField(el); }
  });
  document.addEventListener('change', (ev) => {
    const el = ev.target;
    if (el.dataset?.f !== 'at') return;
    const id = el.closest('[data-td-ed]')?.dataset.tdEd;
    if (!id) return;
    const v = el.value ? +new Date(el.value) : null;
    const x = byId(id);
    // 原来没定时间：定了时间默认提醒；原来就有时间：保留你的提醒开关
    patch(id, v ? { at: v, hasTime: true, remind: x?.at == null ? true : !!x.remind } : { at: null, remind: false });
  });
  document.addEventListener('keydown', (ev) => {
    if (ev.target.id === 'td-qa' && ev.key === 'Enter' && !ev.isComposing) { ev.preventDefault(); addQuick(); }
    if (ev.key === 'Escape' && document.getElementById('td-layer')?.classList.contains('on')) closeLayer();
  });
  // 离开待办页：收起弹层
  window.addEventListener('hashchange', () => { if (!onPage()) { const l = document.getElementById('td-layer'); if (l?.dataset.kind === 'ed') closeLayer(); } });
  // 跨过零点、到点：分组和“过期”跟着变
  setInterval(() => { if (onPage() && !document.querySelector('.td-row.drag')) paint(); else syncCounts(); }, 60_000);

  /** ws 的 todos 消息 */
  function onList(m) {
    S.todos = m.todos ?? [];
    if (m.meta) {
      S.todoMeta = m.meta;
      paintWatches();
      window.AwenQuiet?.sync();
      if (window.WK) WK.at = 0;
      if (location.hash.startsWith('#/settings/wakes')) window.wkLoad?.(true);
    }
    paintCards();
    if (onPage()) paint();
    else { syncCounts(); paintLayer(); }
    if (m.remind?.length) remindCard(m.remind);
  }

  window.AwenTodo = { jumpChat, render, onList, sideLink, segTab, todayN, parseQuick, cardsHtml, refHtml, talkPeek: () => talk?.id, talkTake: () => { talk = null; paintTalk(); } };
})();
