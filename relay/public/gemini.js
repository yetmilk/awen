'use strict';

// ============ 设置 → AI 模型 → 模型账号和额度 → 某台电脑：Gemini（Google） ============
// 用户 12-19 选的方案 1（交互稿 docs/mockups/gemini-executor-desktop.html）：照 ChatGPT 那一节加一节，
// 装 Antigravity CLI（agy，Google 的命令行；2026-12 起个人账号不能再用 Gemini CLI）→ 用 Google 账号登录（手机打开网址登录，把页面上的授权码贴回来）→ 登录后按型号显示额度。
// 数据：connect_get 的 machines[].state.gemini（电脑上报，shared/gemini.ts）和 providers 里 google 那家的 quota。
// 本文件在 connect.js 之后加载；用到的 CN、cnAct、cnSteps、cnLists、setHeading、esc、toast、setConfirm 都是全局的。

const GM = { open: {} };

/** 几点重置：今天的只写时间，别的写月日 */
function gmWhen(t) {
  if (!t) return '';
  const d = new Date(t);
  const hm = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
  const now = new Date();
  const day = (x) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const diff = Math.round((day(d) - day(now)) / 86_400_000);
  return diff === 0 ? `今天 ${hm}` : diff === 1 ? `明天 ${hm}` : `${d.getMonth() + 1}-${d.getDate()} ${hm}`;
}

/** 额度：一个型号一行（原始型号 ID、剩余比例、几点重置） */
function gmQuota(p) {
  const q = p?.quota;
  if (!q) return '';
  const at = q.at ? `${gmWhen(q.at).replace(/^今天 /, '')} 查的` : '';
  if (q.error && !q.buckets?.length) return `<p class="hint gm-qerr">额度：${esc(q.error)}（不影响用）</p>`;
  const rows = (q.buckets ?? [])
    .map((b) => {
      const pct = Math.round(b.remaining * 100);
      const cls = pct <= 0 ? ' out' : pct < 25 ? ' low' : '';
      return `<div class="gm-q"><code>${esc(b.model)}</code><span class="gm-bar${cls}"><i style="width:${pct}%"></i></span><span class="gm-pct">剩 ${pct}%</span><small>${b.resetsAt ? esc(gmWhen(b.resetsAt)) + ' 重置' : ''}</small></div>`;
    })
    .join('');
  return rows ? `<div class="gm-quota"><div class="gm-qh">额度<small>${esc(at)}</small></div>${rows}<p class="hint">额度来自电脑上 Antigravity CLI 的 agy usage；查不到时这里会写“查不到额度”，不影响用。</p></div>` : '';
}

/** Gemini 那一节（标题 + 卡片）；电脑端是旧版时提示更新 */
function gmSection(m) {
  if (!m.supported) return '';
  const st = m.state?.gemini;
  const head = setHeading('Gemini（Google）', 'machine');
  if (!st) return head + `<div class="card cn-card"><p class="rt-warn">这台电脑的电脑端还不能接 Gemini：先在 <a href="#/settings/m/${encodeURIComponent(m.id)}">设置 → 电脑 → ${esc(m.name)}</a> 里更新。</p></div>`;
  const p = m.providers.find((x) => x.id === 'google');
  const open = !!GM.open[m.id];
  const sub = st.loggedIn ? [st.account ? `${st.account} 已登录` : 'Google 账号已登录', p?.quota?.tier].filter(Boolean).join(' · ') : st.login && st.login.phase !== 'failed' ? '正在登录…' : '还没接入：接入后开事项时可以选 Gemini 的型号';
  const row = `<div class="cn-row"><i class="rt-dot rt-google"></i><div class="row-main"><div class="sg-title">Gemini${p?.quota?.tier ? ` <span class="rt-tag gm-tier">${esc(p.quota.tier)}</span>` : ''}</div><div class="sg-sub">${esc(sub)}</div>${cnLists(p)}</div>
    <button type="button" class="small-btn${st.loggedIn ? ' ghost' : ''}" data-action="gm-open" data-m="${esc(m.id)}" aria-expanded="${open}"${m.online ? '' : ' disabled'}>${open ? '收起' : st.loggedIn ? '管理' : '接入'}</button></div>`;
  const quota = st.loggedIn ? gmQuota(p) : '';
  const mh = `<div class="cn-h"><span class="online-dot${m.online ? ' on' : ''}"></span><b>${esc(m.name)}</b><small>${netStateLabel(m)}</small></div>`;
  return head + `<div class="card cn-card gm-card" data-gm-m="${esc(m.id)}">${mh}${row}${quota}${open || (st.login && st.login.phase !== 'done') ? gmPanel(m, st) : ''}${m.online ? '' : '<p class="hint">电脑离线：开机、电脑端连上后才能接入。</p>'}</div>`;
}

