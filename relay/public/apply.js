'use strict';

// ============ 申请使用（注册方式 A：邀请制 + 申请） ============
// - 登录页：“我有邀请链接”（粘贴 → 注册）；电脑端里还有“用 6 位数接这台电脑”
// - 登录页：底下一行“没有账号？申请使用”（管理员没关时）→ #/apply 填称呼、联系方式、用途 → 提交成功页
// - 设置 → 成员（管理员）：#apply-admin 占位里列出待处理的申请，同意（发注册链接 / 直接开通）或拒绝；开关“登录页显示申请使用”
// 接口见 relay/src/applications.ts。本文件在 app.js 之前加载，用 app.js 的全局（api、toast、copyText、esc、fmtClock、timeAgo、view）。

/** 从邀请链接（https://…/#/invite/<码>）或只有那串码里取出邀请码；认不出返回 ''（同电脑端 local-account-main.js） */
function applyParseInvite(text) {
  const s = String(text || '').trim();
  return s.match(/#\/invite\/([A-Za-z0-9_-]{20,})/)?.[1] ?? (/^[A-Za-z0-9_-]{30,64}$/.test(s) ? s : '');
}

/** 登录页：“我有邀请链接”，点开粘贴 → 转到注册页（app.js 的 renderInvite） */
function applyMountInvite(foot) {
  const box = document.createElement('div');
  box.className = 'inv-entry';
  box.innerHTML = `<button type="button" class="link-btn inv-open" aria-expanded="false">我有邀请链接</button>
    <form class="inv-form" hidden novalidate>
      <input class="inv-in" placeholder="把整条邀请链接粘贴到这里" aria-label="邀请链接" autocomplete="off" autocapitalize="off" spellcheck="false">
      <button type="submit">去注册</button>
      <p class="err-text" role="alert"></p></form>`;
  foot.before(box);
  const [open, form, input, err] = ['.inv-open', '.inv-form', '.inv-in', '.err-text'].map((q) => box.querySelector(q));
  open.onclick = () => {
    form.hidden = !form.hidden;
    open.setAttribute('aria-expanded', String(!form.hidden));
    if (!form.hidden) input.focus();
  };
  form.onsubmit = (e) => {
    e.preventDefault();
    const token = applyParseInvite(input.value);
    if (!token) return void (err.textContent = '认不出这是邀请链接：把管理员发的整条链接粘进来');
    location.hash = `#/invite/${token}`;
  };
}

/** 登录页（只在 Awen 电脑端里、这台电脑还没接上时）：不想在电脑上输密码，就用 6 位数在手机上接 */
async function applyMountCode(foot) {
  const d = window.errandDesktop;
  if (!d?.settingsInfo || !d.openSettings) return;
  const connected = async () => { const { mode } = await d.settingsInfo(''); return !!mode && mode !== 'view'; };
  if (await connected().catch(() => true) || !foot.isConnected) return;
  const p = document.createElement('p');
  p.className = 'apply-foot code-entry';
  p.innerHTML = '手机上已经登录了？<button type="button" class="link-btn">用 6 位数接这台电脑</button>';
  // 旧版电脑端不认 pair：打开它的本机页
  p.querySelector('button').onclick = async () => {
    try {
      if (await connected()) { p.remove(); return toast('这台电脑已经接上了，登录就能用'); } // 刚用 6 位数接完、收起本机页回到这儿
      await d.openSettings('pair').catch(() => d.openSettings('home'));
    } catch (x) { toast(x.message, 'err'); }
  };
  foot.after(p);
}

const APPLY = { open: null, admin: null, result: null, busy: false, direct: '' };

/** 登录页：问一次服务器要不要显示“申请使用”，在 #apply-entry 里画一行 */
function applyMountLogin() {
  const box = document.getElementById('apply-entry');
  if (!box) return;
  applyMountInvite(box);
  void applyMountCode(box);
  const paint = () => {
    const b = document.getElementById('apply-entry');
    if (b) b.innerHTML = APPLY.open ? '没有账号？<a class="link" href="#/apply">申请使用</a>' : '';
  };
  paint();
  fetch('/api/apply').then((r) => r.json()).then((d) => { APPLY.open = !!d.open; paint(); }).catch(() => {});
}

/** 访客的申请页（#/apply，没登录时 app.js 的 render 转到这里） */
function applyRender(view) {
  view.innerHTML = `<div class="login apply-page">
    <div class="login-mark"><img class="brand-ic" src="/icon.svg" alt=""></div>
    <h1 class="apply-h">申请使用 Awen</h1>
    <p class="muted small">Awen 现在是邀请制：管理员同意后，会把注册链接发给你。</p>
    <form id="apply-form" class="apply-form" novalidate>
      <label class="apply-lab" for="ap-name">怎么称呼你</label>
      <input id="ap-name" maxlength="40" autocomplete="name" required>
      <label class="apply-lab" for="ap-contact">怎么联系你（微信 / 邮箱 / 手机，选一个）</label>
      <input id="ap-contact" maxlength="80" required>
      <label class="apply-lab" for="ap-purpose">想用 Awen 做什么（可不填）</label>
      <textarea id="ap-purpose" maxlength="300" rows="3"></textarea>
      <input id="ap-website" class="apply-hp" tabindex="-1" autocomplete="off" aria-hidden="true" placeholder="网址">
      <button type="submit">提交申请</button>
      <p id="apply-err" class="err-text" role="alert"></p>
      <span class="muted small">提交的信息只有管理员看得到。</span>
    </form>
    <p class="apply-foot"><a class="link" href="#/">‹ 回到登录</a></p></div>`;
  const f = document.getElementById('apply-form');
  f.onsubmit = async (e) => {
    e.preventDefault();
    const v = (id) => document.getElementById(id).value;
    const err = document.getElementById('apply-err');
    if (!v('ap-name').trim()) return void (err.textContent = '请填写怎么称呼你');
    if (v('ap-contact').trim().length < 3) return void (err.textContent = '请填写联系方式，管理员要靠它把注册链接发给你');
    const btn = f.querySelector('button[type=submit]');
    btn.disabled = true;
    try {
      const r = await fetch('/api/apply', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ name: v('ap-name'), contact: v('ap-contact'), purpose: v('ap-purpose'), website: v('ap-website') }),
      });
      const d = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(d.error || r.statusText);
      applyDone(view, v('ap-contact').trim());
    } catch (x) {
      err.textContent = x.message;
      btn.disabled = false;
    }
  };
}

