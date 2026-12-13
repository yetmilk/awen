// “本机”窗口的界面逻辑：首次向导（欢迎 → 配对 → 环境 → Claude 账号 → 项目）和平时的本机页。
'use strict';

const L = window.errandLocal;
const $ = (s) => document.querySelector(s);
const $$ = (s) => [...document.querySelectorAll(s)];
let S = null; // 主进程给的状态
let page = 'home';
let wizard = false;
let ENV = null; // 最近一次环境检查的结果（向导“完成”时看缺不缺东西）
const WIZ = ['pairing', 'env', 'claude', 'projects'];
const TITLES = { welcome: '欢迎使用 Awen', pairing: '配对', env: '运行环境', claude: 'Claude 账号', projects: '项目', home: '本机', view: '本机', update: '版本与更新' };

function toast(t) {
  const e = $('#toast');
  e.textContent = t;
  e.classList.add('show');
  clearTimeout(e._t);
  e._t = setTimeout(() => e.classList.remove('show'), 2200);
}
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

async function busy(btn, fn) {
  if (btn) btn.disabled = true;
  try { return await fn(); } catch (err) { toast(err.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '')); } finally { if (btn) btn.disabled = false; }
}

function go(p) {
  if (p === 'home' && S && S.mode !== 'agent') p = S.mode === 'view' ? 'view' : 'welcome';
  page = p;
  if (p === 'home' || p === 'view' || p === 'welcome') wizard = p === 'welcome';
  for (const s of $$('main > section')) s.hidden = s.id !== `p-${p}`;
  $('#title').textContent = TITLES[p] || 'Awen';
  $('#back').hidden = wizard || ['home', 'view', 'welcome', 'pairing'].includes(p);
  const i = WIZ.indexOf(p);
  $('#steps').hidden = !(wizard && i >= 0);
  $$('#steps i').forEach((x, k) => x.classList.toggle('on', k <= i));
  $('#sub').textContent = wizard && i >= 0 ? `第 ${i + 1} 步，共 ${WIZ.length} 步` : '';
  for (const b of $$('.wizard-only')) b.hidden = !wizard;
  $('#finishWarn').hidden = true; // 换页就收起“还缺什么”的提示（回来再点完成会重新查）
  if (p === 'pairing') enterPairing();
  else void L.pairStop();
  if (p === 'env') void checkEnv();
  render();
}

