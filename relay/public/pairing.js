'use strict';

// ============ 添加电脑：装 Awen 桌面 App + 配对（#/settings/add 里的 #pair-box） ============
// 三块：
//   1. 下载 Awen（Mac / Windows 安装包，/download/*）
//   2. 备用：电脑登录页点“用 6 位数接这台电脑”，显示 6 位配对码：输入（或手机相机扫电脑上的二维码，打开 /#pair=123456 会自动带进来）→ 看是哪台电脑 → 确认添加 / 不是我的
//   3. 一行命令安装：生成 10 位安装码和两条命令（Mac 终端 / Windows PowerShell），复制到电脑上运行
// 接口见 relay/src/pairing.ts。本文件在 app.js 之前加载，用 app.js 的全局（api、toast、copyText、esc、go）。

/** 找不到 6 位数 / 过期了怎么办：这页和聊天里「把电脑接进来」那张卡（onboard.js）共用。旧版电脑端要多点一步，也写上 */
window.AwenPairHelp = `<ul class="fr-help-list">
  <li><b>最省事</b>：不用找数字，直接在电脑上的 Awen 里登录这个账号，点「接上这台电脑」。</li>
  <li><b>要用数字</b>：在电脑的登录页底下点「用 6 位数接这台电脑」。没有这行，就点 Mac 屏幕顶上菜单栏（Windows 是右下角托盘）里的 Awen 小图标，选「让 Awen 用这台电脑干活…」。</li>
  <li><b>先问别的</b>：问工作目录放哪个盘，用推荐的，点「下一步」；问有没有账号，点「有账号」。</li>
  <li><b>提示过期</b>：每个数字管 10 分钟，到点电脑上会自动换新的，照现在显示的那个填；没自动换就点它旁边的「换一个」。</li>
</ul>`;

const PAIR = { code: '', info: null, invite: null, busy: false, err: '' };

/** 扫电脑上的二维码打开的是 /#pair=123456：记下码，转到“添加电脑” */
function pairFromHash() {
  const m = /^#pair=(\d{6})$/.exec(location.hash);
  if (!m) return;
  PAIR.code = m[1];
  PAIR.info = null;
  PAIR.err = '';
  try { sessionStorage.setItem('errand-pair-code', m[1]); } catch {}
  location.replace('#/settings/add');
  // 已经在“添加电脑”页上（设置页不会重画）：直接查
  setTimeout(() => { if (document.getElementById('pair-box') && PAIR.code === m[1] && !PAIR.busy) void pairLookup(m[1]); }, 300);
}
pairFromHash();
window.addEventListener('hashchange', pairFromHash);

function pairOs() {
  const ua = navigator.userAgent;
  return /Windows/.test(ua) ? 'win' : /Macintosh|Mac OS X/.test(ua) && !/iPhone|iPad/.test(ua) ? 'mac' : '';
}

