// “本机”窗口的界面逻辑：首次向导（配对 → 接入模型 → 项目，三家模型平级 + 别人共享的，见 local-models.js）和平时的本机页。
// 第一次打开直接到配对、出 6 位数（默认就是让 Awen 用这台电脑干活，“没有账号”“只看网页”在配对页底下）；只有发现命令行方式接入过（gitAgent）才先停在欢迎页说明。
'use strict';

const L = window.errandLocal;
const $ = (s) => document.querySelector(s);
const $$ = (s) => [...document.querySelectorAll(s)];
let S = null; // 主进程给的状态
let page = 'home';
let wizard = false;
let ENV = null; // 最近一次环境检查的结果（向导“完成”时看缺不缺东西）
const WIZ = ['pairing', 'models', 'projects'];
let wizDir = false; // 这次向导里有“选数据目录”这一步（新装的 Windows 电脑，见 local-datadir.js）
const wizSteps = () => (wizDir ? ['datadir', ...WIZ] : WIZ);
const TITLES = { account: '先有账号，再接电脑', invite: '用邀请链接注册', apply: '申请使用', welcome: '欢迎使用 Awen', datadir: '数据目录', datamove: '数据目录', pairing: '配对', env: '运行环境', models: '模型', projects: '项目', home: '本机', view: '本机', update: '版本与更新' };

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

/** App 在接活：安装包版（agent）或 App 管着的源码版（git） */
const hosted = () => !!S && (S.mode === 'agent' || S.mode === 'git');
/** 还没设置过的电脑从哪一页开始：命令行接入过的先看欢迎页的说明；小系统盘的 Windows 先选数据目录；其余见 startPage */
const firstPage = () => (S?.gitAgent ? 'welcome' : S?.askDataDir ? 'datadir' : startPage());
/** 第 1 步直接出 6 位数：多数人是在网页聊天里照着“把电脑接进来”那张卡装的，卡上就等着填这个数。没账号的从页上那一行去注册 / 申请；申请过、还在等邀请的停在账号页 */
const startPage = () => (S?.applied ? 'account' : 'pairing');

