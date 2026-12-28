'use strict';

// ============ 内置一键反馈与管理员反馈池（方案 A 定稿） ============
// 1. 就近入口：
//    - 聊天消息操作栏（quote.js .qa-acts）并排【反馈旗标】图标 & 右键/长按菜单
//    - 报错卡片（.result.err / .note.err-text / .lead-sys.tone-warn）自动附带【一键反馈】按钮
//    - 事项页 / 会话页顶部 ⋯ 菜单【反馈当前事项的问题】
// 2. 抽屉交互：
//    - 手机端：底部半屏抽屉（.qf-sheet）；电脑端：右侧 420px 停靠抽屉（.qf-drawer），主区聊天保持可见且对应消息高亮
//    - 自动采集当前消息、前 4 条对话、关联事项编号/状态、最近工具报错、设备与版本，支持快选体验标签、补一句说明与附截图（支持粘贴）
//    - 勾选/取消上下文芯片时实时向服务端 POST /api/feedback/draft 拿脱敏后的最终全文（所见即所发），一键发送拿编号
// 3. 管理员反馈池（#/feedback-pool 与 #/feedback-pool/<id>）：
//    - 仅管理员在电脑左栏 / 手机抽屉可见「反馈池」及待看角标
//    - 列表 + 详情支持按状态筛选（待看 / 已转事项 / 已修好）、查看脱敏现场与截图、一键转成事项、标记修好并按编号匿名回告原反馈用户

