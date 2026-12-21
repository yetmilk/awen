// “本机”窗口的“模型”区（local.html 的 #p-models）：向导第 2 步“接入模型”和本机页“模型”共用。
// 用户 12-20 选的方案 A（交互稿 docs/mockups/onboard-models-desktop.html，清单 docs/onboard-models-plan.md 第二节）：
//   别人共享给你的排最上面（只读，在网页「设置 › 跨账号协作」里管）；Claude / ChatGPT·Codex / Gemini 三家平级，点开就在原地装、登录。
//   Claude：装 Claude Code（L.install）、浏览器登录 / API Key（L.agent t:'claude'，账号列表照旧由 local-ui.js 画进 #accounts）；
//   Codex、Gemini：电脑端现成的 connect 动作（L.agent t:'connect'，电脑端 agent/src/localmodels.ts 只放行安装、登录这几个）。
//   任一家接好或者有能用的共享，向导的“下一步”就亮；都没有也能“先不接，稍后再配”。
// 状态都在 S.status.models（电脑端每 3 秒推一次，见 agent/src/localipc.ts）；老电脑端没有这一块时只显示 Claude，另外两家提示到手机上接。
// 和 local-ui.js 共用全局的 S / ENV / wizard / page / go / toast / esc / busy（普通脚本，顶层声明互相看得见）。
'use strict';

const MD = { open: {}, opened: {}, seen: null, started: {} }; // started：在这个窗口里点的登录（手机上开始的登录不在电脑上弹浏览器）

const mModels = () => S?.status?.models;
const mConnect = () => mModels()?.connect;
const mShared = () => mModels()?.shared;
const mUsableShared = () => (mShared() || []).filter((x) => !x.problem);

/** Claude 能不能用：Claude Code 装了（没查过不算没装）+ 有登录好的账号 */
function claudeOk() {
  if (ENV && ENV.claude && !ENV.claude.ok) return false;
  return (S?.status?.claude?.profiles || []).some((a) => a.auth === 'signed_in');
}
const codexOk = () => !!mConnect()?.chatgpt || !!(mModels()?.providers || []).find((p) => p.id === 'openai' && p.ready);
const geminiOk = () => !!mConnect()?.gemini?.loggedIn || !!(mModels()?.providers || []).find((p) => p.id === 'google' && p.ready);

/** 现在能干活吗：自己接好的几家 + 能用的共享 */
function modelReady() {
  const own = [claudeOk() && 'Claude', codexOk() && 'ChatGPT', geminiOk() && 'Gemini'].filter(Boolean);
  return { own, shared: mUsableShared(), any: own.length > 0 || mUsableShared().length > 0 };
}

const mDate = (t) => { const d = new Date(t); return `${d.getMonth() + 1}-${String(d.getDate()).padStart(2, '0')}`; };
const mLeft = (t) => (t ? Math.max(0, Math.round((t - Date.now()) / 60000)) : 0);
const tag = (ok, text) => `<span class="st ${ok ? 'ok' : 'wait'}">${esc(text)}</span>`;

// ---------------- 别人共享给你的 ----------------
function sharedHtml() {
  const list = mShared();
  if (!list) return ''; // 老服务器 / 老电脑端：不知道有没有，不显示
  if (!list.length) {
    if (wizard) return '';
    return `<h2>别人共享给你的</h2><p class="muted">还没有。有会员的人在网页「设置 › 跨账号协作」授权给你${S.username ? `（用户名 ${esc(S.username)}）` : ''}后显示在这里。</p>`;
  }
  const groups = new Map();
  for (const x of list) {
    const k = `${x.owner}\u0000${x.machine}`;
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k).push(x);
  }
  const rows = [...groups.values()].map((g) => {
    const x = g[0];
    const bad = g.every((y) => y.problem);
    const exp = g.map((y) => y.expires).filter((t) => t != null);
    const when = exp.length === g.length && exp.length ? `到 ${mDate(Math.max(...exp))}` : '长期';
    return `<div class="row"><span class="pv p">${esc((x.owner || '?').slice(0, 1))}</span><div class="grow"><b>${esc(x.owner)}${x.machine ? ` · ${esc(x.machine)}` : ''} ${bad ? tag(false, '暂时用不了') : tag(true, '能用')}</b>
      <span class="muted">${esc(g.map((y) => y.model).join('、'))}</span>
      <span class="muted" style="display:block">${bad ? esc(x.problem) : `${when} · 开事项时能选，模型在他电脑上想，改文件、跑测试还在你这台电脑上，每次写入先问你`}</span></div></div>`;
  });
  const ok = mUsableShared().length > 0;
  return `<h2>别人共享给你的</h2>${rows.join('')}${ok && wizard ? '<div class="shared-ok"><b>✓ 已经能干活了</b> 自己的订阅可以现在接，也可以以后再接。</div>' : ''}${wizard ? '' : '<p class="muted">别人共享的在网页「设置 › 跨账号协作」里管，这里只看。</p>'}`;
}