function go(p) {
  if (p === 'key' || p === 'unpair') {
    if (!hosted()) return go('home');
    wizard = false;
    if (p === 'key') MD.open.claude = true;
    go(p === 'key' ? 'models' : 'home');
    if (p === 'key') $('#keyForm').hidden = false;
    const target = $(p === 'key' ? '#keyForm input' : '[data-act="unpair"]');
    target.scrollIntoView({ block: 'center' });
    target.focus();
    return;
  }
  if (p === 'claude') p = 'models'; // 老入口（Claude 账号页）并进“模型”
  if ((p === 'home' || p === 'welcome') && S && !hosted()) p = S.mode === 'view' && p === 'home' ? 'view' : firstPage();
  page = p;
  if (p === 'home' || p === 'view' || p === 'welcome') wizard = p === 'welcome';
  else if (!hosted() && (p === 'pairing' || p === 'datadir' || ACCOUNT_PAGES.includes(p)) && S?.mode !== 'view') wizard = true;
  else if (ACCOUNT_PAGES.includes(p)) wizard = true; // 只看网页时点“让 Awen 用这台电脑干活”进来的
  for (const s of $$('main > section')) s.hidden = s.id !== `p-${p}`;
  $('#title').textContent = p === 'models' && wizard ? '接入模型' : TITLES[p] || 'Awen';
  $('#back').hidden = wizard || ['home', 'view', 'welcome', 'pairing', ...ACCOUNT_PAGES].includes(p);
  if (wizard && p === 'datadir') wizDir = true;
  const steps = wizSteps();
  const i = steps.indexOf(ACCOUNT_PAGES.includes(p) ? 'pairing' : p); // 选账号 / 邀请注册 / 申请都算第 1 步
  $('#steps').hidden = !(wizard && i >= 0);
  $('#steps').innerHTML = steps.map((_, k) => `<i class="${k <= i ? 'on' : ''}"></i>`).join('');
  $('#sub').textContent = wizard && i >= 0 ? `第 ${i + 1} 步，共 ${steps.length} 步` : '';
  for (const b of $$('.wizard-only')) b.hidden = !wizard;
  $('#finishWarn').hidden = true; // 换页就收起“还缺什么”的提示（回来再点完成会重新查）
  if (ACCOUNT_PAGES.includes(p)) enterAccount(p); // local-account.js
  if (p === 'pairing') enterPairing(); // 离开这页不作废：数字可能正在手机上填
  if (p === 'env' || p === 'models' || p === 'projects') void checkEnv();
  if (p === 'models') void L.agent({ t: 'connect', action: 'refresh_models' }).catch(() => {}); // 刚装好 / 登录的马上看得到
  if (p === 'datadir') void enterDataDir();
  if (p === 'datamove') void enterDataMove(); // local-datamove.js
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
  $('#hVersion').textContent = `App ${S.appVersion} · Awen 电脑端 ${S.agentVersion || '—'}${latestNote(st?.latest, false)}`;
  $('#autostart').checked = !!S.autostart;
  $('#keepAwake').checked = S.keepAwake !== false;
  if (S.dataDir) $('#hDataDir').textContent = dataDirLine(S.dataDir);
  $('#gitHosted').hidden = S.mode !== 'git';
  $('#gitDir').textContent = S.gitDir || '';
  $('[data-act="unpair"]').hidden = !!S.unbound;
  $('#hRebind').hidden = !S.unbound;
  const ev = S.lastEvent;
  $('#hEvent').hidden = !ev;
  if (ev) $('#hEvent').textContent = `更新失败，已自动退回：${ev.reason}`;
  // Claude 账号
  $('#accounts').innerHTML = accts.length
    ? accts.map((a) => `<div class="row"><div class="grow"><b>${esc(a.label)}${a.id === st.claude.active ? ' <span class="muted">· 当前</span>' : ''}</b><span class="muted">${a.auth === 'signed_in' ? `<span class="ok">已登录</span> ${esc(a.identity || '')}` : a.auth === 'signing_in' ? '等你在浏览器里授权…' : a.auth === 'signed_out' ? '<span class="warn">没登录</span>' : '状态未知'}${a.limitedUntil ? ' · 额度用完，等恢复' : ''}</span></div>
      ${a.auth === 'signed_out' ? `<button class="btn sm" data-login="${esc(a.id)}">登录</button>` : ''}
      ${a.auth === 'signing_in' ? `<button class="btn sm ghost" data-cancel="${esc(a.id)}">取消</button>` : ''}
      ${a.id !== 'default' ? `<span class="link" data-remove-acct="${esc(a.id)}">移除</span>` : ''}</div>`).join('')
    : '<p class="muted">Awen 电脑端启动后显示。</p>';
  renderModels(); // 模型区（local-models.js）
  // 项目
  const ps = st?.projects ?? [];
  $('#projects').innerHTML = ps.length
    ? ps.map((p) => `<div class="row"><span>📁</span><div class="grow"><b>${esc(p.name)}</b><span class="muted">${esc(p.path)}</span></div><span class="link" data-remove-proj="${esc(p.id)}">移除</span></div>`).join('')
    : '<p class="muted">还没有项目。</p>';
  // 更新
  $('#uApp').textContent = S.appVersion;
  $('#uAgent').textContent = `${S.agentVersion || '—'}${latestNote(st?.latest, true)}`;
  renderShellUpdate(S.update || {});
  renderUnpairedUpdate(); // 还没配对时的更新入口（local-update.js）
}