function pairHtml() {
  const os = pairOs();
  const i = PAIR.info;
  const inv = PAIR.invite;
  const step = (n, title, body) => `<div class="card set-card pair-step"><div class="card-title"><span class="pair-n">${n}</span>${title}</div>${body}</div>`;
  const dl = step(1, '在那台电脑上装 Awen', `
    <p class="muted small">装好打开，<b>登录这个账号，点「接上这台电脑」就好了</b>，不用做下面几步。</p>
    <div class="pair-dl">
      <a class="small-btn${os === 'mac' ? '' : ' ghost'}" href="/download/mac" data-pair-act="dl" data-os="Mac" download>下载 Mac 版（Apple 芯片）</a>
      <a class="small-btn${os === 'win' ? '' : ' ghost'}" href="/download/win" data-pair-act="dl" data-os="Windows" download>下载 Windows 版</a>
    </div>
    <p class="muted small">在手机上看？点“复制下载链接”发到电脑上：<button type="button" class="link-btn" data-pair-act="copy-dl">复制下载链接</button></p>
    ${window.AwenInstallHelp ? window.AwenInstallHelp.html({ os }) : ''}`); // 被系统拦时怎么办：下载前就摊开给看（installhelp.js）
  const confirm = i
    ? `<div class="pair-found">
        <div class="pair-pc"><b>${esc(i.machineName || i.hostname)}</b><span class="muted small">${esc(i.os || '')}${i.ip ? ` · ${esc(i.ip)}` : ''} · 刚刚申请</span></div>
        <label class="sg-field">在手机上显示成<input id="pair-name" value="${esc(i.machineName || i.hostname)}" maxlength="40"></label>
        <p class="muted small">添加后，你在手机上就能让它干活、看它的文件和终端。<b>只添加你自己的电脑。</b></p>
        <div class="set-actions"><button type="button" class="small-btn" data-pair-act="confirm"${PAIR.busy ? ' disabled' : ''}>确认添加</button>
        <button type="button" class="small-btn ghost" data-pair-act="reject">不是我的电脑</button></div></div>`
    : `<form class="pair-codeform" data-pair-form="lookup">
        <input id="pair-code" inputmode="numeric" pattern="[0-9 ]*" maxlength="7" placeholder="6 位数字" value="${esc(PAIR.code)}" autocomplete="one-time-code" aria-label="配对码">
        <button type="submit" class="small-btn"${PAIR.busy ? ' disabled' : ''}>${PAIR.busy ? '查找中…' : '下一步'}</button></form>
      <p class="muted small">也可以直接用手机相机扫电脑上的二维码。</p>
      <details class="fr-help"><summary>没看到 6 位数，或者提示过期？</summary>${window.AwenPairHelp}</details>`;
  const code = step(2, '不想在电脑上输密码：用 6 位数接', `${confirm}${PAIR.err ? `<p class="err-text small" role="alert">${esc(PAIR.err)}</p>` : ''}`);
  const cmd = step(3, '或者：一行命令安装（不弹系统拦截）', inv
    ? `<p class="muted small">在那台电脑上打开终端粘贴运行，<b>10 分钟内有效、只能用一次</b>。装好会自动接到你的账号。</p>
      <div class="pair-cmd"><div class="muted small">Mac（终端）</div><pre class="cfg">${esc(inv.mac)}</pre><button type="button" class="small-btn ghost" data-pair-act="copy" data-text="${esc(inv.mac)}">复制</button></div>
      <div class="pair-cmd"><div class="muted small">Windows（PowerShell）</div><pre class="cfg">${esc(inv.win)}</pre><button type="button" class="small-btn ghost" data-pair-act="copy" data-text="${esc(inv.win)}">复制</button></div>
      <p class="muted small">安装码：<b class="pair-inv">${esc(inv.code)}</b>（App 里“安装码”那一栏也能填）· <button type="button" class="link-btn" data-pair-act="invite">重新生成</button></p>`
    : `<p class="muted small">适合会开终端的人：复制一条命令到电脑上运行，下载、安装、接入一步完成，不用在电脑上点“仍要打开”。</p>
      <div class="set-actions"><button type="button" class="small-btn ghost" data-pair-act="invite">生成安装命令</button></div>`);
  return (window.AwenPairHere?.html() ?? '') + dl + code + cmd; // 就在电脑端里看：最上面直接给“接上这台电脑”
}

function pairRender() {
  const box = document.getElementById('pair-box');
  if (!box) return;
  const typing = document.activeElement && document.activeElement.id === 'pair-name' ? document.activeElement.value : null;
  box.innerHTML = pairHtml();
  if (typing != null && document.getElementById('pair-name')) document.getElementById('pair-name').value = typing;
}

async function pairLookup(code) {
  const c = String(code || '').replace(/\D/g, '');
  if (c.length !== 6) { PAIR.err = '配对码是 6 位数字'; return pairRender(); }
  PAIR.code = c;
  PAIR.busy = true;
  PAIR.err = '';
  pairRender();
  try {
    PAIR.info = await api(`/api/pair/info?code=${c}`);
  } catch (err) {
    PAIR.info = null;
    PAIR.err = err.message;
  }
  PAIR.busy = false;
  pairRender();
}