// ---------------- Claude（账号列表在 local-ui.js render 里画） ----------------
function renderClaude() {
  const accts = S?.status?.claude?.profiles || [];
  const noCode = ENV && ENV.claude && !ENV.claude.ok;
  const active = accts.find((a) => a.id === S?.status?.claude?.active);
  const ok = claudeOk();
  $('#mClaudeTag').innerHTML = ok ? tag(true, '已接好') : accts.some((a) => a.auth === 'signing_in') ? tag(false, '等你登录') : '';
  $('#mClaudeSub').textContent = noCode ? '没装 Claude Code · Claude Pro / Max 或 API Key'
    : ok ? `${accts.length > 1 ? `${accts.length} 个账号 · 当前 ` : ''}${active?.identity || active?.label || '已登录'}${accts.length > 1 ? ' · 额度用完自动换下一个' : ''}`
    : accts.some((a) => a.auth === 'signing_in') ? '等你在浏览器里授权…' : 'Claude Pro / Max 浏览器登录，或者填 API Key';
  const open = MD.open.claude ?? false;
  $('#mClaudeBody').hidden = !open;
  $('#mClaudeBtn').textContent = open ? '收起' : ok ? '管理' : '接入';
  $('#mClaudeBtn').classList.toggle('ghost', ok || open);
  $('#mClaudeInstall').hidden = !noCode;
}