function gmPanel(m, st) {
  const mid = esc(m.id);
  const busy = CN.busy[m.id] || st.busy;
  const dis = busy ? ' disabled' : '';
  const ver = st.version ? `<p class="hint">Antigravity CLI（agy）${esc(st.version)} 已装在这台电脑上</p>` : '';
  let body;
  if (!st.installed)
    body = `${cnSteps(['Gemini 要用 Google 的 Antigravity CLI（命令 agy）。先在这台电脑上装好它：点下面的按钮，电脑会自己装（约 1 分钟）。装了 Google 的 Gemini 桌面 App 的 Mac 已经自带，不用再装。', '装好后点“用 Google 账号登录”，在手机上就能登录完。'])}
      ${st.error ? `<p class="rt-warn">没装上：${esc(st.error)}</p>` : ''}
      <div class="rt-acts"><button type="button" class="small-btn" data-action="gm-do" data-m="${mid}" data-a="gemini_install"${st.installing ? ' disabled' : dis}>${st.installing ? '⏳ 正在电脑上安装 Antigravity CLI…' : '在电脑上安装 Antigravity CLI'}</button></div>`;
  else if (st.loggedIn && (!st.login || st.login.phase === 'done'))
    body = `<p class="cn-ok">✓ 已用 Google 账号登录。开事项选 Gemini 的型号时，在这台电脑上用 Antigravity CLI 干活，走你的订阅额度。Gemini 4 的 Carbon、Neon 要 Google AI Pro / Ultra 订阅。</p>${ver}
      <div class="rt-acts"><button type="button" class="small-btn ghost" data-action="gm-do" data-m="${mid}" data-a="gemini_refresh"${dis}>刷新型号和额度</button><button type="button" class="small-btn rt-danger" data-action="gm-logout" data-m="${mid}"${dis}>退出登录</button></div>`;
  else {
    const lg = st.login;
    if (lg?.phase === 'starting') body = `<p class="cn-ok">⏳ 正在电脑上启动登录，几秒后出现登录网址…</p><div class="rt-acts"><button type="button" class="small-btn ghost" data-action="gm-do" data-m="${mid}" data-a="gemini_login_cancel">取消</button></div>`;
    else if (lg?.phase === 'url' || lg?.phase === 'checking') {
      const left = lg.expiresAt ? Math.max(0, Math.round((lg.expiresAt - Date.now()) / 60000)) : 0;
      const checking = lg.phase === 'checking';
      body = `${cnSteps([
        `打开登录页 <button type="button" class="small-btn ghost" data-action="gm-copy" data-v="${esc(lg.url ?? '')}">复制网址</button>`,
        '用<b>开了 Google AI Pro / Ultra 的那个 Google 账号</b>登录（手机上就行）',
        '登录完页面会给一串授权码，复制下来贴到这里：',
      ])}
        <div class="cn-keyin"><input data-cn-key="gm:${mid}" placeholder="4/0A…（授权码，或登录完的整个网址）" autocomplete="off" autocapitalize="off" spellcheck="false" aria-label="Google 授权码"${checking ? ' disabled' : ''}><button type="button" class="small-btn" data-action="gm-code" data-m="${mid}"${checking ? ' disabled' : dis}>${checking ? '⏳ 正在登录…' : '我贴好了'}</button></div>
        <p class="hint">${left ? `约 ${left} 分钟内有效，过期重新点登录。` : ''}授权码只用这一次，别发给别人。登录凭据只存在这台电脑上。</p>
        <div class="rt-acts"><a class="small-btn" href="${esc(lg.url ?? '')}" target="_blank" rel="noopener noreferrer">打开登录页</a><button type="button" class="small-btn ghost" data-action="gm-do" data-m="${mid}" data-a="gemini_login_cancel">取消</button></div>`;
    } else {
      const fail = lg?.phase === 'failed' ? `<p class="rt-warn">登录没成功：${esc(lg.error ?? '')}</p>` : '';
      body = `${fail}${cnSteps(['点“用 Google 账号登录”：电脑上会启动 Antigravity CLI 登录，这里出现一个登录网址。', '在手机浏览器里打开、用 Google 账号登录，把页面上的授权码复制回来。', '贴到这里，几秒内显示“已登录”。'])}${ver}
        <div class="rt-acts"><button type="button" class="small-btn" data-action="gm-do" data-m="${mid}" data-a="gemini_login_start"${dis}>${fail ? '重新登录' : '用 Google 账号登录'}</button></div>`;
    }
  }
  return `<div class="cn-panel">${body}${busy ? `<p class="hint">${esc(busy)}…</p>` : ''}</div>`;
}