function render() {
  if (!S) return;
  $('#server').textContent = S.server;
  $('#gitNote').hidden = !S.gitAgent;
  $('#gitNote2').hidden = !S.gitAgent;
  const st = S.status;
  // 主页
  $('#hDot').className = `dot ${S.summary.dot}`;
  $('#hSummary').textContent = S.summary.text;
  $('#hMachine').textContent = st ? `${st.machineName}（${st.machineId}）· ${S.server}` : S.server;
  $('#hProjects').textContent = st ? (st.projects.map((p) => p.name).join('、') || '还没有项目') : '—';
  const accts = st?.claude?.profiles ?? [];
  const active = accts.find((a) => a.id === st?.claude?.active);
  $('#hClaude').textContent = accts.length ? `${accts.length} 个，当前：${active?.identity || active?.label || '默认'}${accts.some((a) => a.auth === 'signed_out') ? '（有账号没登录）' : ''}` : '—';
  $('#hVersion').textContent = `App ${S.appVersion} · 接活程序 ${S.agentVersion || '—'}${latestNote(st?.latest, false)}`;
  $('#autostart').checked = !!S.autostart;
  const ev = S.lastEvent;
  $('#hEvent').hidden = !ev;
  if (ev) $('#hEvent').textContent = `更新失败，已自动退回：${ev.reason}`;
  // Claude 账号
  $('#accounts').innerHTML = accts.length
    ? accts.map((a) => `<div class="row"><div class="grow"><b>${esc(a.label)}${a.id === st.claude.active ? ' <span class="muted">· 当前</span>' : ''}</b><span class="muted">${a.auth === 'signed_in' ? `<span class="ok">已登录</span> ${esc(a.identity || '')}` : a.auth === 'signing_in' ? '等你在浏览器里授权…' : a.auth === 'signed_out' ? '<span class="warn">没登录</span>' : '状态未知'}${a.limitedUntil ? ' · 额度用完，等恢复' : ''}</span></div>
      ${a.auth === 'signed_out' ? `<button class="btn sm" data-login="${esc(a.id)}">登录</button>` : ''}
      ${a.auth === 'signing_in' ? `<button class="btn sm ghost" data-cancel="${esc(a.id)}">取消</button>` : ''}
      ${a.id !== 'default' ? `<span class="link" data-remove-acct="${esc(a.id)}">移除</span>` : ''}</div>`).join('')
    : '<p class="muted">接活程序启动后显示。</p>';
  // 项目
  const ps = st?.projects ?? [];
  $('#projects').innerHTML = ps.length
    ? ps.map((p) => `<div class="row"><span>📁</span><div class="grow"><b>${esc(p.name)}</b><span class="muted">${esc(p.path)}</span></div><span class="link" data-remove-proj="${esc(p.id)}">移除</span></div>`).join('')
    : '<p class="muted">还没有项目。</p>';
  // 更新
  $('#uApp').textContent = S.appVersion;
  $('#uAgent').textContent = `${S.agentVersion || '—'}${latestNote(st?.latest, true)}`;
  const u = S.update || {};
  $('#uShell').textContent = { checking: '正在检查 App 更新…', latest: `App 已是最新${u.version ? `（服务器上 ${u.version}）` : ''}`, downloading: `正在下载 App ${u.version}…`, ready: `App 新版本 ${u.version} 已下载：空闲时自动安装，也可以现在装`, manual: `App 有新版本 ${u.version}：点下面的按钮打开下载页，下载后运行安装包（设置和配对都保留）`, failed: `App 更新失败：${u.error || ''}`, applying: '正在安装，Awen 马上重启…' }[u.phase] || '';
  $('#applyBtn').hidden = u.phase !== 'ready' && u.phase !== 'manual';
  $('#applyBtn').textContent = u.phase === 'manual' ? '打开下载页' : '安装新版本（会重启 Awen）';
}

/** 版本一栏的“最新”说明：服务器上的最新版如果是本机试过、起不来被退回的，标“已退回，不可用”，不当最新 */
function latestNote(latest, always) {
  if (!latest) return '';
  if ((S.badVersions || []).includes(latest)) return `（服务器上的 ${latest} 在本机起不来，已退回，不可用）`;
  if (!always && latest === S.agentVersion) return '';
  return always ? `（服务器上最新 ${latest}）` : `（最新 ${latest}）`;
}

// ---------------- 配对 ----------------
let pairTab = 'code';
async function enterPairing() {
  $('#pairErr').hidden = true;
  if (!$('#machineName').value) $('#machineName').value = S?.hostname || '';
  if (pairTab === 'code') await newCode();
}
async function newCode() {
  $('#pairErr').hidden = true;
  $('#code').textContent = '······';
  $('#qr').removeAttribute('src');
  $('#pairWait').textContent = '正在向服务器申请配对码…';
  try {
    const r = await L.pairStart($('#machineName').value);
    $('#code').textContent = `${r.code.slice(0, 3)} ${r.code.slice(3)}`;
    $('#qr').src = r.qr;
    $('#pairWait').textContent = `等手机确认…（${new Date(r.expiresAt).toLocaleTimeString()} 前有效）`;
  } catch (err) {
    showPairErr(`连不上服务器：${err.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '')}`);
    $('#pairWait').textContent = '';
  }
}
function showPairErr(t) {
  $('#pairErr').textContent = t;
  $('#pairErr').hidden = false;
}

