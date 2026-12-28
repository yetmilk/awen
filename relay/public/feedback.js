'use strict';

// ============ 设置 → 更新与反馈 → 反馈问题（#/settings/feedback） ============
// Awen 本身出了毛病（不是用户项目的问题）时告诉 Awen 的开发者。三步：写一句话 →【看看要发的内容】服务器脱敏后返回将发送的全部内容 →
// 用户看过点【发送】才发出去（拿到编号）。交互稿预览器判定“预览器出错”时的【反馈给 Awen】也走这里（feedbackOpen 带上报错）。
// 数据走 WebSocket：feedback_draft / feedback_send / feedback_list（relay/src/feedbackhub.ts）。
// 本文件在 settings.js 之后、app.js 之前加载；用到的 S、$、esc、request、toast、route、renderSettings、setRow… 都是全局的。

const FB = { list: null, loading: false, err: '', where: 'other', summary: '', error: '', draft: null, busy: false, sent: null, tries: 0 };
const FB_WHERES = [
  ['secretary', 'Awen'],
  ['lead', '事项'],
  ['worker', '事项处理'],
  ['artifact', '交互稿预览'],
  ['agent', '电脑端'],
  ['app', '手机 App'],
  ['web', '网页'],
  ['other', '其他'],
];

/** 这台设备（App / 桌面版 / 浏览器 + 系统）：只给类型，不给型号以外的东西 */
function fbClient() {
  const ua = navigator.userAgent;
  const os = /iPhone|iPad|iPod/.test(ua) ? 'iOS' : /Android/.test(ua) ? 'Android' : /Mac OS X|Macintosh/.test(ua) ? 'macOS' : /Windows/.test(ua) ? 'Windows' : /Linux/.test(ua) ? 'Linux' : '';
  const app = /ErrandAndroid\/([\d.]+)/.exec(ua);
  if (window.ErrandAndroid?.isApp || app) return `安卓 App${app ? ` ${app[1]}` : ''}`;
  if (window.ErrandIOS?.isApp) return `iPhone App ${window.ErrandIOS.version || ''}`.trim();
  if (window.errandDesktop?.isDesktopApp) return `桌面版${os ? `（${os}）` : ''}`;
  const br = /Edg\//.test(ua) ? 'Edge' : /Firefox\//.test(ua) ? 'Firefox' : /Chrome\//.test(ua) ? 'Chrome' : /Safari\//.test(ua) ? 'Safari' : '浏览器';
  return `网页 ${br}${os ? `（${os}）` : ''}`;
}

function fbLoad(quiet) {
  if (FB.loading) return;
  FB.loading = true;
  request({ t: 'feedback_list' })
    .then((d) => {
      FB.list = d;
      FB.err = '';
      FB.tries = 0;
    })
    .catch((err) => {
      FB.err = err.message;
      if (/未连接/.test(err.message) && FB.tries++ < 15) setTimeout(() => fbLoad(true), 1000);
    })
    .finally(() => {
      FB.loading = false;
      if (!quiet || FB.list) fbPaint();
    });
}

/** 设置首页那一行 */
function feedbackSettingsRow() {
  return setRow('反馈问题', 'Awen 本身出了毛病，告诉 Awen 的开发者', '', '#/settings/feedback');
}

/** 从别处（交互稿预览器）带着内容打开反馈页：先关掉预览器，再跳过去 */
function feedbackOpen(prefill = {}) {
  FB.where = prefill.where || 'other';
  FB.summary = prefill.summary || '';
  FB.error = prefill.error || '';
  FB.draft = null;
  FB.sent = null;
  FB.source = 'viewer';
  const go = () => (location.hash = '#/settings/feedback');
  const cur = window.AwenArtifact?.current?.();
  if (!cur) return go();
  // 预览器关掉时会 history.back()：等它退完再跳，不然跳转被退掉
  let done = false;
  const once = () => {
    if (done) return;
    done = true;
    removeEventListener('popstate', once);
    setTimeout(go, 0);
  };
  addEventListener('popstate', once);
  setTimeout(once, 400);
  cur.close();
}

