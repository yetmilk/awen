// 聊天式报到里的“接一家模型”卡（用户 12-20 选的方案 A，交互稿 docs/mockups/onboard-models-mobile.html，清单 docs/onboard-models-plan.md 第二节第 7 条）。
// 电脑接上了、但自己一家模型都没接、也没人共享时，relay 发的“接上了”那条带 firstRun.models（relay/src/firstrun.ts），这里画卡：
//   Claude / ChatGPT·Codex / Gemini 三家平级 + “都没有？找人共享给你”。
//   ChatGPT、Gemini 点“接入”就在卡里展开，直接用设置页同一套面板和动作（connect.js 的 cnSub、gemini.js 的 gmPanel，data-action 照旧走 SETTINGS_UI_ACTIONS），不另写一份；
//   Claude 订阅登录要在电脑浏览器里点，给去电脑的说明 + 设置页链接。
// 数据：connect.js 的 cnLoad（connect_get）放进 CN.data；卡在屏幕上时定时刷新，接好一家卡片顶上变“✓ 接好了”。
// onboard.js 的 html() 调 AwenOnboardModels.html()。用到的全局：S、esc、toast、copyText、CN、cnLoad、cnSub、gmPanel。
(() => {
  const OM = { open: '', last: 0 };

  /** 接模型用哪台电脑：在线、电脑端能在手机上接的优先 */
  function machine() {
    const ms = CN.data?.machines ?? [];
    return ms.find((m) => m.online && m.supported) ?? ms.find((m) => m.online) ?? ms[0];
  }
  const ready = (m) => (m?.providers ?? []).filter((p) => p.ready);
  const short = { claude: 'Claude', openai: 'ChatGPT', google: 'Gemini' };

  function row(id, title, sub, btn) {
    return `<div class="om-row"><i class="rt-dot rt-${id === 'claude' ? 'claude' : id === 'openai' ? 'openai' : 'google'}"></i><div class="om-main"><b>${title}</b><span class="muted small">${sub}</span></div>${btn}</div>`;
  }

  function inner() {
    if (!CN.data) return `<b class="fr-pair-t">接一家模型</b><p class="muted small">${CN.err ? `读不到电脑的状态：${esc(CN.err)}` : '正在读电脑的状态…'}</p>`;
    const m = machine();
    if (!m) return `<b class="fr-pair-t">接一家模型</b><p class="muted small">先把电脑接进来。</p>`;
    const ok = ready(m);
    if (ok.length)
      return `<div class="fr-pair-ok"><b>✓ ${esc(ok.map((p) => short[p.id] ?? p.label).join('、'))} 接好了</b><span class="muted small">现在就能开工了，跟我说要做什么就行。以后在「设置 › AI 模型」里还能再接别家。</span></div>`;
    const mid = esc(m.id);
    const st = m.state ?? { codex: { installed: false }, chatgpt: false };
    const busy = CN.busy?.[m.id] || st.busy;
    const off = !m.online ? ' disabled' : '';
    const tog = (k, label) => `<button type="button" class="small-btn${OM.open === k ? ' ghost' : ''}" data-om="open" data-v="${k}"${off}>${OM.open === k ? '收起' : label}</button>`;
    const gst = st.gemini;
    const parts = [
      row('claude', 'Claude', '订阅要在电脑上用浏览器登录 claude.ai（电脑上的 Awen 窗口 › 模型），或者填 API Key', `<a class="small-btn ghost" href="#/settings/models/${encodeURIComponent(m.id)}">去设置</a>`),
      row('openai', 'ChatGPT · Codex', st.codex.installed ? 'Codex 已装好，手机上填个验证码就能登录完' : '电脑会先自己装 Codex（约 1 分钟），手机上就能登录完', m.supported ? tog('openai', '登录') : ''),
      OM.open === 'openai' && m.supported ? `<div class="cn-panel om-panel">${cnSub(m, st, busy)}${st.test ? `<p class="cn-test ${st.test.ok ? 'ok' : 'bad'}">${st.test.ok ? '✓' : '✗'} ${esc(st.test.message)}</p>` : ''}</div>` : '',
      gst ? row('google', 'Gemini', gst.installed ? 'Antigravity CLI 已装好，登录 Google 后把授权码贴回来' : '电脑先装 Antigravity CLI（约 1 分钟），再登 Google 贴授权码', tog('google', '登录')) : '',
      OM.open === 'google' && gst ? gmPanel(m, gst).replace('class="cn-panel"', 'class="cn-panel om-panel"') : '',
      `<div class="om-row"><i class="om-share" aria-hidden="true">🤝</i><div class="om-main"><b>都没有？找人共享给你</b><span class="muted small">把用户名 <b>${esc(S.me?.username ?? '')}</b> 发给有会员的人，让他在「设置 › 跨账号协作」授权给你；授权一到我告诉你。</span></div><button type="button" class="small-btn ghost" data-om="copy">复制</button></div>`,
    ];
    const warn = !m.supported ? `<p class="rt-warn">这台电脑的电脑端是旧版，不能在手机上接 ChatGPT / Gemini：先在 <a href="#/settings/m/${mid}">设置 → 电脑 → ${esc(m.name)}</a> 里更新。</p>` : !m.online ? '<p class="hint">电脑离线：开机、电脑端连上后才能接。</p>' : '';
    return `<b class="fr-pair-t">接一家模型 <span class="muted small">· ${esc(m.name)}</span></b>${warn}${parts.join('')}<p class="muted small">三家接任一家就行，有几家接几家：一家额度用完会换另一家。也可以先不接，以后在 <a class="link" href="#/settings/models">设置 › AI 模型</a> 里接。</p>`;
  }

  function html() {
    setTimeout(() => load(), 0);
    return `<div class="fr-pair om-card" data-om-card>${inner()}</div>`;
  }

  function load() {
    if (Date.now() - OM.last < 1500) return;
    OM.last = Date.now();
    cnLoad(true);
  }

  /** 重画（正在贴的授权码不能被冲掉） */
  function repaint() {
    for (const el of document.querySelectorAll('[data-om-card]')) {
      const drafts = {};
      for (const i of el.querySelectorAll('[data-cn-key]')) drafts[i.dataset.cnKey] = i.value;
      const focus = document.activeElement?.dataset?.cnKey;
      const h = inner();
      if (el.__html === h) continue;
      el.__html = h;
      el.innerHTML = h;
      el.classList.toggle('ok', ready(machine()).length > 0);
      for (const i of el.querySelectorAll('[data-cn-key]')) {
        i.value = drafts[i.dataset.cnKey] ?? '';
        if (focus === i.dataset.cnKey) i.focus();
      }
    }
  }

  // 卡在屏幕上：安装 / 登录进行中每 2 秒刷新，平时每 10 秒（接好了一家就变“✓ 接好了”）
  setInterval(() => {
    if (!document.querySelector('[data-om-card]')) return;
    const m = machine();
    const active = m?.state && (m.state.codex?.installing || m.state.busy || ['starting', 'code'].includes(m.state.login?.phase) || (typeof gmActive === 'function' && gmActive(m)));
    if (active || Date.now() % 10_000 < 2_000) load();
    repaint();
  }, 2000);

  document.addEventListener('click', (e) => {
    const t = e.target.closest('[data-om]');
    if (!t) return;
    e.preventDefault();
    if (t.dataset.om === 'copy') return copyText(S.me?.username ?? '');
    if (t.dataset.om === 'open') {
      OM.open = OM.open === t.dataset.v ? '' : t.dataset.v;
      return repaint();
    }
  });

  window.AwenOnboardModels = { html, repaint };
})();