function applyDone(view, contact) {
  view.innerHTML = `<div class="login apply-page">
    <div class="apply-big">✉️</div><h1 class="apply-h">申请已提交</h1>
    <p class="muted">管理员同意后，会通过 <b>${esc(contact)}</b> 把注册链接发给你，链接 7 天内有效。</p>
    <p class="apply-note small">一般一天内会处理。等不及可以直接联系管理员。</p>
    <p class="apply-foot"><a class="link" href="#/">‹ 回到登录</a></p></div>`;
}

// ---------------- 管理员：设置 → 成员 ----------------

async function applyLoad() {
  try {
    APPLY.admin = await api('/api/admin/applications');
  } catch (err) {
    APPLY.admin = { error: err.message, items: [] };
  }
  applyPaintAdmin();
}

function applyPaintAdmin() {
  const box = document.getElementById('apply-admin');
  if (!box) return;
  const d = APPLY.admin;
  if (!d) { box.innerHTML = ''; return; }
  const typing = document.getElementById('apply-uname')?.value ?? null; // 重画别冲掉正在输入的用户名
  const histOpen = !!box.querySelector('.apply-hist[open]');
  const pending = d.items.filter((a) => a.status === 'pending');
  const done = d.items.filter((a) => a.status !== 'pending').slice(0, 5);
  const res = APPLY.result;
  const resHtml = !res ? '' : res.url
    ? `<div class="apply-ok"><b>已同意「${esc(res.name)}」的申请</b>，注册链接（7 天内有效，只能用一次）：
        <pre class="cfg">${esc(res.url)}</pre>
        <p class="muted small">发到对方留的联系方式：<b>${esc(res.contact)}</b>。对方注册后会出现在下面的成员里。</p>
        <div class="set-actions"><button type="button" class="small-btn" data-apply-act="copy" data-text="${esc(res.url)}">复制链接</button><button type="button" class="small-btn ghost" data-apply-act="close-res">收起</button></div></div>`
    : `<div class="apply-ok"><b>已为「${esc(res.name)}」开通账号</b>（只显示这一次）：
        <pre class="cfg">用户名：${esc(res.username)}\n初始密码：${esc(res.password)}</pre>
        <p class="muted small">发到对方留的联系方式：<b>${esc(res.contact)}</b>。对方登录后可在“设置 → 登录与安全”改密码。</p>
        <div class="set-actions"><button type="button" class="small-btn" data-apply-act="copy" data-text="${esc(`Awen 账号已开通：${location.origin}\n用户名：${res.username}\n初始密码：${res.password}`)}">复制账号和密码</button><button type="button" class="small-btn ghost" data-apply-act="close-res">收起</button></div></div>`;
  const item = (a) => {
    const direct = APPLY.direct === a.id;
    return `<div class="apply-req" data-id="${esc(a.id)}">
      <div class="apply-who"><b>${esc(a.name)}</b><span class="muted small">${timeAgo(a.createdAt)}</span></div>
      <p class="small">联系：${esc(a.contact)}</p>
      <p class="muted small apply-purpose">${a.purpose ? esc(a.purpose) : '（没填用途）'}</p>
      ${direct
        ? `<form class="apply-direct" data-apply-form="direct" data-id="${esc(a.id)}">
            <input id="apply-uname" maxlength="32" placeholder="给对方的用户名（2~32 个字）" autocapitalize="off" required>
            <button type="submit" class="small-btn"${APPLY.busy ? ' disabled' : ''}>开通</button>
            <button type="button" class="small-btn ghost" data-apply-act="direct-cancel">取消</button></form>`
        : `<div class="set-actions apply-acts">
            <button type="button" class="small-btn" data-apply-act="link" data-id="${esc(a.id)}"${APPLY.busy ? ' disabled' : ''}>同意并生成注册链接</button>
            <button type="button" class="small-btn ghost" data-apply-act="direct" data-id="${esc(a.id)}">直接开通账号</button>
            <button type="button" class="small-btn ghost apply-no" data-apply-act="reject" data-id="${esc(a.id)}" data-name="${esc(a.name)}">拒绝</button></div>`}
    </div>`;
  };
  const doneRow = (a) => `<div class="apply-done small"><span>${esc(a.name)}</span><span class="muted">${esc(a.contact)}</span><span class="tag ${a.status === 'approved' ? 'git' : 'stop'}">${
    a.status === 'rejected' ? '已拒绝' : a.via === 'direct' ? `已开通 ${esc(a.username ?? '')}` : '已发链接'}</span></div>`;
  box.innerHTML = `${d.error ? `<p class="err-text small">${esc(d.error)}</p>` : ''}${resHtml}
    <div class="card set-card apply-card"><div class="card-title">待处理的申请${pending.length ? ` <span class="tag warn">${pending.length}</span>` : ''}</div>
      <p class="muted small">有人在登录页点了“申请使用”。同意后可以生成一条注册链接发给对方，也可以直接开通账号、把初始密码发给对方。拒绝不会通知对方。</p>
      ${pending.length ? pending.map(item).join('') : '<p class="muted small apply-empty">现在没有待处理的申请。</p>'}
      ${done.length ? `<details class="apply-hist"><summary class="small">最近处理过的</summary>${done.map(doneRow).join('')}</details>` : ''}
    </div>
    ${setGroup('', setRow('登录页显示“申请使用”', '关掉后外人只能靠你发注册链接', setSwitch('data-apply-open', d.open, '登录页显示申请使用')))}`;
  const un = document.getElementById('apply-uname');
  if (un) { if (typing != null) un.value = typing; if (document.activeElement !== un) un.focus(); }
  if (histOpen) box.querySelector('.apply-hist')?.setAttribute('open', '');
}

