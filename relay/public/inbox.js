'use strict';
// 收件箱（12-21 用户选手机 A + 电脑 A，稿子和方案见 docs/proposals/inbox/；存储、攒批在 relay/src/inbox.ts）：
// - 手机：Awen 页顶上“聊天｜待你处理｜待办｜收件箱”四段（asktab.js 的 seg），收件箱一整页；点一条进详情（#/inbox/<id>，上下级）；
// - 电脑：左栏“待办 / 备忘录”下面加“收件箱”（数字 = 没处理完的），整页清单 + 右侧详情栏；
// - 每条：原文 / 截图 / 文件、来源、时间、你本人还是外部，Awen 的处理去向（待办、事项、待你处理、归档），能点过去；
// - 攒着的那一条：倒计时 + “立即处理”；单条能归档、让 Awen 重看、撤回、和 Awen 聊这条；
// - 设置 › 外部接入（#/settings/hooks）：接入令牌的新建、查看、吊销；
// - AwenInbox.drop：手机分享（native.js）、电脑快捷收集（desktop-app/src/capture.js）调它投进来。
// app.js 只留接线：路由 #/inbox、S.inbox、ws 的 inbox 消息、左栏入口。
(function () {
  const e = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
  const I = {
    inbox: '<path d="M3 13l3-8h12l3 8v6H3z"/><path d="M3 13h5l1 3h6l1-3h5"/>',
    share: '<path d="M12 3v12M7 8l5-5 5 5M5 14v6h14v-6"/>',
    keyb: '<rect x="2" y="6" width="20" height="12" rx="2"/><path d="M6 10h.01M10 10h.01M14 10h.01M18 10h.01M7 14h10"/>',
    robot: '<rect x="5" y="8" width="14" height="11" rx="3"/><path d="M12 4v4M9 13h.01M15 13h.01"/>',
    edit: '<path d="M4 20h4L19 9l-4-4L4 16z"/>',
    clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
    bolt: '<path d="M13 2 4 14h7l-1 8 9-12h-7z"/>',
    todo: '<rect x="4" y="4" width="16" height="16" rx="3"/><path d="M8 12l3 3 5-6"/>',
    task: '<path d="M5 4h14v16H5z"/><path d="M9 9h6M9 13h6M9 17h3"/>',
    hand: '<path d="M8 13V5a1.5 1.5 0 0 1 3 0v6M11 11V3.5a1.5 1.5 0 0 1 3 0V11M14 11V5a1.5 1.5 0 0 1 3 0v8a7 7 0 0 1-7 7h-.5A6.5 6.5 0 0 1 4 15.5V12a1.5 1.5 0 0 1 3 0v2"/>',
    arch: '<rect x="3" y="4" width="18" height="5" rx="1"/><path d="M5 9v10h14V9M10 13h4"/>',
    note: '<path d="M4 5h16v11H9l-5 4z"/>',
    shield: '<path d="M12 3l8 3v6c0 5-3.5 8-8 9-4.5-1-8-4-8-9V6z"/>',
    key: '<circle cx="8" cy="15" r="4"/><path d="M11 12l9-9M17 6l3 3"/>',
    x: '<path d="M18 6 6 18M6 6l12 12"/>',
    file: '<path d="M6 3h8l4 4v14H6z"/><path d="M14 3v4h4"/>',
    copy: '<rect x="9" y="9" width="12" height="12" rx="2"/><path d="M5 15V5a2 2 0 0 1 2-2h10"/>',
    back: '<path d="M15 18l-6-6 6-6"/>',
    redo: '<path d="M21 12a9 9 0 1 1-3-6.7L21 8"/><path d="M21 3v5h-5"/>',
    play: '<path d="M7 5v14l11-7z"/>',
  };
  const svg = (n, c = '') => `<svg class="ic ib-ic ${c}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">${I[n] || ''}</svg>`;
  const desk = () => typeof isDesk === 'function' && isDesk();
  const all = () => (typeof S !== 'undefined' && S.inbox) || [];
  const byId = (id) => all().find((x) => x.id === id);
  const req = (m) => request({ t: 'inbox', ...m }, 15000);
  const say = (t, type, act) => typeof toast === 'function' && toast(t, type, act);
  const fail = (err) => say(err?.message || '没成功，再试一次', 'err');
  const token = () => (typeof S !== 'undefined' && S.token) || '';
  const OPEN = ['wait', 'run', 'ask', 'seen'];
  const ST = { wait: ['wait', '攒着'], run: ['run', 'Awen 在看'], ask: ['ask', '等你点'], done: ['done', '已处理'], seen: ['seen', '看过·没写去向'], arch: ['arch', '已归档'] };
  const VIA = { share: ['share', '手机分享'], hotkey: ['keyb', '电脑快捷收集'], manual: ['edit', '手动投的'], hook: ['robot', '外部接入'] };
  const GO = { todo: 'todo', task: 'task', ask: 'hand', archive: 'arch', note: 'note' };
  let filter = 'all';
  let lastDetail = { id: '', key: '' };

  const count = () => all().filter((x) => OPEN.includes(x.status)).length;
  const fileUrl = (x, n, dl) => `/api/inbox/file?id=${encodeURIComponent(x.id)}&n=${n}&token=${encodeURIComponent(token())}${dl ? '&dl=1' : ''}`;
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
  const srcText = (x) => `${x.from ? x.from + ' · ' : ''}${x.trust === 'external' ? x.source : x.source || VIA[x.via][1]}`;
  const tag = (x) => `<span class="ib-tag ${ST[x.status][0]}">${ST[x.status][1]}</span>`;

  // ---------- 一条 ----------
  function thumbs(x) {
    if (!x.files?.length) return '';
    return `<div class="ib-th">${x.files.slice(0, 6).map((f, n) => f.kind === 'image'
      ? `<img class="ib-thumb" src="${e(fileUrl(x, n))}" loading="lazy" alt="">`
      : `<span class="ib-thumb file">${f.kind === 'video' ? svg('play') : `<b>${e((f.name.split('.').pop() || '文件').slice(0, 4).toUpperCase())}</b>`}<small>${e(size(f.size))}</small></span>`).join('')}${x.files.length > 6 ? `<span class="ib-thumb file"><b>+${x.files.length - 6}</b></span>` : ''}</div>`;
  }
  function goLine(x) {
    if (x.status === 'wait') return '';
    if (x.status === 'run') return '<div class="ib-go"><span class="ib-spin"></span>Awen 正在看…</div>';
    const os = x.outcomes.filter((o) => o.by !== 'system' || x.status === 'seen');
    return os.length ? `<div class="ib-go">${os.slice(-3).map((o) => `<span class="ib-goi">${svg(GO[o.kind])}${e(o.text)}</span>`).join('')}</div>` : '';
  }
  function cardHtml(x, sel) {
    const title = x.title || x.text || (x.files.length ? `${x.files.length} 个${x.files.every((f) => f.kind === 'image') ? '图片' : '文件'}` : x.url || '');
    return `<a class="ib-card${sel ? ' sel' : ''}" href="#/inbox/${e(x.id)}" data-ib-open="${e(x.id)}">
      <span class="ib-av ${x.trust === 'self' ? 'self' : 'ext'}">${svg(VIA[x.via][0])}</span>
      <div class="ib-bd"><div class="ib-hd"><span class="ib-src">${e(srcText(x))}</span>${tag(x)}<span class="ib-tm">${e(when(x.at))}</span></div>
        ${title ? `<div class="ib-tx">${e(title)}</div>` : ''}${thumbs(x)}${goLine(x)}</div></a>`;
  }
  function batchHtml() {
    const run = all().filter((x) => x.status === 'run');
    if (run.length) return `<div class="ib-batch run"><span class="ib-spin"></span><div class="ib-pr"><b>Awen 正在看 ${run.length} 条</b><div class="ib-mu">一起看，连发的几张图不拆开</div></div></div>`;
    const w = all().filter((x) => x.status === 'wait');
    if (!w.length) return '';
    const due = Math.min(...w.map((x) => x.dueAt || Date.now()));
    const ext = w.every((x) => x.trust === 'external');
    return `<div class="ib-batch">${svg('clock')}<div class="ib-pr"><b>${w.length} 条攒着</b> · <span data-ib-due="${due}">${left(due)}</span>
      <div class="ib-mu">${ext ? '外部推来的攒 4 分钟再看，防刷屏' : '你停手 45 秒没再投，就一起看'}</div></div>
      <button class="ib-b sm" data-ib-now>${svg('bolt')}立即处理</button></div>`;
  }
  function left(due) {
    const s = Math.round((due - Date.now()) / 1000);
    if (s <= 0) return 'Awen 马上来看';
    return s >= 60 ? `${Math.floor(s / 60)} 分 ${s % 60} 秒后 Awen 一起看` : `${s} 秒后 Awen 一起看`;
  }
  const FILTERS = [['all', '全部', () => true], ['open', '没处理完', (x) => OPEN.includes(x.status)], ['self', '我投的', (x) => x.trust === 'self'], ['ext', '外部推来的', (x) => x.trust === 'external'], ['arch', '已归档', (x) => x.status === 'arch']];
  const filtersHtml = () => `<div class="ib-chips">${FILTERS.map(([k, l, f]) => `<button class="ib-chip${filter === k ? ' on' : ''}" data-ib-filter="${k}">${l}<span>${all().filter(f).length}</span></button>`).join('')}</div>`;
  function listHtml(selId) {
    const f = FILTERS.find(([k]) => k === filter)[2];
    const v = all().filter((x) => (filter === 'all' ? x.status !== 'arch' : f(x)));
    if (!all().length) return `<div class="ib-empty">${svg('inbox', 'big')}<div>收件箱是空的</div><div class="ib-mu">在别的 App 里点分享 → Awen，电脑上按 ${e(hotkeyText())}，或者在设置 › 外部接入里给飞书机器人、小脚本一个地址，东西就会落在这。Awen 攒一会儿一起看，处理完每条写清去向。</div></div>`;
    if (!v.length) return '<div class="ib-empty small">这一类现在没有</div>';
    const out = [];
    let last = '';
    for (const x of v) {
      const k = dayKey(x.at);
      if (k !== last) {
        last = k;
        const n = v.filter((y) => dayKey(y.at) === k).length;
        const today = k === dayKey(Date.now());
        out.push(`<h3 class="ib-gh">${today ? '今天' : k === dayKey(Date.now() - 864e5) ? '昨天' : `${new Date(x.at).getMonth() + 1} 月 ${new Date(x.at).getDate()} 日`}<small>${n} 条</small></h3>`);
      }
      out.push(cardHtml(x, x.id === selId));
    }
    return out.join('');
  }
  const hotkeyText = () => (/Mac/i.test(navigator.platform) ? '⌥⌘J' : 'Ctrl+Alt+J');

  // ---------- 详情 ----------
  function refLink(o) {
    if (o.kind === 'todo') return '<a href="#/todo">打开待办 ›</a>';
    if (o.kind === 'task' && o.ref) return `<a href="#/t/${encodeURIComponent(o.ref)}">打开事项${o.refNo ? ' #' + o.refNo : ''} ›</a>`;
    if (o.kind === 'ask') return o.open ? '<a href="#/needs">去「待你处理」看 ›</a>' : '<span>你已经处理了</span>';
    return '';
  }
  function detailHtml(x) {
    const guard = x.trust === 'external' ? `<div class="ib-guard">${svg('shield')}<div>外部来的话不算你的指令：Awen 先查、先起草，回复别人、给权限、改线上、花钱这类收不回来的事，都放进「待你处理」等你点。</div></div>` : '';
    const imgs = x.files.map((f, n) => ({ f, n })).filter(({ f }) => f.kind === 'image');
    const vids = x.files.map((f, n) => ({ f, n })).filter(({ f }) => f.kind === 'video');
    const others = x.files.map((f, n) => ({ f, n })).filter(({ f }) => f.kind === 'file');
    const orig = [
      x.title ? `<div class="ib-otitle">${e(x.title)}</div>` : '',
      x.text ? `<div class="ib-orig">${e(x.text)}</div>` : '',
      x.url ? `<a class="ib-url" href="${e(x.url)}" target="_blank" rel="noopener noreferrer">${e(x.url)}</a>` : '',
      imgs.length ? `<div class="ib-imgs">${imgs.map(({ n }) => `<a href="${e(fileUrl(x, n))}" target="_blank" rel="noopener" class="media"><img src="${e(fileUrl(x, n))}" loading="lazy" alt=""></a>`).join('')}</div>` : '',
      ...vids.map(({ f, n }) => `<video class="ib-video" controls preload="none" src="${e(fileUrl(x, n))}"></video><div class="ib-mu">${e(f.name)} · ${e(size(f.size))}</div>`),
      ...others.map(({ f, n }) => `<a class="ib-frow" href="${e(fileUrl(x, n, f.mime !== 'application/pdf'))}" target="_blank" rel="noopener">${svg('file')}<div><div>${e(f.name)}</div><div class="ib-mu">${e(size(f.size))} · ${f.mime === 'application/pdf' ? '点开预览' : '点开下载'}</div></div></a>`),
    ].join('') || '<div class="ib-mu">（没有文字）</div>';
    const meta = `<dl class="ib-meta"><dt>来源</dt><dd>${e(VIA[x.via][1])}${x.source && x.source !== VIA[x.via][1] ? ' · ' + e(x.source) : ''}${x.from ? ` · ${e(x.from)} 说的` : ''}</dd>
      <dt>可信度</dt><dd>${x.trust === 'self' ? '你本人投的，按你的话办' : `外部推来的（接入「${e(x.source)}」）：是别人说的话，Awen 只先查、先起草，收不回来的事等你点`}</dd>
      <dt>时间</dt><dd>${e(new Date(x.at).toLocaleString('zh-CN', { hour12: false }))}</dd><dt>状态</dt><dd>${tag(x)}</dd></dl>`;
    let go;
    if (x.status === 'wait') go = `<div class="ib-mu">还没看。<span data-ib-due="${x.dueAt || Date.now()}">${left(x.dueAt || Date.now())}</span>，等不及点「立即处理」。</div>`;
    else if (x.status === 'run') go = '<div class="ib-go"><span class="ib-spin"></span>Awen 正在看…</div>';
    else go = x.outcomes.length ? `<div class="ib-tl">${x.outcomes.map((o) => `<div class="ib-st ${o.kind}${o.by === 'system' ? ' sys' : ''}"><div>${o.by === 'user' ? '你：' : ''}${e(o.text)}</div><small>${[refLink(o), o.refTitle ? `「${e(o.refTitle)}」` : '', e(when(o.at))].filter(Boolean).join(' · ')}</small></div>`).join('')}</div>` : '<div class="ib-mu">没有去向</div>';
    const acts = [
      x.status === 'wait' ? `<button class="ib-b" data-ib-now="${e(x.id)}">${svg('bolt')}立即处理</button><button class="ib-b ghost" data-ib-withdraw="${e(x.id)}">撤回</button>` : '',
      x.status === 'ask' ? '<a class="ib-b" href="#/needs">去确认</a>' : '',
      x.status !== 'wait' && x.status !== 'run' ? `<button class="ib-b ghost" data-ib-redo="${e(x.id)}">${svg('redo')}让 Awen 重看</button>` : '',
      x.status !== 'arch' && x.status !== 'run' ? `<button class="ib-b ghost" data-ib-arch="${e(x.id)}">${svg('arch')}归档</button>` : '',
      `<button class="ib-b line" data-ib-talk="${e(x.id)}">和 Awen 聊这条</button>`,
    ].join('');
    return `${guard}<section class="ib-sec"><h4>原文</h4>${orig}</section><section class="ib-sec"><h4>来源与时间</h4>${meta}</section>
      <section class="ib-sec"><h4>Awen 的处理去向</h4>${go}</section><div class="ib-acts">${acts}</div>`;
  }

  // ---------- 页面 ----------
  const onPage = () => typeof route === 'function' && ['inbox', 'ibx'].includes(route().name);
  const selId = () => (typeof route === 'function' && route().name === 'ibx' ? route().id : null);
  function render() {
    const id = selId();
    if (!desk() && id) return renderPhoneDetail(id);
    const root = document.getElementById('ib-root');
    if (root && root.dataset.desk === String(desk())) return paint();
    const head = !desk() && window.AwenAskTab && typeof AwenDrawer !== 'undefined'
      ? `<header class="bar main-bar">${AwenDrawer.btn()}${typeof curMachineBar === 'function' ? curMachineBar() : ''}
        <button class="icon-btn" data-action="settings" aria-label="设置">${ic('settings')}</button>
        <button class="icon-btn" data-action="main-more" aria-label="更多：全部会话、设置">${ic('more')}</button></header>${AwenAskTab.seg('inbox', typeof needsCount === 'function' ? needsCount() : 0)}`
      : `<header class="bar">${desk() ? '' : `<button class="back" data-action="back" aria-label="返回">${ic('back')}</button>`}<div class="title">收件箱<small id="ib-sub"></small></div>
        <a class="ib-b ghost sm" href="#/settings/hooks">${svg('key')}外部接入</a></header>`;
    view.innerHTML = `<div class="ib-root${desk() ? ' desk' : ''}" id="ib-root" data-desk="${desk()}">${head}
      <div class="ib-body"><main class="page ib-page" id="ib-page"><div class="ib-inner"><div id="ib-batch"></div><div id="ib-fl"></div><div id="ib-list"></div>
      ${desk() ? '' : '<a class="ib-foot" href="#/settings/hooks">' + svg('key') + '外部接入：给飞书机器人、小脚本一个地址往这推 ›</a>'}</div></main>
      ${desk() ? '<aside class="ib-detail" id="ib-detail"></aside>' : ''}</div></div>`;
    view.__html = null;
    paint();
  }
  function paint() {
    if (!onPage()) return syncCounts();
    if (!desk() && selId()) return renderPhoneDetail(selId());
    if (!document.getElementById('ib-root')) return render();
    const id = selId();
    const sub = document.getElementById('ib-sub');
    if (sub) sub.textContent = `${count()} 条没处理完 · 今天进来 ${all().filter((x) => dayKey(x.at) === dayKey(Date.now())).length} 条`;
    document.getElementById('ib-batch').innerHTML = batchHtml();
    document.getElementById('ib-fl').innerHTML = all().length ? filtersHtml() : '';
    document.getElementById('ib-list').innerHTML = listHtml(id);
    const dt = document.getElementById('ib-detail');
    if (dt) {
      const x = id && byId(id);
      dt.innerHTML = x ? `<div class="ib-dtop"><div><small>详情</small><b>${x.trust === 'self' ? '你投的' : '外部推来的'} · ${e(x.source)}</b></div><a class="ib-x" href="#/inbox" aria-label="关上">${svg('x')}</a></div>${detailHtml(x)}` : '';
      dt.classList.toggle('on', !!x);
    }
    syncCounts();
  }
  function renderPhoneDetail(id) {
    const x = byId(id);
    // 数据没变就不重画（视频播着、图片看着不被打断）
    const key = JSON.stringify(x ?? null);
    const root = document.getElementById('ib-root');
    if (root?.dataset.desk === 'detail' && lastDetail.id === id && lastDetail.key === key) return syncCounts();
    lastDetail = { id, key };
    view.innerHTML = `<div class="ib-root" id="ib-root" data-desk="detail"><header class="bar"><button class="back" data-action="back" aria-label="返回">${ic('back')}</button>
      <div class="title">${x ? (x.trust === 'self' ? '你投的' : '外部推来的') : '收件箱'}<small>${x ? e(srcText(x)) + ' · ' + e(when(x.at)) : ''}</small></div></header>
      <main class="page ib-page ib-dpage"><div class="ib-inner">${x ? detailHtml(x) : '<div class="ib-empty small">这一条已经没了</div>'}</div></main></div>`;
    view.__html = null;
    syncCounts();
  }
  function onList(m) {
    S.inbox = m.items ?? [];
    if (onPage()) paint();
    else syncCounts();
  }
  /** 左栏、顶上标签的数字 */
  function syncCounts() {
    const n = count();
    const warn = all().some((x) => x.status === 'ask');
    for (const b of document.querySelectorAll('[data-ib-count]')) { b.textContent = n; b.hidden = !n; b.classList.toggle('warn', warn); }
  }
  function sideLink(active) {
    const n = count();
    return `<a class="side-link ib-side${active ? ' active' : ''}" href="#/inbox">${svg('inbox')}<span>收件箱</span><b class="side-count ib-count" data-ib-count${n ? '' : ' hidden'} title="没处理完的">${n}</b></a>`;
  }
  function segTab(active) {
    const n = count();
    return `<a href="#/inbox" class="${active ? 'on' : ''}" data-asktab="inbox"${active ? ' aria-current="page"' : ''}><span>收件箱</span><b class="ask-n ib-n" data-ib-count${n ? '' : ' hidden'}>${n}</b></a>`;
  }

  // ---------- 操作 ----------
  document.addEventListener('click', (ev) => {
    const t = ev.target.closest?.('[data-ib-filter],[data-ib-now],[data-ib-arch],[data-ib-redo],[data-ib-withdraw],[data-ib-talk]');
    if (!t) return;
    ev.preventDefault();
    const d = t.dataset;
    if (d.ibFilter) { filter = d.ibFilter; return paint(); }
    if (d.ibNow != null) return void req({ op: 'now', ...(d.ibNow ? { id: d.ibNow } : {}) }).then(() => say('好，Awen 马上来看')).catch(fail);
    if (d.ibArch) return void req({ op: 'archive', id: d.ibArch }).then(() => say('归档了')).catch(fail);
    if (d.ibRedo) return void req({ op: 'redo', id: d.ibRedo }).then(() => say('好，让 Awen 再看一遍')).catch(fail);
    if (d.ibWithdraw) return void withdraw(d.ibWithdraw).then(() => { say('撤回了'); if (selId()) location.hash = '#/inbox'; }).catch(fail);
    if (d.ibTalk) {
      const x = byId(d.ibTalk);
      if (!x) return;
      const gist = (x.title || x.text || x.files.map((f) => f.name).join('、') || '').replace(/\s+/g, ' ').slice(0, 60);
      go('#/');
      setTimeout(() => {
        const ta = document.getElementById('msg');
        if (!ta) return;
        ta.value = `关于收件箱里这条（${srcText(x)} ${when(x.at)}：${gist}）：`;
        ta.dispatchEvent(new Event('input', { bubbles: true }));
        ta.focus();
      }, 300);
    }
  });
  const withdraw = (id) => req({ op: 'withdraw', id });
  // 倒计时：只改文字
  setInterval(() => { for (const el of document.querySelectorAll('[data-ib-due]')) el.textContent = left(Number(el.dataset.ibDue)); }, 1000);

  // ---------- 投进来（手机分享、电脑快捷收集） ----------
  async function blob(file) {
    const r = await fetch(`/api/inbox/blob?name=${encodeURIComponent(file.name || 'file')}`, { method: 'POST', headers: { authorization: `Bearer ${token()}`, 'content-type': file.type || 'application/octet-stream' }, body: file });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(j.error || `上传失败（${r.status}）`);
    return j.blob;
  }
  /**
   * 投一条：{ text?, via: 'share' | 'hotkey' | 'manual', source?, files?: File[], images?: [{ name, mime, data(base64) }] }，返回 id。
   * 文件一个个先传（大文件边收边存），再收成一条。
   */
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
  const hookUrl = (t) => `${location.origin}/api/inbox/hook/${t}`;
  function hkBody() {
    if (HK.err) return `<p class="err-text small">${e(HK.err)}</p>`;
    if (!HK.tokens) return '<p class="muted small">加载中…</p>';
    const live = HK.tokens.filter((t) => !t.revokedAt), dead = HK.tokens.filter((t) => t.revokedAt);
    const fresh = HK.fresh ? `<div class="hk-new"><b>「${e(HK.fresh.name)}」建好了</b>，下面这个地址只显示这一次，先复制好：
      <code class="hk-code" id="hk-url">${e(hookUrl(HK.fresh.token))}</code>
      <div class="ib-mu">往这个地址 POST 文字或文件就行，比如：</div>
      <code class="hk-code">curl -X POST "${e(hookUrl(HK.fresh.token))}" -H "Content-Type: application/json" -d '{"text":"夜间构建失败","from":"CI"}'</code>
      <div class="ib-acts"><button class="ib-b sm" data-hk-copy>${svg('copy')}复制地址</button><button class="ib-b sm ghost" data-hk-ok>好了</button></div></div>` : '';
    const row = (t) => `<div class="hk-row${t.revokedAt ? ' dead' : ''}"><span class="ib-av ext">${svg('key')}</span><div class="hk-mn"><div class="hk-t">${e(t.name)}</div>
      <div class="ib-mu">${t.revokedAt ? '已吊销，推不进来了' : `${when(t.createdAt)} 建的 · ${t.lastAt ? `上次 ${when(t.lastAt)}` : '还没用过'} · 共 ${t.count} 条`}</div></div>
      ${t.revokedAt ? '' : `<button class="ib-b sm danger" data-hk-revoke="${e(t.id)}" data-name="${e(t.name)}">吊销</button>`}</div>`;
    return `<p class="muted small">每个来源一个令牌（飞书机器人、自己的小脚本……），能单独吊销，不影响你登录。推进来的都算“外部”：Awen 先查、先起草，收不回来的事放进「待你处理」等你点。</p>
      ${fresh}
      <h3 class="ib-gh">在用的<small>${live.length} 个</small></h3><div class="hk-list">${live.length ? live.map(row).join('') : '<div class="ib-empty small">还没有</div>'}</div>
      <h3 class="ib-gh">新建一个</h3><form class="hk-form" data-hk-form><input id="hk-name" maxlength="40" placeholder="给这个来源起个名，比如：飞书产品群" autocomplete="off"><button class="ib-b sm" type="submit">生成</button></form>
      <p class="muted small">限流：每个令牌每分钟 30 条、每天 500 条；单个文件最大 50MB。也能用请求头 Authorization: Bearer &lt;令牌&gt; 推到 ${e(location.origin)}/api/inbox/hook。飞书事件订阅直接填这个地址就行（会自动回 challenge）。</p>
      ${desk() ? `<h3 class="ib-gh">电脑快捷收集</h3><p class="muted small">在桌面 App 里，任何地方按 <kbd>${e(hotkeyText())}</kbd>：剪贴板里的文字 / 图片带上，补一句回车就投进收件箱。</p>` : ''}
      ${dead.length ? `<h3 class="ib-gh">吊销了的<small>${dead.length} 个</small></h3><div class="hk-list">${dead.map(row).join('')}</div>` : ''}`;
  }
  window.ibSettingsPage = function () {
    if (!HK.tokens && !HK.err) setTimeout(hkLoad, 0);
    return `<div id="hk-page" class="hk-page">${hkBody()}</div>`;
  };
  window.ibHookCount = () => (HK.tokens ? `${HK.tokens.filter((t) => !t.revokedAt).length} 个` : '');
  document.addEventListener('submit', (ev) => {
    if (!ev.target.matches?.('[data-hk-form]')) return;
    ev.preventDefault();
    const name = document.getElementById('hk-name')?.value.trim();
    if (!name) return say('先起个名', 'err');
    req({ op: 'token_create', name }).then((r) => { HK.tokens = r.tokens; HK.fresh = { name, token: r.token }; hkPaint(); }).catch(fail);
  });
  document.addEventListener('click', (ev) => {
    const t = ev.target.closest?.('[data-hk-copy],[data-hk-ok],[data-hk-revoke]');
    if (!t) return;
    ev.preventDefault();
    if (t.dataset.hkCopy != null) return void navigator.clipboard?.writeText(hookUrl(HK.fresh?.token ?? '')).then(() => say('复制好了'), () => say('复制不了，长按地址手动复制', 'err'));
    if (t.dataset.hkOk != null) { HK.fresh = null; return hkPaint(); }
    if (t.dataset.hkRevoke) {
      if (!confirm(`吊销「${t.dataset.name}」？吊销后这个地址就推不进来了，收不回。`)) return;
      req({ op: 'token_revoke', id: t.dataset.hkRevoke }).then((r) => { HK.tokens = r.tokens; hkPaint(); say('吊销了'); }).catch(fail);
    }
  });

  window.AwenInbox = { render, onList, sideLink, segTab, count, drop, withdraw, syncCounts };
})();