/** App 外壳更新一栏（appupdater.js 的状态）：文字、进度条、按钮 */
function renderShellUpdate(u) {
  const mb = (n) => `${(n / 1048576).toFixed(1)} MB`;
  const pct = u.total ? Math.min(100, Math.floor((u.received / u.total) * 100)) : 0;
  const text = {
    checking: '正在检查 App 更新…',
    latest: `App 已是最新${u.version ? `（服务器上 ${u.version}）` : ''}${u.note ? `。${u.note}` : ''}`,
    unknown: `暂时没查到 App 更新${u.reason ? `（${u.reason}）` : ''}，不影响使用，稍后会自动再查`,
    downloading: `正在下载 App ${u.version}…${u.total ? ` ${pct}%（${mb(u.received || 0)} / ${mb(u.total)}）` : ''}`,
    ready: u.waitIdle ? `App 新版本 ${u.version} 已下载：等在跑的执行 AI 做完后自动安装并重启 Awen` : `App 新版本 ${u.version} 已下载、校验通过：空闲时自动安装，也可以现在装`,
    manual: `App 有新版本 ${u.version}：这份 Awen 不是安装包装的，没法自己更新。点下面的按钮打开下载页，下载后运行安装包（设置和配对都保留）`,
    failed: `App 更新失败：${u.error || ''}`,
    applying: '正在安装，Awen 马上重启…',
  }[u.phase] || '';
  $('#uShell').textContent = text;
  $('#uProgress').hidden = u.phase !== 'downloading';
  $('#uProgressBar').style.width = `${pct}%`;
  $('#cancelUpdateBtn').hidden = !(u.phase === 'downloading' || (u.phase === 'ready' && u.waitIdle));
  $('#cancelUpdateBtn').textContent = u.phase === 'downloading' ? '取消下载' : '先不装';
  $('#applyBtn').hidden = !(u.phase === 'manual' || (u.phase === 'ready' && !u.waitIdle));
  $('#applyBtn').textContent = u.phase === 'manual' ? '打开下载页' : '安装新版本（会重启 Awen）';
  $('#applyNowBtn').hidden = !(u.phase === 'ready' && u.waitIdle);
  $('#checkUpdateBtn').disabled = u.phase === 'downloading' || u.phase === 'checking' || u.phase === 'applying';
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
let pairRetry = null;
/** fresh：换一个新的（不接着用手上那个）；note：换新的原因，写在数字下面 */
async function newCode(fresh, note) {
  clearTimeout(pairRetry);
  $('#pairErr').hidden = true;
  $('#code').textContent = '······';
  $('#qr').removeAttribute('src');
  $('#pairWait').textContent = '正在向服务器申请配对码…';
  try {
    const r = await L.pairStart($('#machineName').value, !!fresh);
    $('#code').textContent = `${r.code.slice(0, 3)} ${r.code.slice(3)}`;
    $('#qr').src = r.qr;
    $('#pairWait').textContent = `${note ? `${note}。` : ''}${new Date(r.expiresAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })} 前有效，过期会自动换新的`;
  } catch (err) {
    showPairErr(`连不上服务器：${err.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '')}`);
    $('#pairWait').textContent = '过一会儿自动再试，也可以点“换一个”';
    pairRetry = setTimeout(() => { if (page === 'pairing' && pairTab === 'code') void newCode(); }, 15_000);
  }
}
function showPairErr(t) {
  $('#pairErr').textContent = t;
  $('#pairErr').hidden = false;
}

// ---------------- 环境 ----------------
async function checkEnv() {
  if (!ENV) for (const k of ['runtime', 'claude', 'git']) { $(`#e-${k}`).textContent = '检查中'; $(`#e-${k}-i`).textContent = '…'; }
  const r = await L.checkEnv();
  ENV = r;
  for (const k of ['runtime', 'claude', 'git']) {
    // 各家命令行平级：没装 Claude Code 只是“—”，不算出错（接哪家才要装哪家）
    $(`#e-${k}`).textContent = k === 'claude' && !r.claude.ok ? '没装 · 不接 Claude 就不用装' : r[k].text;
    $(`#e-${k}-i`).innerHTML = r[k].ok ? '<span class="ok">✓</span>' : k === 'claude' ? '<span class="muted">—</span>' : '<span class="warn">!</span>';
    const b = $(`#e-${k}-b`);
    if (b) b.hidden = r[k].ok;
  }
  // 项目页里的 Git（快照、改动、回滚要用）
  $('#p-git').textContent = r.git.ok ? `已装 · ${r.git.text}` : r.git.text;
  $('#p-git-i').innerHTML = r.git.ok ? '<span class="ok">✓</span>' : '<span class="warn">!</span>';
  $('#p-git-b').hidden = r.git.ok;
  renderModels();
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
    return;
  }
  if (t.dataset.login) return busy(t, async () => { await L.agent({ t: 'claude', action: { action: 'login', accountId: t.dataset.login } }); toast('已在浏览器打开 claude.ai，授权后回来'); });
  if (t.dataset.cancel) return busy(t, () => L.agent({ t: 'claude', action: { action: 'cancel_login', accountId: t.dataset.cancel } }));
  if (t.dataset.removeAcct) return busy(t, async () => { if (confirm('从 Awen 移除这个 Claude 账号？')) await L.agent({ t: 'claude', action: { action: 'remove', accountId: t.dataset.removeAcct } }); });
  if (t.dataset.removeProj) return busy(t, async () => { if (confirm('移除这个项目？（只是不让 Awen 用，不删文件）')) { await L.agent({ t: 'remove_project', projectId: t.dataset.removeProj }); toast('已移除'); } });
  switch (act) {
    case 'toPair': wizard = true; return go(S.askDataDir ? 'datadir' : startPage());
    case 'viewOnly': S = await L.setMode('view'); toast('好的，只看网页'); await L.openWeb(); return go('view');
    case 'newCode': return newCode(true);
    case 'redeem': return busy(t, async () => { $('#pairErr').hidden = true; const r = await L.redeem($('#inviteCode').value, $('#machineName').value); onPaired(r); });
    case 'login': return busy(t, async () => { $('#pairErr').hidden = true; const r = await L.login($('#user').value, $('#pass').value, $('#machineName').value); onPaired(r); });
    case 'checkEnv': return busy(t, checkEnv);
    case 'installClaude': return busy(t, async () => { $('#installLog').hidden = false; $('#installLog').textContent = ''; await L.install('claude'); });
    case 'installGit': return busy(t, async () => { $('#installLog').hidden = false; $('#installLog').textContent = ''; await L.install('git'); });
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
    case 'applyUpdate': return busy(t, async () => { S.update = await L.applyUpdate(false); render(); });
    case 'applyUpdateNow': return busy(t, async () => { if (!confirm('现在安装会打断在跑的执行 AI（Awen 重启后它们会自动接着做）。确定现在装？')) return; S.update = await L.applyUpdate(true); render(); });
    case 'cancelUpdate': return busy(t, async () => { S.update = await L.cancelUpdate(); render(); });
    case 'agentUpdate': return busy(t, async () => { await L.agent({ t: 'update_now' }); toast('已开始检查更新：有新版本会下载，空闲时重启'); });
    case 'unpair': return busy(t, async () => { const n = S.status?.running || 0; if (!confirm(`断开${S.username ? `账号「${S.username}」` : '当前账号'}？\n\nAwen 不再用这台电脑，之后可以接到别的账号。${n ? `正在干的 ${n} 件事会停下。` : ''}项目文件不动。`)) return; S = await L.unpair(); toast(S.offline ? '已断开。连不上服务器，原账号里会显示离线' : '已断开'); go(S.mode === 'git' ? 'home' : 'welcome'); });
  }
});
$('#back').onclick = () => go('home');
$('#autostart').onchange = (e) => busy(null, () => L.autostart(e.target.checked));
$('#keepAwake').onchange = (e) => busy(null, () => L.keepAwake(e.target.checked));