// ---------------- 环境 ----------------
async function checkEnv() {
  for (const k of ['runtime', 'claude', 'git']) { $(`#e-${k}`).textContent = '检查中'; $(`#e-${k}-i`).textContent = '…'; }
  const r = await L.checkEnv();
  ENV = r;
  for (const k of ['runtime', 'claude', 'git']) {
    $(`#e-${k}`).textContent = r[k].text;
    $(`#e-${k}-i`).innerHTML = r[k].ok ? '<span class="ok">✓</span>' : '<span class="warn">!</span>';
    const b = $(`#e-${k}-b`);
    if (b) b.hidden = r[k].ok;
  }
}

// ---------------- 事件 ----------------
document.addEventListener('click', async (e) => {
  const t = e.target.closest('[data-act],[data-go],[data-tab],[data-login],[data-cancel],[data-remove-acct],[data-remove-proj]');
  if (!t) return;
  const act = t.dataset.act;
  if (t.dataset.go) return go(t.dataset.go);
  if (t.dataset.tab) {
    pairTab = t.dataset.tab;
    $$('#pairTabs button').forEach((b) => b.classList.toggle('on', b === t));
    $$('[data-pane]').forEach((p) => (p.hidden = p.dataset.pane !== pairTab));
    if (pairTab === 'code') void newCode();
    else void L.pairStop();
    return;
  }
  if (t.dataset.login) return busy(t, async () => { await L.agent({ t: 'claude', action: { action: 'login', accountId: t.dataset.login } }); toast('已在浏览器打开 claude.ai，授权后回来'); });
  if (t.dataset.cancel) return busy(t, () => L.agent({ t: 'claude', action: { action: 'cancel_login', accountId: t.dataset.cancel } }));
  if (t.dataset.removeAcct) return busy(t, async () => { if (confirm('从 Awen 移除这个 Claude 账号？')) await L.agent({ t: 'claude', action: { action: 'remove', accountId: t.dataset.removeAcct } }); });
  if (t.dataset.removeProj) return busy(t, async () => { if (confirm('移除这个项目？（只是不让 Awen 用，不删文件）')) { await L.agent({ t: 'remove_project', projectId: t.dataset.removeProj }); toast('已移除'); } });
  switch (act) {
    case 'toPair': wizard = true; return go('pairing');
    case 'viewOnly': S = await L.setMode('view'); toast('好的，只看网页'); await L.openWeb(); return go('view');
    case 'newCode': return newCode();
    case 'redeem': return busy(t, async () => { $('#pairErr').hidden = true; const r = await L.redeem($('#inviteCode').value, $('#machineName').value); onPaired(r); });
    case 'login': return busy(t, async () => { $('#pairErr').hidden = true; const r = await L.login($('#user').value, $('#pass').value, $('#machineName').value); onPaired(r); });
    case 'checkEnv': return busy(t, checkEnv);
    case 'installClaude': return busy(t, async () => { $('#installLog').hidden = false; $('#installLog').textContent = ''; await L.install('claude'); });
    case 'installGit': return busy(t, async () => { $('#installLog').hidden = false; $('#installLog').textContent = ''; await L.install('git'); });
    case 'toClaude': return go('claude');
    case 'toProjects': return go('projects');
    case 'finish': return busy(t, () => finish(false));
    case 'finishAnyway': return busy(t, () => finish(true));
    case 'addSub': return busy(t, async () => { const label = `Claude 账号 ${(S.status?.claude?.profiles?.length || 1) + 1}`; await L.agent({ t: 'claude', action: { action: 'add', label } }); toast('已在浏览器打开 claude.ai，授权后回来'); });
    case 'showKey': $('#keyForm').hidden = !$('#keyForm').hidden; return;
    case 'addKey': return busy(t, async () => { await L.agent({ t: 'claude', action: { action: 'add_api_key', label: $('#keyLabel').value || 'API Key', apiKey: $('#keyVal').value } }); $('#keyVal').value = ''; $('#keyForm').hidden = true; toast('已保存'); });
    case 'addProject': return busy(t, async () => { const dir = await L.pickFolder(); if (!dir) return; await L.agent({ t: 'add_project', path: dir }); toast('已添加项目'); });
    case 'openLogs': return L.openLogs();
    case 'openWeb': return L.openWeb();
    case 'checkUpdate': return busy(t, async () => { S.update = await L.checkUpdate(); render(); });
    case 'applyUpdate': return busy(t, () => L.applyUpdate());
    case 'agentUpdate': return busy(t, async () => { await L.agent({ t: 'update_now' }); toast('已开始检查更新：有新版本会下载，空闲时重启'); });
    case 'unpair': return busy(t, async () => { if (!confirm('解除配对后这台电脑不再接活（项目文件不动）。要再接活得重新配对。确定？')) return; S = await L.unpair(); toast('已解除'); go('welcome'); });
  }
});
$('#back').onclick = () => go('home');
$('#autostart').onchange = (e) => busy(null, () => L.autostart(e.target.checked));