document.addEventListener('submit', (e) => {
  const f = e.target.closest('[data-pair-form="lookup"]');
  if (!f) return;
  e.preventDefault();
  void pairLookup(document.getElementById('pair-code').value);
});

document.addEventListener('click', async (e) => {
  const t = e.target.closest('[data-pair-act]');
  if (!t) return;
  const act = t.dataset.pairAct;
  if (act === 'dl') {
    // 下载开始：图解切到这个系统、滚到眼前（installhelp.js）
    const k = t.dataset.os === 'Windows' ? 'win' : 'mac';
    const tabBtn = document.querySelector(`.ih [data-ih-os="${k}"]`);
    if (tabBtn) { tabBtn.click(); tabBtn.closest('.ih').scrollIntoView({ behavior: 'smooth', block: 'start' }); }
    return toast(`开始下载 ${t.dataset.os} 版（约 100 MB），装的时候照下面的图点`);
  }
  e.preventDefault();
  if (act === 'copy') return copyText(t.dataset.text);
  if (act === 'copy-dl') return copyText(`${location.origin}/download/${pairOs() === 'win' ? 'win' : 'mac'}`);
  if (act === 'confirm') {
    // 先取名字再重画（重画会把输入框换掉）
    const name = document.getElementById('pair-name')?.value ?? '';
    PAIR.busy = true;
    pairRender();
    try {
      const r = await api('/api/pair/confirm', { code: PAIR.code, machineName: name });
      toast(`已添加「${r.machineName}」，电脑上马上会显示已连接`);
      Object.assign(PAIR, { code: '', info: null, err: '' });
      try { sessionStorage.removeItem('errand-pair-code'); } catch {}
      if (typeof loadSettings === 'function') loadSettings();
    } catch (err) {
      PAIR.err = err.message;
    }
    PAIR.busy = false;
    return pairRender();
  }
  if (act === 'reject') {
    try { await api('/api/pair/reject', { code: PAIR.code }); } catch {}
    Object.assign(PAIR, { code: '', info: null, err: '' });
    try { sessionStorage.removeItem('errand-pair-code'); } catch {}
    toast('已拒绝，这个配对码作废了');
    return pairRender();
  }
  if (act === 'invite') {
    t.disabled = true;
    try {
      PAIR.invite = await api('/api/pair/invite', {});
      toast('已生成，10 分钟内有效');
    } catch (err) {
      toast(err.message, 'err');
    }
    return pairRender();
  }
});

// 设置页每次画完（app.js / settings.js 发 errand-settings）：到了“添加电脑”就填内容；从二维码来的码自动查
window.addEventListener('errand-settings', () => {
  if (!document.getElementById('pair-box')) return;
  if (!PAIR.code) { try { PAIR.code = sessionStorage.getItem('errand-pair-code') || ''; } catch {} }
  pairRender();
  if (PAIR.code && !PAIR.info && !PAIR.busy && !PAIR.err) void pairLookup(PAIR.code);
});

window.addEventListener('awen-pair-here', () => {
  if (!document.activeElement?.closest('#pair-box input, #pair-box form')) pairRender();
  if (document.querySelector('[data-local="unpaired"]') && typeof fillLocalSettings === 'function') void fillLocalSettings();
});

/** 秘书空状态里的“去装电脑端”卡片（app.js 的 supEmpty 用）：账号还没接电脑时显示，接好后 supChrome 收起 */
function noMachineCard() {
  const none = !S.machines.length; // S 是 app.js 的全局状态（同一个脚本作用域）
  return `<div class="nm-card"${none ? '' : ' hidden'}>
    <b>第一步：接一台电脑</b>
    <p class="small">Awen 和各个事项都在你自己的电脑上运行。在电脑上装好 Awen 电脑端、接到这个账号，就能开始办事。</p>
    <a class="small-btn" href="#/settings/add">去装电脑端</a>
  </div>`;
}