// ---------------- 向导完成 ----------------
/** 完成前看一眼还差什么：三家任一家接好、或者有能用的共享就算有模型；Git 给项目做快照用。都只是提示，不拦 */
function setupProblems() {
  const out = [];
  // 电脑端还没起来时拿不到状态，不提示（免得误报）
  if (S?.status && !modelReady().any) out.push({ text: '还没接模型：Claude、ChatGPT、Gemini 接任一家，或者有人把型号共享给你，就能开始干活', go: 'models', btn: '去接一家' });
  if (ENV && !ENV.git.ok) out.push({ text: '没装 Git：项目快照、改动、回滚要用', go: 'projects', btn: '去安装', act: 'installGit' });
  return out;
}

async function finish(force) {
  const box = $('#finishWarn');
  if (!force) {
    await checkEnv(); // 可能刚在别处装好了，重新看一次
    const probs = setupProblems();
    if (probs.length) {
      const noModel = probs.some((p) => p.go === 'models');
      box.className = 'finish-warn soft';
      box.innerHTML = `<b>${noModel ? '还没接模型，先这样也行' : '还没装 Git，先这样也行'}</b>
        <ul>${probs.map((p) => `<li>${esc(p.text)}<span class="link" ${p.act ? `data-act="${p.act}"` : `data-go="${p.go}"`}>${p.btn} ›</span></li>`).join('')}</ul>
        <span>电脑和项目先接上。${noModel ? '等你接好任意一家，或者有人把型号共享给你，就能开始干活——不用再回来走一遍。随时在本机页的「模型」里补，手机上「设置 › AI 模型」也能接 ChatGPT 和 Gemini。' : '装好后在本机页「运行环境」里点“重新检查”。'}</span>
        <button class="btn" data-act="finishAnyway">完成</button>
        ${noModel ? '<button class="btn ghost" data-go="models">回去接一家</button>' : ''}`;
      box.hidden = false;
      $('[data-act="finish"]').hidden = true; // 提示框里有“回去补上 / 稍后再说”，不再留一个“完成”
      return;
    }
  }
  box.hidden = true;
  const on = $('#wizAutostart').checked;
  await L.autostart(on);
  wizard = false;
  const r = modelReady();
  const auto = on ? '（开机会自动启动）' : '（没设开机自动启动）';
  toast(!r.any ? '电脑接好了，再接一家模型就能干活' : !r.own.length ? `设置完成，现在用 ${r.shared[0].owner} 共享的型号干活${auto}` : `设置完成，这台电脑已经可以干活了${auto}`);
  await L.openWeb();
  go('home');
}