window.addEventListener('errand-settings', () => {
  if (!document.getElementById('apply-admin')) return;
  if (APPLY.admin) applyPaintAdmin();
  void applyLoad();
});

async function applyApprove(id, mode, username) {
  const a = APPLY.admin?.items.find((x) => x.id === id);
  APPLY.busy = true;
  applyPaintAdmin();
  try {
    const r = await api('/api/admin/applications/approve', { id, mode, username });
    APPLY.admin = { open: r.open, items: r.items };
    APPLY.direct = '';
    APPLY.result = mode === 'direct'
      ? { name: a?.name ?? '', contact: a?.contact ?? '', username: r.username, password: r.password }
      : { name: a?.name ?? '', contact: a?.contact ?? '', url: `${location.origin}/#/invite/${r.token}` };
    toast(mode === 'direct' ? '账号已开通' : '已同意，注册链接生成好了');
    if (typeof loadSettings === 'function' && mode === 'direct') loadSettings(); // 成员列表多了一个人
  } catch (err) {
    toast(err.message, 'err');
  }
  APPLY.busy = false;
  applyPaintAdmin();
}

document.addEventListener('submit', (e) => {
  const f = e.target.closest('[data-apply-form="direct"]');
  if (!f) return;
  e.preventDefault();
  void applyApprove(f.dataset.id, 'direct', document.getElementById('apply-uname').value);
});

document.addEventListener('change', async (e) => {
  const t = e.target.closest('[data-apply-open]');
  if (!t) return;
  try {
    const r = await api('/api/admin/applications/settings', { open: t.checked });
    APPLY.admin = r;
    toast(r.open ? '登录页会显示“申请使用”' : '登录页不再显示“申请使用”');
  } catch (err) {
    toast(err.message, 'err');
  }
  applyPaintAdmin();
});

document.addEventListener('click', (e) => {
  const t = e.target.closest('[data-apply-act]');
  if (!t) return;
  e.preventDefault();
  const act = t.dataset.applyAct;
  if (act === 'copy') return copyText(t.dataset.text);
  if (act === 'close-res') { APPLY.result = null; return applyPaintAdmin(); }
  if (act === 'link') return void applyApprove(t.dataset.id, 'link');
  if (act === 'direct') { APPLY.direct = t.dataset.id; return applyPaintAdmin(); }
  if (act === 'direct-cancel') { APPLY.direct = ''; return applyPaintAdmin(); }
  if (act === 'reject') {
    const run = async () => {
      try {
        APPLY.admin = await api('/api/admin/applications/reject', { id: t.dataset.id });
        toast('已拒绝（对方不会收到通知）');
      } catch (err) {
        toast(err.message, 'err');
      }
      applyPaintAdmin();
    };
    return typeof setConfirm === 'function' ? setConfirm(`拒绝「${t.dataset.name}」的申请？`, '拒绝', '对方不会收到通知。', run) : run();
  }
});

window.AwenApply = { mountLogin: applyMountLogin, render: applyRender };