// ---------------- ChatGPT · Codex ----------------
function codexHtml() {
  const c = mConnect();
  const head = (sub, btn, t = '') => `<div class="row mg-h"><span class="pv o">⌘</span><div class="grow"><b>ChatGPT · Codex ${t}</b><span class="muted">${sub}</span></div>${btn}</div>`;
  if (!c) return head('电脑端更新后能在这里接；现在可以在手机「设置 › AI 模型」里接', '');
  const lg = c.login;
  const busyLogin = lg && ['starting', 'code'].includes(lg.phase);
  const open = MD.open.openai ?? busyLogin;
  const btn = `<button class="btn sm${c.chatgpt || open ? ' ghost' : ''}" data-mopen="openai">${open ? '收起' : c.chatgpt ? '管理' : '接入'}</button>`;
  const ver = c.codex.version ? `Codex ${esc(c.codex.version)}` : 'Codex';
  if (c.chatgpt) {
    const body = open ? `<div class="mg-b"><p class="muted">交给 OpenAI 型号的活在这台电脑上用 Codex 跑，走你的 ChatGPT 订阅额度。联网调研、API Key 在手机「设置 › AI 模型」里接。</p>
      ${c.test ? `<p class="muted ${c.test.ok ? 'ok' : 'warn'}">${c.test.ok ? '✓' : '✗'} ${esc(c.test.message)}</p>` : ''}
      <button class="btn sm ghost" data-mact="test_subscription">测试连接</button> <button class="btn sm danger" data-mact="logout" data-confirm="退出 ChatGPT 登录？这台电脑上交给 OpenAI 型号的活要重新登录后才能跑。">退出登录</button></div>` : '';
    return head(`${ver} · ChatGPT 账号已登录`, btn, tag(true, '已接好')) + body;
  }
  if (c.codex.installing) return head('正在安装 Codex（约 1 分钟）…', '', tag(false, '安装中'));
  let body = '';
  if (!c.codex.installed) {
    body = `<p class="muted">订阅登录要用 OpenAI 的 Codex（命令行工具）。先在这台电脑上装好它（约 1 分钟），再用 ChatGPT 账号登录。</p>
      ${c.codex.error ? `<p class="muted warn">没装上：${esc(c.codex.error)}</p>` : ''}<button class="btn sm" data-mact="install_codex">安装 Codex</button>`;
  } else if (lg?.phase === 'starting') {
    body = '<p class="muted">正在启动登录，几秒后出现验证码…</p><button class="btn sm ghost" data-mact="login_cancel">取消</button>';
  } else if (lg?.phase === 'code') {
    const left = mLeft(lg.expiresAt);
    body = `<ol class="msteps"><li>在浏览器打开 <span class="link" data-murl="${esc(lg.url || '')}">${esc(String(lg.url || '').replace(/^https:\/\//, ''))}</span>，用 ChatGPT 账号登录（手机上也行）</li><li>让你填验证码时填这个：</li></ol>
      <div class="mcode">${esc(lg.code || '')}</div>
      <p class="muted">${left ? `约 ${left} 分钟内有效。` : ''}登录完这里自动变“已接好”。验证码只对这次登录有效，别发给别人。</p>
      <button class="btn sm" data-murl="${esc(lg.url || '')}">打开登录页</button> <button class="btn sm ghost" data-mcopy="${esc(lg.code || '')}">复制验证码</button> <button class="btn sm ghost" data-mact="login_cancel">取消</button>`;
  } else {
    body = `${lg?.phase === 'failed' ? `<p class="muted warn">登录没成功：${esc(lg.error || '')}</p>` : ''}<p class="muted">点“用 ChatGPT 登录”：这里会出一个网址和验证码，在浏览器（手机上也行）登录、填验证码就好。登录页说没开设备码登录的，到 ChatGPT 网页的 设置 → 安全 里打开“允许设备码登录”。</p>
      <button class="btn sm" data-mact="login_start">${lg?.phase === 'failed' ? '重新登录' : '用 ChatGPT 登录'}</button>`;
  }
  const sub = !c.codex.installed ? '没装 Codex · ChatGPT Plus / Pro' : lg?.phase === 'code' ? `${ver} 已装好 · 等你登录` : `${ver} 已装好 · 还没登录 ChatGPT`;
  return head(sub, btn, lg?.phase === 'code' ? tag(false, '等你登录') : '') + (open ? `<div class="mg-b">${body}${c.busy ? `<p class="muted">${esc(c.busy)}…</p>` : ''}</div>` : '');
}