function onPaired(r) {
  toast(`已接到账号 ${r.username}：${r.machineName}`);
  wizard = true;
  go('models');
}

L.on('local:state', (s) => { S = s; render(); });
L.on('local:paired', onPaired);
L.on('local:pairFailed', (t) => { if (page !== 'pairing') go('pairing'); showPairErr(t); });
L.on('local:pairRenew', (why) => { if (page === 'pairing' && pairTab === 'code') void newCode(true, why); }); // 不在这页就不用管，回来时会要新的
L.on('local:goto', (p) => go(p));
L.on('local:install', (m) => {
  const log = $('#installLog');
  log.hidden = false;
  if (m.phase === 'log') log.textContent += m.text;
  else if (m.phase === 'start') log.textContent = `开始安装 ${m.what === 'claude' ? 'Claude Code' : 'Git'}…\n`;
  else { log.textContent += `\n${m.text}\n`; toast(m.text); void checkEnv(); }
  // 在模型页里装 Claude Code：进度显示在 Claude 那一组里；在运行环境页装就放回那里
  if (page === 'models') { const b = $('#mClaudeBody'); b.hidden = false; if (log.parentElement !== b) b.appendChild(log); }
  else if (!$('#p-env').contains(log)) $('#e-agy-i').closest('.row').after(log);
  log.scrollTop = log.scrollHeight;
});

(async () => {
  S = await L.get();
  const h = location.hash.slice(1);
  if (h === 'welcome' || h === 'pairing' || ACCOUNT_PAGES.includes(h) || (h === 'datadir' && S.askDataDir)) wizard = true;
  go(h || (hosted() ? 'home' : S.mode === 'view' ? 'view' : firstPage()));
})();