/** 有正在进行的安装 / 登录：设置页要勤刷新 */
const gmActive = (m) => !!(m.state?.gemini && (m.state.gemini.installing || m.state.gemini.busy || ['starting', 'url', 'checking'].includes(m.state.gemini.login?.phase)));

Object.assign(SETTINGS_UI_ACTIONS, {
  'gm-open': (el) => {
    GM.open[el.dataset.m] = !GM.open[el.dataset.m];
    cnPaint();
    if (GM.open[el.dataset.m]) navGrow(document.querySelector(`[data-gm-m="${CSS.escape(el.dataset.m)}"] .cn-panel`)); // 展开有过渡（navanim.js）
  },
  'gm-do': (el) => {
    const a = el.dataset.a;
    const ok = { gemini_install: '电脑开始安装 Antigravity CLI，装好会自动显示', gemini_refresh: '已刷新', gemini_login_cancel: '已取消登录' }[a];
    cnAct(el.dataset.m, a, {}, ok).catch(() => {});
  },
  'gm-copy': (el) => {
    const v = el.dataset.v;
    (navigator.clipboard?.writeText(v) ?? Promise.reject()).then(
      () => toast('登录网址已复制'),
      () => toast('复制不了：点“打开登录页”'),
    );
  },
  'gm-code': async (el) => {
    const mid = el.dataset.m;
    const input = document.querySelector(`[data-cn-key="gm:${CSS.escape(mid)}"]`);
    const code = (input?.value ?? '').trim();
    if (!/^[\w\-/.~]{10,300}$/.test(code) && !/^https:\/\/antigravity\.google\/oauth-callback\?\S{10,2000}$/.test(code)) return toast('这不像 Google 给的授权码：把页面上那串完整复制过来', 'err');
    try {
      await cnAct(mid, 'gemini_login_code', { enc: code }, '授权码已交给电脑，正在登录…');
      if (input) input.value = '';
    } catch {
      /* 已提示 */
    }
  },
  'gm-logout': (el) => setConfirm('退出 Gemini 登录？', '退出登录', '这台电脑上交给 Gemini 型号的事项要重新登录后才能跑。', () => cnAct(el.dataset.m, 'gemini_logout', {}, '已退出登录').catch(() => {})),
});
