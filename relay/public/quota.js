'use strict';

// ============ 额度：输入框里的小圆环 + 点开的额度浮层（Claude / OpenAI / Gemini 三家同一个样子） ============
// - 圆环：一家最紧的那个窗口（已用 %）。平时灰色只写数字，70% 琥珀，90% 红，用完写“用完 · 几点”。
//   Awen 聊天框：跟着 Awen 用的型号那家；事项 / 会话页：上下文圆环点开也是这个浮层（最上面多一节上下文）；首页电脑那一行同一个圆环。
// - 浮层：电脑上是圆环上方的浮层，手机上是底部弹层；三家用页签切，默认停在当前这家；Claude 多账号时单选切“新开的默认账号”。
// - Awen 在用的那家用完时，输入框上方一条提示：几点恢复，有别的 Claude 账号可用就给“换账号”，再给“换模型”。
// 数据：MachineInfo.usage + claudeAccounts（Claude）、MachineInfo.quotas.openai（Codex 窗口）、MachineInfo.quotas.google（agy usage 按型号剩余）。
// 用到的 S、esc、request、toast、isDesk、mpProv、mpResolve、timeAgo、fmtClock、fmtTokens、claudeLoginPending、claudeLoginText、pickSupModel 都是全局的，调用时才取。

(function () {
  const PN = { claude: 'Claude', openai: 'OpenAI', google: 'Gemini' };
  const PROVS = ['claude', 'openai', 'google'];

  /** 已用 % → 等级：ok / mid（70）/ hi（90）/ out（用完） */
  const lv = (p) => (p >= 100 ? 'out' : p >= 90 ? 'hi' : p >= 70 ? 'mid' : 'ok');
  /** 窗口名去掉“额度”两个字：5 小时额度 → 5 小时 */
  const wname = (w) => String(w.label || w.key).replace(/\s*额度$/, '') || w.key;
  /** 圆环上的短名：5 小时 → 5h，本周 → 周，英文长窗口名也收短 */
  const short = (w) => {
    const raw = String(w.label || w.key || '');
    if (/five\s*hour|5\s*h\b/i.test(raw)) return '5h';
    if (/weekly|7\s*d\b|seven.?day/i.test(raw)) return '周';
    if (w.mono) return raw.replace(/^gemini-/, '');
    return wname(w).replace(/^(\d+) 小时$/, '$1h').replace(/^本周$/, '周').replace(/^本周 /, '周 ');
  };

  /** 一台电脑上一家的额度：{ windows: [{ key, label, percent(已用), resetsAt, mono }], plan, at, error } */
  function provData(m, p) {
    if (!m) return null;
    if (p === 'claude') {
      const u = m.usage;
      if (!u?.windows?.length && !m.claudeAccounts) return null;
      return { windows: u?.windows ?? [], plan: u?.plan, at: u?.at };
    }
    if (p === 'openai') {
      const u = m.quotas?.openai;
      return u?.windows?.length ? { windows: u.windows, plan: u.plan, at: u.at, codex: true, online: m.online } : null;
    }
    const g = m.quotas?.google;
    if (!g) return null;
    const windows = (g.buckets ?? []).map((b) => ({ key: b.model, label: b.model, mono: true, percent: Math.max(0, Math.min(100, Math.round((1 - b.remaining) * 100))), resetsAt: b.resetsAt }));
    return { windows, plan: g.tier, at: g.at, error: !windows.length ? g.error : undefined };
  }

  /** 最紧的那个窗口；Gemini 给了型号就先看这个型号的 */
  function tightest(d, model) {
    if (!d?.windows?.length) return null;
    if (d.codex) {
      const slug = (s) => String(s).toLowerCase().replace(/[^a-z0-9]+/g, '-');
      const own = (w) => /^(?:five_hour|seven_day|window|d\d+|h\d+)_(.+)$/.exec(w.key)?.[1];
      const mine = model ? d.windows.filter(w => own(w) && slug(own(w)) === slug(model)) : [];
      const group = mine.length ? mine : d.windows.filter(w => !own(w));
      if (!group.length) return null;
      const w = group.reduce((a, b) => b.percent > a.percent ? b : a);
      const age = Date.now() - d.at;
      const fresh = d.online && age >= -60000 && age <= 25 * 60000 && !(w.resetsAt && w.resetsAt <= Date.now());
      return { ...w, codex: true, credits: fresh ? w.credits : undefined };
    }
    if (model) {
      const hit = d.windows.find((w) => w.mono && w.key === model);
      if (hit) return hit;
    }
    return d.windows.reduce((a, w) => (w.percent > a.percent ? w : a));
  }

  function creditText(w) {
    const c = w?.credits;
    const amount = c?.unlimited ? '积分不限量' : c?.balance != null
      ? '积分余额 ' + c.balance.toLocaleString('zh-CN', { maximumFractionDigits: c.balance > 0 && c.balance < 0.01 ? 10 : 2 })
      : c?.state === 'empty' ? '无可用积分' : '积分未知';
    if (c?.state === 'blocked') return amount + ' · 使用受限';
    if (c?.state === 'unknown' && c.balance != null) return amount + ' · 能否使用未知';
    if (c?.state === 'empty' && c.balance > 0) return amount + ' · 当前不可用';
    return w?.percent >= 100 && c?.state === 'available' ? amount + ' · 可继续用，将消耗积分' : amount;
  }

  /** 型号属于哪家（Awen / 事项用的型号） */
  function provOf(model) {
    const id = typeof mpResolve === 'function' ? mpResolve(model || '') : model;
    const p = typeof mpProv === 'function' ? mpProv(id) : 'claude';
    return PROVS.includes(p) ? p : 'claude';
  }

  const clock = (ts) => (ts ? (typeof fmtClock === 'function' ? fmtClock(ts) : new Date(ts).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })) : '');

  function resetText(w) {
    if (!w.resetsAt) return '';
    const d = w.resetsAt - Date.now();
    if (d <= 0) return '即将重置';
    if (w.percent >= 100 && d < 86400e3) return `${clock(w.resetsAt)} 恢复`;
    const all = Math.floor(d / 60e3);
    const h = Math.floor(all / 60);
    const mi = all % 60;
    if (d < 86400e3) return h ? `${h} 小时 ${mi} 分钟后重置` : `${mi} 分钟后重置`;
    const t = new Date(w.resetsAt);
    return `${t.getMonth() + 1}/${t.getDate()} 周${'日一二三四五六'[t.getDay()]} ${t.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })} 重置`;
  }

  function ring(p) {
    const c = 2 * Math.PI * 7;
    const v = Math.max(0, Math.min(100, p ?? 0));
    return `<svg class="aq-ring" viewBox="0 0 18 18" aria-hidden="true"><circle class="aq-ring-bg" cx="9" cy="9" r="7"/>${
      p == null ? '' : `<circle class="aq-ring-fg" cx="9" cy="9" r="7" stroke-dasharray="${((v / 100) * c).toFixed(2)} ${c.toFixed(2)}" transform="rotate(-90 9 9)"/>`
    }</svg>`;
  }

  const bar = (p) => `<span class="aq-bar aq-${lv(p)}"><i style="width:${Math.max(0, Math.min(100, p))}%"></i></span>`;

  /**
   * 圆环按钮（没有数据返回 ''）。machine：电脑；prov：哪家（不给就挑三家里用得最多的）；model：Gemini 按型号找窗口。
   * full：首页电脑行那种，一直写窗口名。
   */
  function chip(machine, { prov, model, cls = '' } = {}) {
    if (!machine) return '';
    let p = prov;
    if (!p) {
      let best = -1;
      for (const x of PROVS) {
        const w = tightest(provData(machine, x));
        if (w && w.percent > best) (best = w.percent), (p = x);
      }
    }
    const w = p && tightest(provData(machine, p), model);
    if (!w) return '';
    const l = lv(w.percent);
    const pct = `${w.percent}%`;
    const txt = w.codex && l === 'out' ? (w.credits?.state === 'available' ? '用积分' : '订阅 0%') : l === 'out' ? `用完${w.resetsAt ? ' · ' + clock(w.resetsAt) : ''}` : l === 'ok' ? pct : `${short(w)} ${pct}`;
    const tip = (w.codex ? creditText(w) + ' · 订阅 ' : '') + `${PN[p]} ${wname(w)}已用 ${w.percent}%${w.resetsAt ? '，' + resetText(w) : ''}（点开看三家额度）`;
    return `<button type="button" class="aq-chip aq-${l} ${cls}" data-aq-open data-machine="${esc(machine.id)}" data-prov="${p}"${model ? ` data-model="${esc(model)}"` : ''} title="${esc(tip)}" aria-label="${esc(tip)}">${ring(w.percent)}<span class="aq-full">${esc(txt)}</span><span class="aq-pct-only">${w.codex && l === 'out' ? txt : pct}</span></button>`;
  }

  // ---------------- Awen 聊天框 ----------------

  const supMachine = () => S.machines.find((m) => m.id === S.supervisor?.machineId);
  const supModel = () => S.supervisor?.settings?.model || (typeof SEC_DEFAULT_MODEL !== 'undefined' ? SEC_DEFAULT_MODEL : '');

  /** Awen 输入框里的圆环 */
  const supChip = () => chip(supMachine(), { prov: provOf(supModel()), model: mpResolveSafe(supModel()) });
  function mpResolveSafe(id) {
    return typeof mpResolve === 'function' ? mpResolve(id || '') : id;
  }

  /** 另一个能用的 Claude 账号（登录了、没被限） */
  function spareClaude(m) {
    const a = m?.claudeAccounts;
    if (!a) return null;
    return a.profiles.find((x) => x.id !== a.active && !(x.limitedUntil > Date.now()) && !claudeLoginPending(x)) ?? null;
  }

  /** Awen 在用的那家用完了：输入框上方的一条提示 */
  function supBanner() {
    const m = supMachine();
    const p = provOf(supModel());
    const w = tightest(provData(m, p), mpResolveSafe(supModel()));
    if (!m || !w || w.percent < 100) return '';
    if (w.codex) return `<div class="aq-banner" role="status"><span class="aq-banner-t">GPT ${esc(wname(w))}订阅用完 · ${esc(creditText(w))}</span>${w.credits?.state === 'available' ? '' : '<button type="button" class="aq-btn ghost" data-aq-model>换模型</button>'}</div>`;
    const acct = p === 'claude' ? m.claudeAccounts?.profiles.find((x) => x.id === m.claudeAccounts.active)?.label : '';
    const spare = p === 'claude' && m.online ? spareClaude(m) : null;
    return `<div class="aq-banner" role="status"><span class="aq-banner-t">${esc(PN[p])}${acct ? ' ' + esc(acct) : ''} ${esc(wname(w))}额度用完${w.resetsAt ? `，${esc(clock(w.resetsAt))} 恢复` : ''}</span>
      ${spare ? `<button type="button" class="aq-btn" data-aq-acct="${esc(spare.id)}" data-machine="${esc(m.id)}">换 ${esc(spare.label)}</button>` : ''}
      <button type="button" class="aq-btn ghost" data-aq-model>换模型</button></div>`;
  }

  /** 刷新页面上所有圆环、提示（数据变了时 app.js 调） */
  function sync() {
    for (const el of document.querySelectorAll('[data-aq-sup]')) {
      const h = supChip();
      if (el.__h !== h) el.innerHTML = el.__h = h;
    }
    for (const el of document.querySelectorAll('[data-aq-banner]')) {
      const h = supBanner();
      if (el.__h !== h) (el.innerHTML = el.__h = h), (el.hidden = !h);
    }
    if (open.el?.isConnected) open.render?.();
  }

  // ---------------- 浮层 ----------------

  const open = { el: null, render: null };

  function close() {
    const el = open.el;
    open.el = open.render = null;
    if (!el) return;
    if (el.tagName === 'DIALOG') {
      el.classList.add('closing');
      setTimeout(() => el.close(), 160);
    } else el.remove();
    document.removeEventListener('pointerdown', outside, true);
    document.removeEventListener('keydown', onKey, true);
  }
  function outside(e) {
    if (open.el && !open.el.contains(e.target) && !e.target.closest?.('[data-aq-open]')) close();
  }
  function onKey(e) {
    if (e.key === 'Escape') close();
  }

  function accountsHtml(m) {
    const a = m.claudeAccounts;
    if (!a?.profiles?.length) return '';
    const plan = m.usage?.plan ? m.usage.plan[0].toUpperCase() + m.usage.plan.slice(1) : '';
    if (a.profiles.length === 1) {
      const x = a.profiles[0];
      return `<div class="aq-acct1"><b>${esc(x.label)}</b>${plan ? `<span class="aq-plan">${esc(plan)}</span>` : ''}${claudeLoginPending(x) ? `<span class="aq-st">${esc(claudeLoginText(x) || '')}</span>` : ''}</div>`;
    }
    return `<div class="aq-sub">新开的会话默认用哪个账号</div>` + a.profiles.map((x) => {
      const on = x.id === a.active;
      const limited = x.limitedUntil > Date.now();
      const pending = claudeLoginPending(x);
      const st = pending ? claudeLoginText(x) || '未登录' : limited ? `用完 · ${clock(x.limitedUntil)} 恢复` : on ? '在用' : '';
      const dis = !m.online || pending || on;
      return `<button type="button" class="aq-acct${on ? ' on' : ''}" data-aq-acct="${esc(x.id)}" data-machine="${esc(m.id)}"${dis ? ' disabled' : ''}><span class="aq-radio"></span><b>${esc(x.label)}</b>${on && plan ? `<span class="aq-plan">${esc(plan)}</span>` : ''}<span class="aq-st${limited ? ' out' : ''}">${esc(st)}</span></button>`;
    }).join('');
  }

  function panelHtml(st) {
    const m = S.machines.find((x) => x.id === st.machineId);
    if (!m) return '<div class="aq-empty">没有这台电脑</div>';
    const has = PROVS.filter((p) => provData(m, p) || p === st.cur);
    const seg = has.map((p) => {
      const w = tightest(provData(m, p), p === st.cur ? st.model : undefined);
      return `<button type="button" class="aq-tab${p === st.prov ? ' on' : ''}" data-aq-tab="${p}"><i class="aq-dot aq-${p}"></i>${PN[p]}${w ? `<span class="aq-mini aq-${lv(w.percent)}">${w.codex ? `剩${100 - w.percent}%` : `${w.percent}%`}</span>` : ''}</button>`;
    }).join('');
    const d = provData(m, st.prov);
    const ctx = st.ctx
      ? `<div class="aq-ctx"><div class="aq-wrow"><span class="aq-lab">上下文</span>${bar(st.ctx.percent)}<span class="aq-pct aq-${lv(st.ctx.percent)}">${st.ctx.percent}%</span><span class="aq-reset">已用 ${fmtTokens(st.ctx.tokens)} / ${fmtTokens(st.ctx.max)} tokens${st.ctx.percent >= 80 ? '，快满了会自动压缩早期对话' : ''}</span></div></div>`
      : '';
    let body = '';
    if (st.prov === 'claude') body += accountsHtml(m);
    else if (d?.plan || d?.codex) body += `<div class="aq-acct1"><b>${st.prov === 'openai' ? 'ChatGPT 订阅' : 'Google'}</b><span class="aq-plan">${esc(d.plan || '')}</span></div>`;
    if (d?.windows?.length) {
      body += `<div class="aq-rows">${d.windows.map((w) => `<div class="aq-wrow${w.mono ? ' mono' : ''}"><span class="aq-lab"${w.mono ? ` title="${esc(w.label)}"` : ''}>${w.mono ? `<code>${esc(w.label)}</code>` : esc(wname(w))}</span>${bar(w.percent)}<span class="aq-pct aq-${lv(w.percent)}">${d.codex ? `剩 ${100 - w.percent}%` : w.percent >= 100 ? '用完' : `已用 ${w.percent}%`}</span>${w.resetsAt ? `<span class="aq-reset">${esc(resetText(w))}</span>` : ''}</div>`).join('')}</div>`;
    } else {
      body += `<div class="aq-empty">${
        d?.error ? esc(`查不到额度：${d.error}`)
          : !m.online ? '电脑离线，查不到'
          : st.prov === 'claude' ? '还没查到（电脑端要更新，或者是 API Key 登录）'
          : st.prov === 'openai' ? '还没查到（要用 ChatGPT 账号登录 Codex，电脑端也要是新版；API Key 没有额度窗口）'
          : '还没查到（要用 Google 账号登录 Antigravity CLI）'
      }</div>`;
    }
    if (st.prov === 'openai') {
      const w = tightest(d, st.cur === st.prov ? st.model : undefined);
      body += `<div class="aq-acct1">${esc(creditText(w))}</div>`;
    }
    const at = d?.at ? `${timeAgo(d.at)}更新` : '';
    const who = st.cur && st.model ? `<small>${esc(st.who || '在用')} <code>${esc(st.modelLabel || st.model)}</code></small>` : '';
    return `<div class="aq-h"><b>额度</b>${who}</div>${ctx}<div class="aq-seg" role="tablist">${seg}</div>${body}
      <div class="aq-foot"><span>${esc([m.name, at].filter(Boolean).join(' · '))}</span><span class="aq-sp"></span><a class="aq-link" href="#/settings/models" data-aq-close>管理账号 ›</a></div>`;
  }

  /**
   * 打开额度浮层。machineId：哪台电脑；prov：默认停在哪家（也是“在用”的那家）；model：在用的型号；
   * ctx：会话的上下文用量；anchor：电脑上浮层贴着它（一般是圆环）；who：标题旁“Awen 用 / 这件事用”。
   */
  function show({ machineId, prov, model, modelLabel, ctx, anchor, who } = {}) {
    close();
    const m = S.machines.find((x) => x.id === machineId);
    const cur = prov || (model ? provOf(model) : undefined);
    const st = { machineId, prov: cur || PROVS.find((p) => provData(m, p)) || 'claude', cur, model, modelLabel, ctx, who };
    const desk = typeof isDesk === 'function' && isDesk() && anchor;
    let el;
    if (desk) {
      el = document.createElement('div');
      el.className = 'aq-pop';
      el.setAttribute('role', 'dialog');
      el.setAttribute('aria-label', '额度');
      document.body.append(el);
    } else {
      el = document.createElement('dialog');
      el.className = 'sheet aq-sheet';
      el.innerHTML = '<div class="sheet-in"><div class="aq-panel"></div></div>';
      document.body.append(el);
      el.addEventListener('close', () => el.remove());
      el.addEventListener('click', (e) => e.target === el && close());
    }
    const box = desk ? el : el.querySelector('.aq-panel');
    open.el = el;
    open.render = () => {
      box.innerHTML = panelHtml(st);
      if (desk) place(el, anchor);
    };
    box.addEventListener('click', (e) => {
      const t = e.target.closest('[data-aq-tab]');
      if (t) {
        st.prov = t.dataset.aqTab;
        return open.render();
      }
      if (e.target.closest('[data-aq-close]')) close();
    });
    open.render();
    if (desk) {
      document.addEventListener('pointerdown', outside, true);
      document.addEventListener('keydown', onKey, true);
    } else el.showModal();
  }

  /** 电脑上：贴在圆环上方，右边对齐，放不下就放下面 */
  function place(el, anchor) {
    if (!anchor.isConnected) return close();
    const r = anchor.getBoundingClientRect();
    const w = el.offsetWidth;
    const h = el.offsetHeight;
    const left = Math.max(8, Math.min(window.innerWidth - w - 8, r.right - w));
    const top = r.top - h - 8 >= 8 ? r.top - h - 8 : Math.min(window.innerHeight - h - 8, r.bottom + 8);
    el.style.left = `${left}px`;
    el.style.top = `${Math.max(8, top)}px`;
  }

  async function selectAccount(machineId, accountId) {
    const m = S.machines.find((x) => x.id === machineId);
    const p = m?.claudeAccounts?.profiles.find((x) => x.id === accountId);
    try {
      await request({ t: 'select_claude_account', machineId, accountId });
      toast(`新开的会话默认用「${p?.label ?? accountId}」`);
    } catch (err) {
      toast(err.message, 'err');
    }
  }

  // 点圆环、点账号、点“换模型”：自己接，不经过 app.js 的 data-action
  document.addEventListener('click', (e) => {
    const t = e.target.closest?.('[data-aq-open],[data-aq-acct],[data-aq-model]');
    if (!t || t.disabled) return;
    e.preventDefault();
    e.stopPropagation();
    if (t.hasAttribute('data-aq-acct')) return void selectAccount(t.dataset.machine, t.dataset.aqAcct);
    if (t.hasAttribute('data-aq-model')) return typeof pickSupModel === 'function' && pickSupModel();
    if (open.el && open.anchor === t) return close();
    const sup = t.closest('[data-aq-sup]');
    show({ machineId: t.dataset.machine, prov: t.dataset.prov, model: t.dataset.model || (sup ? mpResolveSafe(supModel()) : undefined), modelLabel: sup && typeof supModelName === 'function' ? supModelName(S.supervisor?.settings?.model) : undefined, anchor: t, who: sup ? 'Awen 用' : '' });
    open.anchor = t;
  }, true);
  window.addEventListener('hashchange', close);
  window.addEventListener('resize', () => open.el?.classList.contains('aq-pop') && close());

  window.AwenQuota = { chip, supChip, supBanner, sync, show, close, provData, tightest, provOf, lv };
})();