// ---------------- Gemini ----------------
function geminiHtml() {
  const c = mConnect();
  const g = c?.gemini;
  const head = (sub, btn, t = '') => `<div class="row mg-h"><span class="pv g">G</span><div class="grow"><b>Gemini ${t}</b><span class="muted">${sub}</span></div>${btn}</div>`;
  if (!c || !g) return head('电脑端更新后能在这里接；现在可以在手机「设置 › AI 模型」里接', '');
  const lg = g.login;
  const busyLogin = lg && ['starting', 'url', 'checking'].includes(lg.phase);
  const open = MD.open.google ?? busyLogin;
  const btn = `<button class="btn sm${g.loggedIn || open ? ' ghost' : ''}" data-mopen="google">${open ? '收起' : g.loggedIn ? '管理' : '接入'}</button>`;
  const ver = g.version ? `Antigravity CLI ${esc(g.version)}` : 'Antigravity CLI';
  if (g.loggedIn && (!lg || lg.phase === 'done')) {
    const body = open ? `<div class="mg-b"><p class="muted">开事项选 Gemini 的型号时，在这台电脑上用 Antigravity CLI 干活，走你的 Google 订阅额度。</p>
      <button class="btn sm ghost" data-mact="gemini_refresh">刷新型号和额度</button> <button class="btn sm danger" data-mact="gemini_logout" data-confirm="退出 Gemini 登录？这台电脑上交给 Gemini 型号的活要重新登录后才能跑。">退出登录</button></div>` : '';
    return head(`${g.account ? `${esc(g.account)} 已登录` : 'Google 账号已登录'}`, btn, tag(true, '已接好')) + body;
  }
  if (g.installing) return head('正在安装 Antigravity CLI（约 1 分钟）…', '', tag(false, '安装中'));
  let body = '';
  if (!g.installed) {
    body = `<p class="muted">Gemini 要用 Google 的 Antigravity CLI（命令 agy）。先在这台电脑上装好它（约 1 分钟），再用 Google 账号登录。</p>
      ${g.error ? `<p class="muted warn">没装上：${esc(g.error)}</p>` : ''}<button class="btn sm" data-mact="gemini_install">安装 Antigravity CLI</button>`;
  } else if (lg?.phase === 'starting') {
    body = '<p class="muted">正在启动登录，几秒后打开 Google 登录页…</p><button class="btn sm ghost" data-mact="gemini_login_cancel">取消</button>';
  } else if (lg?.phase === 'url' || lg?.phase === 'checking') {
    const checking = lg.phase === 'checking';
    const left = mLeft(lg.expiresAt);
    body = `<ol class="msteps"><li>已在浏览器打开 Google 登录页（<span class="link" data-murl="${esc(lg.url || '')}">再打开一次</span>），用开了 Google AI Pro / Ultra 的账号登录</li><li>登录完页面给一串授权码，贴到这里：</li></ol>
      <input type="text" id="mGemCode" placeholder="4/0A…（授权码，或登录完的整个网址）" autocomplete="off" spellcheck="false"${checking ? ' disabled' : ''}>
      <button class="btn sm" data-mact="gemini_login_code"${checking ? ' disabled' : ''}>${checking ? '正在登录…' : '我贴好了'}</button> <button class="btn sm ghost" data-mact="gemini_login_cancel">取消</button>
      <p class="muted">${left ? `约 ${left} 分钟内有效。` : ''}授权码只用这一次。登录凭据只存在这台电脑上。</p>`;
  } else {
    body = `${lg?.phase === 'failed' ? `<p class="muted warn">登录没成功：${esc(lg.error || '')}</p>` : ''}<p class="muted">点“用 Google 账号登录”：会打开 Google 登录页，登录完把页面上的授权码贴回来。</p>
      <button class="btn sm" data-mact="gemini_login_start">${lg?.phase === 'failed' ? '重新登录' : '用 Google 账号登录'}</button>`;
  }
  const sub = !g.installed ? '没装 Antigravity CLI · Google AI Pro / Ultra' : busyLogin ? `${ver} 已装好 · 等你贴授权码` : `${ver} 已装好 · 还没登录 Google`;
  return head(sub, btn, busyLogin ? tag(false, '等你登录') : '') + (open ? `<div class="mg-b">${body}${g.busy ? `<p class="muted">${esc(g.busy)}…</p>` : ''}</div>` : '');
}

/** 内容变了才换（正在贴的授权码不被冲掉） */
function mPaint(sel, html) {
  const el = $(sel);
  if (!el || el.__html === html) return;
  const input = el.querySelector('input');
  const draft = input ? input.value : '';
  const focused = input && document.activeElement === input;
  el.__html = html;
  el.innerHTML = html;
  const ni = el.querySelector('input');
  if (ni && draft) ni.value = draft;
  if (ni && focused) ni.focus();
}

/** 在这个窗口里点了登录、登录页出来了：自动在浏览器打开一次 */
function mAutoOpen() {
  const c = mConnect();
  if (page !== 'models') return;
  for (const [k, u] of [['openai', c?.login?.phase === 'code' && c.login.url], ['google', c?.gemini?.login?.phase === 'url' && c.gemini.login.url]]) {
    if (u && MD.started[k] && !MD.opened[u]) { MD.opened[u] = true; MD.started[k] = false; void L.openUrl(u).catch(() => {}); }
  }
}

/** 新的共享到了：提示一句（停在向导这一页时，“下一步”随之亮起） */
function mNotice() {
  const list = mShared();
  if (!list) return;
  const ids = new Set(list.map((x) => x.id));
  if (MD.seen) {
    const fresh = list.filter((x) => !MD.seen.has(x.id));
    if (fresh.length) toast(`${fresh[0].owner} 刚把 ${fresh.map((x) => x.model).slice(0, 2).join('、')} 共享给你了`);
  }
  MD.seen = ids;
}