/** 反馈页（renderSettings 调用；之后的变化只重画 #fb-body，不冲掉正在写的字） */
function settingsFeedback() {
  if (!FB.list && !FB.loading) setTimeout(() => fbLoad(), 0);
  return `<div id="fb-body">${fbBody()}</div>`;
}

function fbPaint() {
  const el = $('#fb-body');
  if (el) el.innerHTML = fbBody();
}

function fbBody() {
  const dest = FB.list?.dest ? `发到哪里：${esc(FB.list.dest)}。` : '';
  const left = FB.list ? Math.max(0, FB.list.perDay - FB.list.sentToday) : null;
  const intro = `<div class="card set-card fb-intro"><p class="small">Awen 本身出了毛病（不是你项目里的问题）可以在这里告诉 Awen 的开发者。发出前你会看到要发送的<b>全部内容</b>，你点【发送】才会发；默认不带你的代码、聊天原文、密钥和本机路径。</p>
    <p class="muted small">${dest}${left != null ? `今天还能发 ${left} 条。` : ''}</p></div>`;
  let main;
  if (FB.sent)
    main = `<div class="card set-card fb-done" role="status"><div class="fb-done-title">✓ 已发出，编号 <code>${esc(FB.sent.code)}</code></div>
      <p class="muted small">之后开发者修好会按编号告诉你。</p>
      <div class="set-actions"><button class="small-btn ghost" data-fb="new">再写一条</button></div></div>`;
  else if (FB.draft)
    main = `<h2>将发送的全部内容</h2><div class="card set-card fb-preview">
      ${FB.draft.dup ? `<p class="warn small">同一个问题今天已经反馈过了（编号 ${esc(FB.draft.code ?? '')}），系统已累加次数，不用再发。</p>` : ''}
      <pre class="fb-text">${esc(FB.draft.text)}</pre>
      <p class="muted small">上面就是发出去的全部内容，已经去掉路径、网址、密钥和你的项目名、电脑名、账号名。</p>
      <div class="set-actions">${FB.draft.dup ? '' : `<button class="small-btn" data-fb="send"${FB.busy ? ' disabled' : ''}>${FB.busy ? '正在发送…' : '发送'}</button>`}<button class="small-btn ghost" data-fb="edit">改一改</button></div></div>`;
  else
    main = `<h2>出了什么毛病</h2><div class="card set-card fb-form">
      <div class="sg-field"><label>出在哪</label><div class="fb-chips" role="radiogroup">${FB_WHERES.map(([k, t]) => `<button type="button" role="radio" aria-checked="${FB.where === k}" class="fb-chip${FB.where === k ? ' on' : ''}" data-fb-where="${k}">${t}</button>`).join('')}</div></div>
      <div class="sg-field"><label for="fb-summary">现象（一两句）</label><textarea id="fb-summary" rows="3" maxlength="300" placeholder="例如：事项做完了，Awen 聊天里没收到结果">${esc(FB.summary)}</textarea></div>
      <details class="fb-err"${FB.error ? ' open' : ''}><summary>报错原文（可选）</summary><textarea id="fb-error" rows="3" maxlength="2000" placeholder="看到的报错文字，没有就不填">${esc(FB.error)}</textarea></details>
      <div class="set-actions"><button class="small-btn" data-fb="preview"${FB.busy ? ' disabled' : ''}>${FB.busy ? '正在整理…' : '看看要发的内容'}</button></div></div>`;
  const items = FB.list?.items?.filter((x) => x.status === 'sent') ?? [];
  const poolBadge = (x) => {
    const st = x.poolStatus || 'open';
    if (st === 'resolved') return '<span class="qf-tag resolved">已修好 · 已回告</span>';
    if (st === 'triaged') {
      // 事项关了就不再显示“处理中”；事项是管理员自己的，点得开
      const [cls, label] = x.waitReply ? ['waiting', x.waitReply === 'fixed' ? '已修好，待回告' : '事项已关，待回告'] : ['triaged', '处理中'];
      const text = `${label}${x.linkedTaskNo ? ` · #${x.linkedTaskNo}` : ''}`;
      return x.linkedTaskId && window.AwenQuickFeedback?.isAdmin() ? `<a class="qf-tag ${cls}" href="#/t/${encodeURIComponent(x.linkedTaskId)}">${text}</a>` : `<span class="qf-tag ${cls}">${text}</span>`;
    }
    return '<span class="qf-tag open">已提交</span>';
  };
  const hist = items.length
    ? `<h2>我发过的</h2><div class="list sg-list">${items
        .map((x) => setRow(
          `<code>${esc(x.code)}</code> ${x.kindText ? `<span class="qf-tag kind">${esc(x.kindText)}</span> ` : ''}${esc(x.whereText)} ${poolBadge(x)}`,
          `${esc(x.summary)}${x.count > 1 ? ` · 出现 ${x.count} 次` : ''}${x.replyNote ? `<div class="fb-reply-note">开发者回告：${esc(x.replyNote)}</div>` : ''}`,
          `<span class="muted small">${esc(timeAgo(x.sentAt ?? x.at))}</span>`,
        ))
        .join('')}</div>`
    : '';
  return `${FB.err && !FB.list ? `<p class="err-text small">${esc(FB.err)}</p>` : ''}${intro}${main}${hist}`;
}