// ---------------- 向导完成 ----------------
/** 还缺什么才能接活（缺了工人一干活就失败）：Claude Code、Git、一个登录好的 Claude 账号 */
function setupProblems() {
  const out = [];
  if (ENV && !ENV.claude.ok) out.push({ text: '没装 Claude Code：工人没法干活', go: 'env', btn: '去安装' });
  if (ENV && !ENV.git.ok) out.push({ text: '没装 Git：没法给项目做快照、改动和回滚', go: 'env', btn: '去安装' });
  const accts = S?.status?.claude?.profiles;
  // 接活程序还没起来时拿不到账号状态，不拦（免得误报）
  if (accts && !accts.some((a) => a.auth === 'signed_in')) out.push({ text: '还没有登录好的 Claude 账号：工人没有额度可用', go: 'claude', btn: '去登录' });
  return out;
}

async function finish(force) {
  const box = $('#finishWarn');
  if (!force) {
    await checkEnv(); // 可能刚在别处装好了，重新看一次
    const probs = setupProblems();
    if (probs.length) {
      box.innerHTML = `<b>还有 ${probs.length} 件没弄好，这台电脑现在接不了活</b>
        <ul>${probs.map((p) => `<li>${esc(p.text)}<span class="link" data-go="${p.go}">${p.btn} ›</span></li>`).join('')}</ul>
        <span>选“稍后再说”：这台电脑先接到账号，但派给它的活会失败，直到补好为止。随时可以在“本机”页的“运行环境”“Claude 账号”里补上。</span>
        <button class="btn" data-go="${probs[0].go}">回去补上</button>
        <button class="btn ghost" data-act="finishAnyway">稍后再说</button>`;
      box.hidden = false;
      $('[data-act="finish"]').hidden = true; // 提示框里有“回去补上 / 稍后再说”，不再留一个“完成”
      return;
    }
  }
  box.hidden = true;
  const on = $('#wizAutostart').checked;
  await L.autostart(on);
  wizard = false;
  toast(force ? '已接到账号；补好缺的东西后才能接活' : on ? '设置完成，这台电脑已在接活（开机会自动启动）' : '设置完成，这台电脑已在接活（没设开机自动启动）');
  await L.openWeb();
  go('home');
}

function onPaired(r) {
  toast(`已接到账号 ${r.username}：${r.machineName}`);
  wizard = true;
  go('env');
}

L.on('local:state', (s) => { S = s; render(); });
L.on('local:paired', onPaired);
L.on('local:pairFailed', (t) => { if (page !== 'pairing') go('pairing'); showPairErr(t); });
L.on('local:goto', (p) => go(p));
L.on('local:install', (m) => {
  const log = $('#installLog');
  log.hidden = false;
  if (m.phase === 'log') log.textContent += m.text;
  else if (m.phase === 'start') log.textContent = `开始安装 ${m.what === 'claude' ? 'Claude Code' : 'Git'}…\n`;
  else { log.textContent += `\n${m.text}\n`; toast(m.text); void checkEnv(); }
  log.scrollTop = log.scrollHeight;
});

(async () => {
  S = await L.get();
  const h = location.hash.slice(1);
  if (h === 'welcome' || h === 'pairing') wizard = true;
  go(h || (S.mode === 'agent' ? 'home' : S.mode === 'view' ? 'view' : 'welcome'));
})();