/** 本机主页“模型”一行 */
function modelsLine() {
  const r = modelReady();
  const own = [['Claude', claudeOk()], ['ChatGPT', codexOk()], ['Gemini', geminiOk()]].map(([n, ok]) => `${n} ${ok ? '✓' : '未接'}`).join(' · ');
  const sh = mShared() || [];
  const owners = [...new Set(sh.map((x) => x.owner))];
  return `${own}${sh.length ? ` · 共享：${owners.slice(0, 2).join('、')}${owners.length > 2 ? ` 等 ${owners.length} 人` : ''} ${sh.length} 个` : ''}${r.any ? '' : '（还没接模型）'}`;
}

/** 运行环境里的各家命令行 + 主页一行 */
function renderEnvClis() {
  const c = mConnect();
  const set = (k, ok, text, canInstall) => {
    $(`#e-${k}`).textContent = text;
    $(`#e-${k}-i`).innerHTML = ok ? '<span class="ok">✓</span>' : '<span class="muted">—</span>';
    $(`#e-${k}-b`).hidden = !canInstall;
  };
  if (!c) { set('codex', false, '电脑端更新后显示', false); set('agy', false, '电脑端更新后显示', false); }
  else {
    set('codex', c.codex.installed, c.codex.installing ? '正在安装…' : c.codex.installed ? `${c.codex.version || '已装'}` : '没装 · 不接 ChatGPT 就不用装', !c.codex.installed && !c.codex.installing);
    const g = c.gemini;
    if (!g) set('agy', false, '电脑端更新后显示', false);
    else set('agy', g.installed, g.installing ? '正在安装…' : g.installed ? `${g.version || '已装'}` : '没装 · 不接 Gemini 就不用装', !g.installed && !g.installing);
  }
  const clis = ['Git', ENV?.claude?.ok && 'Claude Code', c?.codex?.installed && 'Codex', c?.gemini?.installed && 'Antigravity CLI'].filter(Boolean);
  $('#hEnv').textContent = ENV ? clis.join('、') : 'Git、各家命令行';
}

function renderModels() {
  if (!S) return;
  mNotice();
  mAutoOpen();
  const sh = sharedHtml();
  $('#mShared').hidden = !sh;
  mPaint('#mShared', sh);
  renderClaude();
  mPaint('#mg-openai', codexHtml());
  mPaint('#mg-google', geminiHtml());
  const r = modelReady();
  $('#mNext').disabled = !r.any;
  $('#mSkipRow').hidden = !wizard || r.any;
  $('#hModels').textContent = modelsLine();
  renderEnvClis();
}

// ---------------- 事件 ----------------
document.addEventListener('click', (e) => {
  const t = e.target.closest('[data-mopen],[data-mact],[data-murl],[data-mcopy]');
  if (!t) return;
  if (t.dataset.mopen) {
    const k = t.dataset.mopen;
    const cur = k === 'claude' ? !$('#mClaudeBody').hidden : !!$(`#mg-${k}`)?.querySelector('.mg-b');
    MD.open[k] = !cur;
    return renderModels();
  }
  if (t.dataset.murl) return void L.openUrl(t.dataset.murl).catch((err) => toast(err.message));
  if (t.dataset.mcopy) return void navigator.clipboard.writeText(t.dataset.mcopy).then(() => toast('已复制'), () => toast('复制不了，照着输入就行'));
  const action = t.dataset.mact;
  if (t.dataset.confirm && !confirm(t.dataset.confirm)) return;
  let code;
  if (action === 'gemini_login_code') {
    code = ($('#mGemCode')?.value || '').trim();
    if (code.length < 10) return toast('把 Google 登录完页面上的授权码完整复制过来');
  }
  if (action === 'login_start') MD.started.openai = true;
  if (action === 'gemini_login_start') MD.started.google = true;
  if (action === 'install_codex') MD.open.openai = true;
  if (action === 'gemini_install') MD.open.google = true;
  return busy(t, async () => {
    await L.agent({ t: 'connect', action, ...(code ? { code } : {}) });
    if (action === 'install_codex' || action === 'gemini_install') toast('开始安装，装好会自动显示');
    if (action === 'gemini_login_code') { const i = $('#mGemCode'); if (i) i.value = ''; toast('授权码已交给电脑，正在登录…'); }
    void L.agent({ t: 'status' }).catch(() => {});
  });
});