document.addEventListener('input', (e) => {
  if (e.target.id === 'fb-summary') FB.summary = e.target.value;
  else if (e.target.id === 'fb-error') FB.error = e.target.value;
});

document.addEventListener('click', async (e) => {
  const chip = e.target.closest?.('[data-fb-where]');
  if (chip) {
    FB.where = chip.dataset.fbWhere;
    document.querySelectorAll('[data-fb-where]').forEach((b) => {
      const on = b === chip;
      b.classList.toggle('on', on);
      b.setAttribute('aria-checked', String(on));
    });
    return;
  }
  const btn = e.target.closest?.('[data-fb]');
  if (!btn) return;
  e.preventDefault();
  e.stopPropagation();
  const act = btn.dataset.fb;
  if (act === 'preview') {
    if (!FB.summary.trim()) {
      toast('先写一句出了什么毛病', 'err');
      $('#fb-summary')?.focus();
      return;
    }
    FB.busy = true;
    fbPaint();
    try {
      FB.draft = await request({ t: 'feedback_draft', where: FB.where, summary: FB.summary, error: FB.error || undefined, client: fbClient(), source: FB.source === 'viewer' ? 'viewer' : 'user' });
      if (FB.list) Object.assign(FB.list, { dest: FB.draft.dest, perDay: FB.draft.perDay, sentToday: FB.draft.sentToday });
    } catch (err) {
      toast(err.message, 'err');
    } finally {
      FB.busy = false;
      fbPaint();
    }
  } else if (act === 'edit') {
    FB.draft = null;
    fbPaint();
  } else if (act === 'send') {
    if (!FB.draft || FB.busy) return;
    FB.busy = true;
    fbPaint();
    try {
      FB.sent = await request({ t: 'feedback_send', id: FB.draft.id });
      FB.draft = null;
      FB.summary = '';
      FB.error = '';
      FB.source = '';
      toast(`已发出，编号 ${FB.sent.code}`);
      fbLoad(true);
    } catch (err) {
      toast(err.message, 'err');
    } finally {
      FB.busy = false;
      fbPaint();
    }
  } else if (act === 'new') {
    FB.sent = null;
    FB.where = 'other';
    fbPaint();
  }
}, true);