(function () {
  const e = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
  const I = {
    flag: '<path d="M5 21V4h11l-1.8 4.5L16 13H5"/>',
    x: '<path d="M18 6 6 18M6 6l12 12"/>',
    img: '<rect x="3" y="4" width="18" height="16" rx="2"/><circle cx="8.5" cy="9.5" r="1.5"/><path d="M21 15l-5-5L5 20"/>',
    shield: '<path d="M12 3l8 3v6c0 5-3.5 8-8 9-4.5-1-8-4-8-9V6z"/>',
    ok: '<path d="M20 6 9 17l-5-5"/>',
    task: '<path d="M5 4h14v16H5z"/><path d="M9 9h6M9 13h6M9 17h3"/>',
    back: '<path d="M15 18l-6-6 6-6"/>',
    right: '<path d="M9 18l6-6-6-6"/>',
  };
  const svg = (k, cls = '') => `<svg class="ic qf-ic ${cls}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${I[k] || ''}</svg>`;

  const KINDS = [
    ['unsolved', '没解决'],
    ['misunderstood', '没听懂'],
    ['stuck', '报错卡住'],
    ['wrong', '答偏了'],
    ['ui', '界面不好用'],
  ];
  const POOL_ST = { open: ['open', '待看'], triaged: ['triaged', '已转事项'], resolved: ['resolved', '已回告'] };
  // 状态跟着转成的事项走：事项关了还没回告的单独一类
  const poolKey = (x) => (x.waitReply ? 'waiting' : x.poolStatus || 'open');
  const poolSt = (x) => (x.waitReply ? ['waiting', x.waitReply === 'fixed' ? '已修好，待回告' : '事项已关，待回告'] : POOL_ST[poolKey(x)] || POOL_ST.open);
  const desk = () => typeof isDesk === 'function' && isDesk();
  let probedTok = '';
  let probedAdmin = null;
  function isAdmin() {
    const role = typeof S !== 'undefined' && (S.settings?.me ?? S.me)?.role;
    if (role) return role === 'admin';
    const tok = token();
    if (!tok) return false;
    if (probedTok === tok && probedAdmin !== null) return probedAdmin;
    if (probedTok !== tok) {
      probedTok = tok;
      probedAdmin = false;
      reqApi('/api/me')
        .then((d) => {
          if (token() !== tok) return;
          if (typeof S !== 'undefined' && !S.me && d?.account) S.me = d.account;
          probedAdmin = d?.account?.role === 'admin';
          if (probedAdmin) {
            if (typeof scheduleShell === 'function') scheduleShell();
            refreshAdminCount();
            const r = typeof route === 'function' ? route() : null;
            if (r && (r.name === 'fbpool' || r.name === 'fbpool_item')) renderPool();
          }
        })
        .catch(() => { if (probedTok === tok) probedTok = ''; });
    }
    return false;
  }
  const token = () => (typeof S !== 'undefined' && S.token) || '';
  const say = (t, type) => typeof toast === 'function' && toast(t, type);

  async function reqApi(url, body) {
    const headers = { ...(token() ? { authorization: 'Bearer ' + token() } : {}) };
    if (body !== undefined) headers['content-type'] = 'application/json';
    const r = await fetch(url, { method: body !== undefined ? 'POST' : 'GET', headers, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
    const d = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(d.error || `请求失败（${r.status}）`);
    return d;
  }

  /** 高亮服务端脱敏占位符 */
  function highlightRedactions(text) {
    return e(text).replace(/&lt;(项目|电脑|账号|路径|网址|IP|邮箱|已隐藏|服务器|id)&gt;/g, '<span class="qf-mk">&lt;$1&gt;</span>');
  }

  // ---------- 1. 现场上下文采集 ----------
  function currentSid(bubble) {
    if (bubble?.closest?.('#sup-chat')) return S.supervisor?.id || null;
    const r = typeof route === 'function' ? route() : null;
    if (r?.name === 'session') return r.id;
    if (r?.name === 'task') {
      const t = (S.tasks || []).find((x) => x.id === r.id);
      return t?.leadId || t?.sessionIds?.[0] || S.supervisor?.id || null;
    }
    return S.supervisor?.id || null;
  }

  function currentTask(sid) {
    const r = typeof route === 'function' ? route() : null;
    if (r?.name === 'task') return (S.tasks || []).find((x) => x.id === r.id) || null;
    if (r?.taskId) return (S.tasks || []).find((x) => x.id === r.taskId) || null;
    if (sid && typeof taskOfSession === 'function') return taskOfSession(sid) || null;
    if (typeof panelFocus === 'function') {
      const pf = panelFocus();
      if (pf?.taskId) return (S.tasks || []).find((x) => x.id === pf.taskId) || null;
    }
    return null;
  }

  function detectWhere(sid, task) {
    if (sid && sid === S.supervisor?.id) return 'secretary';
    if (task) return task.direct ? 'worker' : 'lead';
    const r = typeof route === 'function' ? route() : null;
    if (r?.name === 'session') return 'worker';
    if (window.ErrandAndroid?.isApp || window.ErrandIOS?.isApp) return 'app';
    return 'web';
  }

  function collectContext({ bubble, info, task, sid, extraError }) {
    const realSid = sid || currentSid(bubble);
    const realTask = task || currentTask(realSid);
    const evs = (realSid && S.events?.get(realSid)) || [];
    const targetSeq = info?.seq || (bubble?.dataset?.seq ? +bubble.dataset.seq : undefined);

    // 最近 4 条对话（在 targetSeq 之前，或时间线末尾）
    const quoteOf = window.AwenQuote?.quoteOf;
    const endIdx = targetSeq ? evs.findIndex((x) => x.seq === targetSeq) : evs.length;
    const slice = evs.slice(0, endIdx >= 0 ? endIdx : evs.length);
    const recent = [];
    for (let i = slice.length - 1; i >= 0 && recent.length < 4; i--) {
      const q = quoteOf ? quoteOf(slice[i]) : null;
      if (q && q.text) recent.unshift({ role: q.role, text: q.text.slice(0, 220) });
    }

    // 最近工具报错 / 系统错误
    let toolError = String(extraError || '').trim();
    if (!toolError) {
      for (let i = evs.length - 1; i >= Math.max(0, evs.length - 25); i--) {
        const ev = evs[i];
        if (!ev) continue;
        if (ev.kind === 'error' && ev.message) { toolError = String(ev.message); break; }
        if (ev.kind === 'result' && ev.ok === false && ev.summary) { toolError = String(ev.summary); break; }
        if (ev.kind === 'sup_round' && ev.ok === false && ev.error) { toolError = String(ev.error); break; }
        if (ev.kind === 'tool_res' && ev.is_error && ev.content) { toolError = String(ev.content); break; }
      }
    }

    const taskStatusMap = { in_progress: '进行中', closed: '已关闭', open: '进行中' };
    return {
      where: detectWhere(realSid, realTask),
      targetSeq,
      targetRole: info?.role || (bubble?.closest?.('#sup-chat') ? 'awen' : bubble ? 'worker' : undefined),
      targetText: info?.text ? String(info.text).slice(0, 240) : '',
      recent,
      taskNo: realTask?.no,
      taskStatus: realTask ? (realTask.pauseState ? '已暂停' : taskStatusMap[realTask.status] || realTask.status) : '',
      toolError: toolError.slice(0, 800),
      route: location.hash || '#/',
    };
  }

  // ---------- 2. 一键反馈抽屉（手机半屏 / 电脑右侧 420px） ----------
  const D = {
    open: false,
    hlEl: null,
    kind: 'unsolved',
    summary: '',
    ctxRaw: null,
    toggles: { msg: true, recent: true, task: true, err: true, env: true },
    images: [], // [{ name, dataUrl }]
    showPreview: false,
    draft: null,
    draftLoading: false,
    draftErr: '',
    sending: false,
    timer: 0,
  };

  function clearHighlight() {
    D.hlEl?.classList?.remove('qf-hl');
    D.hlEl = null;
  }

  function buildDraftPayload() {
    const raw = D.ctxRaw || {};
    const ctx = {};
    if (D.toggles.msg && raw.targetText) {
      if (raw.targetSeq) ctx.targetSeq = raw.targetSeq;
      if (raw.targetRole) ctx.targetRole = raw.targetRole;
      ctx.targetText = raw.targetText;
    }
    if (D.toggles.recent && raw.recent?.length) ctx.recent = raw.recent;
    if (D.toggles.task && raw.taskNo) {
      ctx.taskNo = raw.taskNo;
      if (raw.taskStatus) ctx.taskStatus = raw.taskStatus;
    }
    if (D.toggles.err && raw.toolError) ctx.toolError = raw.toolError;
    if (D.toggles.env && raw.route) ctx.route = raw.route;
    return {
      source: 'quick',
      where: raw.where || 'web',
      kind: D.kind,
      summary: D.summary.trim(),
      error: D.toggles.err && raw.toolError ? raw.toolError : undefined,
      context: Object.keys(ctx).length ? ctx : undefined,
      client: D.toggles.env && typeof fbClient === 'function' ? fbClient() : undefined,
      images: D.images.map((x) => ({ name: x.name, dataUrl: x.dataUrl })),
      ...(D.draft?.id ? { draftId: D.draft.id } : {}),
    };
  }

  let draftSeq = 0;
  async function refreshDraft(immediate = false) {
    clearTimeout(D.timer);
    const run = async () => {
      if (!D.open) return;
      const my = ++draftSeq;
      D.draftLoading = true;
      D.draftErr = '';
      paintDrawerPreview();
      try {
        const res = await reqApi('/api/feedback/draft', buildDraftPayload());
        if (my !== draftSeq || !D.open) return;
        D.draft = res;
        D.draftErr = '';
      } catch (err) {
        if (my !== draftSeq || !D.open) return;
        D.draftErr = err.message || '脱敏预览生成失败';
      } finally {
        if (my === draftSeq) {
          D.draftLoading = false;
          paintDrawerPreview();
        }
      }
    };
    if (immediate) return run();
    D.timer = setTimeout(run, 260);
  }

  function closeDrawer() {
    clearTimeout(D.timer);
    D.open = false;
    D.sending = false;
    clearHighlight();
    document.getElementById('qf-layer')?.remove();
    document.body.classList.remove('qf-open-desk');
  }

  function openDrawer(opts = {}) {
    clearHighlight();
    const ctx = opts.ruleOnly ? {where:'other',recent:[],targetText:'',toolError:'',route:'#/settings/memory'} : collectContext(opts);
    D.open = true;
    D.hlEl = opts.bubble || null;
    if (D.hlEl) D.hlEl.classList.add('qf-hl');
    D.kind = opts.defaultKind || (ctx.toolError ? 'stuck' : 'unsolved');
    D.summary = opts.defaultSummary || '';
    D.ctxRaw = ctx;
    D.toggles = {
      msg: !!ctx.targetText,
      recent: !!ctx.recent?.length,
      task: !!ctx.taskNo,
      err: !!ctx.toolError,
      env: !opts.ruleOnly,
    };
    D.images = [];
    D.showPreview = desk(); // 电脑端默认展开脱敏预览，手机端默认折叠可一键展开
    D.draft = null;
    D.draftErr = '';
    D.sending = false;
    renderDrawer();
    refreshDraft(true);
  }

  function contextChipsHtml() {
    const r = D.ctxRaw || {};
    const defs = [
      ['msg', '当前消息', !!r.targetText],
      ['recent', `前 ${r.recent?.length || 0} 条对话`, !!r.recent?.length],
      ['task', `关联事项 #${r.taskNo || ''}`, !!r.taskNo],
      ['err', '最近工具报错', !!r.toolError],
      ['env', '设备与版本', true],
    ].filter((x) => x[2]);
    return defs
      .map(([k, label]) => `<button type="button" class="qf-ctx${D.toggles[k] ? ' on' : ''}" data-qf-ctx="${k}" aria-pressed="${D.toggles[k]}"><span class="qf-ck">${D.toggles[k] ? '✓' : ''}</span>${e(label)}</button>`)
      .join('');
  }

  function previewInnerHtml() {
    if (D.draftLoading && !D.draft) return '<div class="qf-muted">正在由服务器脱敏生成预览…</div>';
    if (D.draftErr) return `<div class="qf-err-msg">${e(D.draftErr)}</div>`;
    if (!D.draft?.text) return '<div class="qf-muted">暂无预览</div>';
    return `<pre class="qf-redact">${highlightRedactions(D.draft.text)}</pre>
      <div class="qf-priv">${svg('shield', 'xs')}<span>所见即所发：已自动替换项目名、电脑名、本机路径、网址主机、密钥与账号名。${D.draft.dest ? ' ' + e(D.draft.dest) + '。' : ''}</span></div>`;
  }

  function paintDrawerPreview() {
    const slot = document.getElementById('qf-prev-slot');
    if (slot) slot.innerHTML = D.showPreview ? previewInnerHtml() : '';
    const count = document.getElementById('qf-left-tip');
    if (count && D.draft && D.draft.perDay != null) {
      const left = Math.max(0, D.draft.perDay - (D.draft.sentToday ?? 0));
      count.textContent = `今天还能发 ${left} 条`;
    }
  }

  function renderDrawer() {
    let layer = document.getElementById('qf-layer');
    if (!layer) {
      layer = document.createElement('div');
      layer.id = 'qf-layer';
      document.body.appendChild(layer);
    }
    const isD = desk();
    document.body.classList.toggle('qf-open-desk', isD);
    const thumbs = D.images
      .map((img, i) => `<span class="qf-shot"><img src="${e(img.dataUrl)}" alt=""><span>${e(img.name)}</span><button type="button" data-qf-rmimg="${i}" aria-label="移除截图">${svg('x', 'xs')}</button></span>`)
      .join('');

    const inner = `
      ${isD ? '' : '<div class="qf-grab"></div>'}
      <div class="qf-hd">
        <div class="qf-hd-t"><b>反馈给 Awen 开发者</b><small id="qf-left-tip">自动带脱敏现场</small></div>
        <button type="button" class="qf-x" data-qf-close aria-label="关闭">${svg('x', 's')}</button>
      </div>
      <div class="qf-bd">
        <div class="qf-fld">
          <label>遇到了什么情况</label>
          <div class="qf-chips" role="radiogroup">${KINDS.map(([k, l]) => `<button type="button" role="radio" aria-checked="${D.kind === k}" class="qf-chip${D.kind === k ? ' on' : ''}" data-qf-kind="${k}">${l}</button>`).join('')}</div>
        </div>
        <div class="qf-fld">
          <label for="qf-summary">补一句说明（可选）</label>
          <textarea id="qf-summary" class="qf-ta" rows="2" maxlength="300" placeholder="例如：上一句刚说过项目名，Awen 没接住">${e(D.summary)}</textarea>
        </div>
        <div class="qf-shot-row">
          <label class="qf-up-btn">${svg('img', 'xs')}<span>${D.images.length ? `再附一张（${D.images.length}/3）` : '附一张截图'}</span><input type="file" id="qf-file" accept="image/png,image/jpeg,image/webp,image/gif" hidden ${D.images.length >= 3 ? 'disabled' : ''}></label>
          ${thumbs || '<span class="qf-muted">可选，支持粘贴截图；发前请确认不含密码</span>'}
        </div>
        <div class="qf-fld">
          <label>自动打包的现场（点一下可取消携带）</label>
          <div class="qf-chips" id="qf-ctx-chips">${contextChipsHtml()}</div>
        </div>
        <div class="qf-fld">
          <button type="button" class="qf-prev-btn" data-qf-toggle-prev aria-expanded="${D.showPreview}">
            <span>${svg('shield', 's')} 预览脱敏后将发送的全部内容</span>
            <span class="qf-prev-ar">${D.showPreview ? '收起 ▴' : '展开 ▾'}</span>
          </button>
          <div id="qf-prev-slot">${D.showPreview ? previewInnerHtml() : ''}</div>
        </div>
      </div>
      <div class="qf-ft">
        <button type="button" class="small-btn ghost" data-qf-close>取消</button>
        <button type="button" class="small-btn qf-send-btn" data-qf-send${D.sending ? ' disabled' : ''}>${D.sending ? '正在发送…' : '一键发出（已脱敏）'}</button>
      </div>`;

    layer.className = isD ? 'qf-layer desk' : 'qf-layer phone';
    layer.innerHTML = `${isD ? '' : '<div class="qf-mask" data-qf-close></div>'}<div class="${isD ? 'qf-drawer' : 'qf-sheet'}" role="dialog" aria-label="快速反馈">${inner}</div>`;
  }

  async function addImageFiles(fileList) {
    const files = [...(fileList || [])].filter((f) => /^image\/(png|jpeg|jpg|webp|gif)$/i.test(f.type));
    if (!files.length) return;
    for (const f of files) {
      if (D.images.length >= 3) { say('最多附 3 张截图', 'err'); break; }
      if (f.size > 5 * 1024 * 1024) { say('单张截图不能超过 5MB', 'err'); continue; }
      const dataUrl = await new Promise((res, rej) => {
        const rd = new FileReader();
        rd.onload = () => res(String(rd.result || ''));
        rd.onerror = () => rej(new Error('读取图片失败'));
        rd.readAsDataURL(f);
      });
      D.images.push({ name: f.name || `截图-${D.images.length + 1}.png`, dataUrl });
    }
    renderDrawer();
    refreshDraft(true);
  }

  async function doSend() {
    if (D.sending) return;
    D.sending = true;
    const btn = document.querySelector('[data-qf-send]');
    if (btn) { btn.disabled = true; btn.textContent = '正在发送…'; }
    try {
      // 确保使用最新表单字段（包括刚刚输入的文字、切换的芯片、附图）起草一次再发出
      const drafted = await reqApi('/api/feedback/draft', buildDraftPayload());
      D.draft = drafted;
      if (drafted.dup) {
        closeDrawer();
        say(`同一个问题今天已反馈过（编号 ${drafted.code || ''}），系统已累加次数`);
        return;
      }
      const sent = await reqApi('/api/feedback/send', { id: drafted.id });
      closeDrawer();
      say(`反馈已发出，编号 ${sent.code}，修好后会按编号回告`);
      if (typeof fbLoad === 'function') fbLoad(true);
      refreshAdminCount();
    } catch (err) {
      D.sending = false;
      if (btn) { btn.disabled = false; btn.textContent = '一键发出（已脱敏）'; }
      say(err.message || '发送失败', 'err');
    }
  }

  // ---------- 3. 报错卡片自动挂载【一键反馈】按钮 ----------
  function decorateErrors() {
    const tl = document.getElementById('timeline');
    if (!tl) return;
    for (const el of tl.querySelectorAll('.result.err, .note.err-text, .lead-sys.tone-warn')) {
      if (el.querySelector('.qf-err-btn')) continue;
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'qf-err-btn';
      btn.setAttribute('data-qf-err', '1');
      btn.innerHTML = `${svg('flag', 'xs')}<span>一键反馈</span>`;
      el.appendChild(btn);
    }
  }
  let decRaf = 0;
  new MutationObserver(() => {
    if (decRaf) return;
    decRaf = requestAnimationFrame(() => { decRaf = 0; decorateErrors(); });
  }).observe(document.documentElement, { childList: true, subtree: true });

  // ---------- 4. 管理员反馈池（#/feedback-pool） ----------
  const P = { items: [], counts: { all: 0, open: 0, triaged: 0, resolved: 0 }, filter: 'all', loading: false, err: '', replyDraft: '', busy: false };

  function syncBadges() {
    const n = P.counts?.open || 0;
    for (const b of document.querySelectorAll('[data-qf-open]')) {
      b.textContent = String(n);
      b.hidden = !n;
    }
  }

  async function refreshAdminCount() {
    if (!isAdmin() || !token()) return;
    try {
      const d = await reqApi('/api/feedback/admin?status=all');
      P.items = d.items || [];
      P.counts = d.counts || P.counts;
      P.err = '';
      syncBadges();
      const r = typeof route === 'function' ? route() : null;
      if (r && (r.name === 'fbpool' || r.name === 'fbpool_item')) paintPool();
    } catch {}
  }

  async function loadPool() {
    if (P.loading) return;
    P.loading = true;
    P.err = '';
    try {
      const d = await reqApi('/api/feedback/admin?status=all');
      P.items = d.items || [];
      P.counts = d.counts || P.counts;
    } catch (err) {
      P.err = err.message || '加载反馈池失败';
    } finally {
      P.loading = false;
      syncBadges();
      paintPool();
    }
  }

  let lastCountAt = 0;
  function sideLink(active) {
    if (!isAdmin()) return '';
    if (token() && Date.now() - lastCountAt > 30_000) {
      lastCountAt = Date.now();
      setTimeout(refreshAdminCount, 0);
    }
    const n = P.counts?.open || 0;
    return `<a class="side-link qf-side${active ? ' active' : ''}" href="#/feedback-pool">${svg('flag')}<span>反馈池</span><b class="side-count qf-count" data-qf-open${n ? '' : ' hidden'} title="待看反馈">${n}</b></a>`;
  }

  const poolSelId = () => {
    const r = typeof route === 'function' ? route() : null;
    return r?.name === 'fbpool_item' ? r.id : null;
  };

  function imgUrl(itemId, idx) {
    return `/api/feedback/image?id=${encodeURIComponent(itemId)}&n=${idx}&token=${encodeURIComponent(token())}`;
  }

  function poolCardHtml(x, sel) {
    const st = poolSt(x);
    const when = typeof timeAgo === 'function' ? timeAgo(x.sentAt || x.at) : '';
    return `<a class="qf-pcard${sel ? ' sel' : ''}" href="#/feedback-pool/${encodeURIComponent(x.id)}">
      <div class="qf-pcard-hd">
        <code class="qf-code">${e(x.code || x.id.slice(0, 8))}</code>
        ${x.kindText ? `<span class="qf-tag kind">${e(x.kindText)}</span>` : ''}
        <span class="qf-tag ${st[0]}">${st[1]}</span>
        <span class="qf-tm">${e(when)}</span>
      </div>
      <div class="qf-pcard-sum">${e(x.summary)}</div>
      <div class="qf-pcard-meta">
        <span>${e(x.whereText || '')}</span>
        ${x.count > 1 ? `<span>出现 ${x.count} 次</span>` : ''}
        ${x.images?.length ? `<span>附 ${x.images.length} 张图</span>` : ''}
        ${x.linkedTaskTitle ? `<span class="qf-linked">→ ${x.linkedTaskNo ? '#' + x.linkedTaskNo + ' ' : ''}${e(x.linkedTaskTitle)}</span>` : ''}
      </div>
    </a>`;
  }

  function poolDetailHtml(x) {
    if (!x) return '<div class="qf-empty">选一条左侧反馈查看脱敏现场与处理</div>';
    const st = poolSt(x);
    const imgs = (x.images || []).length
      ? `<div class="qf-dimgs">${x.images.map((im) => `<a href="${e(imgUrl(x.id, im.idx))}" target="_blank" rel="noopener" class="qf-dimg"><img src="${e(imgUrl(x.id, im.idx))}" alt="${e(im.name)}"></a>`).join('')}</div>`
      : '';
    return `
      <div class="qf-dsec">
        <div class="qf-pcard-hd">
          <code class="qf-code">${e(x.code)}</code>
          ${x.kindText ? `<span class="qf-tag kind">${e(x.kindText)}</span>` : ''}
          <span class="qf-tag ${st[0]}">${st[1]}</span>
          <span class="qf-tm">匿名成员</span>
        </div>
        <div class="qf-dsum">${e(x.summary)}</div>
        ${imgs}
      </div>
      <div class="qf-dsec">
        <h4>脱敏后的完整现场</h4>
        <pre class="qf-redact">${highlightRedactions(x.text)}</pre>
      </div>
      <div class="qf-dsec">
        <h4>处理与按编号回告</h4>
        ${x.linkedTaskId ? `<div class="qf-dlink"><a href="#/t/${encodeURIComponent(x.linkedTaskId)}">打开关联事项 ${x.linkedTaskNo ? '#' + x.linkedTaskNo + ' ' : ''}${e(x.linkedTaskTitle || '')}${x.waitReply ? '（已关闭）' : ''} ›</a></div>` : ''}
        ${x.poolStatus === 'resolved'
          ? `<div class="qf-resolved-box">${svg('ok', 's')}<div><b>已按编号 ${e(x.code)} 回告原用户</b><p>${e(x.replyNote || '')}</p></div></div>`
          : `<div class="qf-fld" style="margin-bottom:10px">
              <label for="qf-res-note">修好后回告用户的一句话（按编号匿名推送，不暴露双方账号）</label>
              <input id="qf-res-note" class="qf-in" maxlength="300" placeholder="例如：已修复上下文记忆丢失，刷新网页即可生效" value="${e(P.replyDraft)}">
            </div>
            <div class="qf-dacts">
              ${!x.linkedTaskId ? `<button type="button" class="small-btn ghost" data-qf-triage="${e(x.id)}"${P.busy ? ' disabled' : ''}>${svg('task', 'xs')} 一键转成事项</button>` : ''}
              <button type="button" class="small-btn" data-qf-resolve="${e(x.id)}"${P.busy ? ' disabled' : ''}>${svg('ok', 'xs')} 标记修好并回告用户</button>
            </div>`}
      </div>`;
  }

  function renderPool() {
    if (!isAdmin()) {
      const wait = token() && !((S.settings?.me ?? S.me)?.role);
      view.innerHTML = `<header class="bar"><button class="back" data-action="back" aria-label="返回">${ic('back')}</button><div class="title">反馈池</div></header>
        <main class="page"><div class="empty-state">${wait ? '正在加载权限…' : '只有管理员可以查看反馈池'}</div></main>`;
      view.__html = null;
      return;
    }
    const selId = poolSelId();
    const isD = desk();
    if (!isD && selId) {
      const item = P.items.find((x) => x.id === selId);
      if (!item && !P.loading) loadPool();
      view.innerHTML = `<div class="qf-pool" id="qf-pool" data-mode="detail">
        <header class="bar"><button class="back" data-action="back" aria-label="返回">${ic('back')}</button>
        <div class="title">${e(item?.code || '反馈详情')}<small>${e(item ? `${item.whereText} · 匿名成员` : '正在加载…')}</small></div></header>
        <main class="page"><div class="qf-pool-inner" id="qf-pool-detail">${item ? poolDetailHtml(item) : '<div class="qf-empty">正在加载…</div>'}</div></main></div>`;
      view.__html = null;
      return;
    }
    view.innerHTML = `<div class="qf-pool${isD ? ' desk' : ''}" id="qf-pool" data-mode="${isD ? 'desk' : 'list'}">
      <header class="bar">${isD ? '' : (typeof AwenDrawer !== 'undefined' ? AwenDrawer.btn() : `<button class="back" data-action="back" aria-label="返回">${ic('back')}</button>`)}
        <div class="title">反馈池<small id="qf-pool-sub">管理员专属 · 脱敏现场、转事项与按编号回告</small></div>
        <button type="button" class="small-btn ghost" data-qf-reload>刷新</button></header>
      <div class="qf-pool-body">
        <main class="page qf-pool-list-wrap"><div class="qf-pool-inner"><div id="qf-pool-filters"></div><div id="qf-pool-list"></div></div></main>
        ${isD ? '<aside class="qf-pool-detail" id="qf-pool-detail"></aside>' : ''}
      </div>
    </div>`;
    view.__html = null;
    paintPool();
    loadPool();
  }

  function paintPool() {
    const root = document.getElementById('qf-pool');
    if (!root) return;
    const selId = poolSelId();
    if (root.dataset.mode === 'detail') {
      const item = P.items.find((x) => x.id === selId);
      const el = document.getElementById('qf-pool-detail');
      if (el) el.innerHTML = item ? poolDetailHtml(item) : `<div class="qf-empty">${e(P.err || '找不到这条反馈')}</div>`;
      return;
    }
    const sub = document.getElementById('qf-pool-sub');
    if (sub) sub.textContent = `${P.counts.open} 条待看 · ${P.counts.triaged} 条已转事项 · ${P.counts.waiting || 0} 条待回告 · ${P.counts.resolved} 条已回告`;
    const fl = document.getElementById('qf-pool-filters');
    if (fl) {
      const defs = [['all', '全部', P.counts.all], ['open', '待看', P.counts.open], ['triaged', '已转事项', P.counts.triaged], ['waiting', '待回告', P.counts.waiting || 0], ['resolved', '已回告', P.counts.resolved]];
      fl.innerHTML = `<div class="qf-chips qf-pfilters">${defs.map(([k, l, n]) => `<button type="button" class="qf-chip${P.filter === k ? ' on' : ''}" data-qf-pf="${k}">${l} <span>${n}</span></button>`).join('')}</div>`;
    }
    const list = P.items.filter((x) => P.filter === 'all' || poolKey(x) === P.filter);
    const active = (selId && P.items.find((x) => x.id === selId)) || (desk() ? list[0] : null);
    const listEl = document.getElementById('qf-pool-list');
    if (listEl) {
      if (P.err) listEl.innerHTML = `<div class="qf-empty err-text">${e(P.err)}</div>`;
      else if (P.loading && !P.items.length) listEl.innerHTML = '<div class="qf-empty">正在加载反馈池…</div>';
      else if (!list.length) listEl.innerHTML = '<div class="qf-empty">这一类现在没有反馈</div>';
      else listEl.innerHTML = list.map((x) => poolCardHtml(x, active?.id === x.id)).join('');
    }
    const dt = document.getElementById('qf-pool-detail');
    if (dt && desk()) dt.innerHTML = poolDetailHtml(active);
  }

  // ---------- 5. 全局事件绑定 ----------
  document.addEventListener('input', (ev) => {
    if (ev.target.id === 'qf-summary') { D.summary = ev.target.value; refreshDraft(false); }
    else if (ev.target.id === 'qf-res-note') { P.replyDraft = ev.target.value; }
  });

  document.addEventListener('change', (ev) => {
    if (ev.target.id === 'qf-file') {
      addImageFiles(ev.target.files);
      ev.target.value = '';
    }
  });

  document.addEventListener('paste', (ev) => {
    if (!D.open) return;
    const files = [...(ev.clipboardData?.items || [])].filter((x) => x.type?.startsWith('image/')).map((x) => x.getAsFile()).filter(Boolean);
    if (files.length) { ev.preventDefault(); addImageFiles(files); }
  });

  document.addEventListener('keydown', (ev) => {
    if (ev.key === 'Escape' && D.open) closeDrawer();
  });

  document.addEventListener('click', async (ev) => {
    const t = ev.target;
    if (!t?.closest) return;

    const errBtn = t.closest('[data-qf-err]');
    if (errBtn) {
      ev.preventDefault();
      ev.stopPropagation();
      const box = errBtn.closest('.result.err, .note.err-text, .lead-sys.tone-warn');
      const clone = box?.cloneNode(true);
      clone?.querySelectorAll('.qf-err-btn')?.forEach((x) => x.remove());
      const errText = (clone?.innerText || clone?.textContent || '').trim();
      return openDrawer({ bubble: box, defaultKind: 'stuck', extraError: errText });
    }

    if (t.closest('[data-qf-close]')) { ev.preventDefault(); return closeDrawer(); }

    const kBtn = t.closest('[data-qf-kind]');
    if (kBtn) {
      ev.preventDefault();
      D.kind = kBtn.dataset.qfKind;
      document.querySelectorAll('[data-qf-kind]').forEach((b) => {
        const on = b === kBtn;
        b.classList.toggle('on', on);
        b.setAttribute('aria-checked', String(on));
      });
      return refreshDraft(true);
    }

    const cBtn = t.closest('[data-qf-ctx]');
    if (cBtn) {
      ev.preventDefault();
      const k = cBtn.dataset.qfCtx;
      D.toggles[k] = !D.toggles[k];
      const slot = document.getElementById('qf-ctx-chips');
      if (slot) slot.innerHTML = contextChipsHtml();
      return refreshDraft(true);
    }

    const rmImg = t.closest('[data-qf-rmimg]');
    if (rmImg) {
      ev.preventDefault();
      D.images.splice(+rmImg.dataset.qfRmimg, 1);
      renderDrawer();
      return refreshDraft(true);
    }

    if (t.closest('[data-qf-toggle-prev]')) {
      ev.preventDefault();
      D.showPreview = !D.showPreview;
      const btn = document.querySelector('[data-qf-toggle-prev]');
      if (btn) {
        btn.setAttribute('aria-expanded', String(D.showPreview));
        const ar = btn.querySelector('.qf-prev-ar');
        if (ar) ar.textContent = D.showPreview ? '收起 ▴' : '展开 ▾';
      }
      return paintDrawerPreview();
    }

    if (t.closest('[data-qf-send]')) { ev.preventDefault(); return doSend(); }

    const pf = t.closest('[data-qf-pf]');
    if (pf) { ev.preventDefault(); P.filter = pf.dataset.qfPf; return paintPool(); }

    if (t.closest('[data-qf-reload]')) { ev.preventDefault(); return loadPool(); }

    const tri = t.closest('[data-qf-triage]');
    if (tri && !P.busy) {
      ev.preventDefault();
      P.busy = true;
      paintPool();
      try {
        const res = await reqApi('/api/feedback/admin/triage', { id: tri.dataset.qfTriage });
        say(res.already ? '这条反馈已经转过事项了' : `已一键转成事项 ${res.task?.no ? '#' + res.task.no : ''}`);
        await loadPool();
      } catch (err) {
        say(err.message || '转成事项失败', 'err');
      } finally {
        P.busy = false;
        paintPool();
      }
      return;
    }

    const resBtn = t.closest('[data-qf-resolve]');
    if (resBtn && !P.busy) {
      ev.preventDefault();
      P.busy = true;
      paintPool();
      try {
        const res = await reqApi('/api/feedback/admin/resolve', { id: resBtn.dataset.qfResolve, replyNote: P.replyDraft });
        P.replyDraft = '';
        say(`已标记修好，并按编号 ${res.item?.code || ''} 匿名回告用户`);
        await loadPool();
      } catch (err) {
        say(err.message || '回告失败', 'err');
      } finally {
        P.busy = false;
        paintPool();
      }
    }
  });

  window.AwenQuickFeedback = {
    openFromBubble(bubble, info) { openDrawer({ bubble, info }); },
    openForTask(task, sid) { openDrawer({ task, sid }); },
    open: openDrawer,
    close: closeDrawer,
    sideLink,
    isAdmin,
    render: renderPool,
    refreshAdminCount,
    decorateErrors,
  };
})();
