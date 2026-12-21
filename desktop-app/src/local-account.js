// “本机”窗口第 1 步：先有账号，再接电脑（Awen 是邀请制）。
// 先问“你有 Awen 账号吗”：有账号 → 原来的配对页；有邀请链接 → 原地注册并接上这台电脑，直接进第 2 步；都没有 → 申请使用（服务器关了申请就只说去要邀请链接）。
// 和 local-ui.js 共用全局的 S / L / $ / go / onPaired / esc（普通脚本，顶层声明互相看得见）；主进程那边见 local-account-main.js。
'use strict';

const ACCOUNT_PAGES = ['account', 'invite', 'apply'];
const AC = { token: '', expiresAt: 0, clip: '' };
const acMsg = (err) => String(err?.message || err).replace(/^Error invoking remote method '[^']+': (Error: )?/, '');
const acErr = (sel, t) => { const e = $(sel); e.textContent = t || ''; e.hidden = !t; };

function enterAccount(p) {
  if (p === 'account') {
    const a = S?.applied;
    $('#acApplied').hidden = !a;
    if (a) $('#acApplied').innerHTML = `<b>申请已经交上去了</b>${new Date(a.at).toLocaleDateString()} 提交${a.contact ? `，管理员会联系 ${esc(a.contact)}` : ''}。拿到邀请链接后选“我有邀请链接”粘进来。`;
  }
  if (p === 'invite') {
    acErr('#ivErr'); acErr('#ivErr2');
    $('#ivPaste').hidden = false;
    $('#ivForm').hidden = true;
    void checkClip();
  }
  if (p === 'apply') void enterApply();
}

/** 剪贴板里有邀请链接：提示一键填入 */
async function checkClip() {
  if (page !== 'invite' || !$('#ivForm').hidden) return;
  AC.clip = (await L.clipInvite().catch(() => '')) || '';
  const show = !!AC.clip && AC.clip !== $('#ivLink').value.trim();
  $('#ivClip').hidden = !show;
  if (show) $('#ivClipText').textContent = AC.clip.length > 60 ? `${AC.clip.slice(0, 57)}…` : AC.clip;
}
window.addEventListener('focus', () => void checkClip());

async function enterApply() {
  const a = S?.applied;
  $('#apDone').hidden = !a;
  $('#apForm').hidden = true;
  $('#apClosed').hidden = true;
  acErr('#apErr');
  if (a) { $('#apDoneText').textContent = `管理员批了会把注册链接发到 ${a.contact || '你留的联系方式'}。`; return; }
  const open = await L.applyOpen().catch(() => null); // null：连不上，照样给表单（提交时再报错）
  if (page !== 'apply' || S?.applied) return;
  $('#apForm').hidden = open === false;
  $('#apClosed').hidden = open !== false;
}

async function acCheckInvite(btn) {
  acErr('#ivErr');
  btn.disabled = true;
  try {
    const r = await L.inviteCheck($('#ivLink').value);
    AC.token = r.token;
    AC.expiresAt = r.expiresAt;
    $('#ivOk').innerHTML = `<b>邀请有效</b>${esc(new Date(r.expiresAt).toLocaleString([], { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' }))} 前可用。设个用户名和密码，这台电脑会一起接上。`;
    if (!$('#ivMachine').value) $('#ivMachine').value = $('#machineName').value || S?.hostname || '';
    $('#ivPaste').hidden = true;
    $('#ivForm').hidden = false;
    $('#ivUser').focus();
  } catch (err) {
    acErr('#ivErr', acMsg(err));
  } finally { btn.disabled = false; }
}

async function acSignup(btn) {
  acErr('#ivErr2');
  const u = $('#ivUser').value.trim();
  const p = $('#ivPass').value;
  if (!u) return acErr('#ivErr2', '先填个用户名');
  if (p.length < 8) return acErr('#ivErr2', '密码至少 8 位');
  if (p !== $('#ivPass2').value) return acErr('#ivErr2', '两次输的密码不一样');
  btn.disabled = true;
  try {
    const r = await L.signup(AC.token, u, p, $('#ivMachine').value);
    $('#ivPass').value = $('#ivPass2').value = '';
    onPaired(r); // local-ui.js：提示一句、进第 2 步“接入模型”
  } catch (err) {
    const m = acMsg(err);
    // 邀请在这期间失效了：退回粘贴那一步
    if (/邀请/.test(m)) { $('#ivForm').hidden = true; $('#ivPaste').hidden = false; acErr('#ivErr', m); }
    else acErr('#ivErr2', m);
  } finally { btn.disabled = false; }
}

async function acApply(btn) {
  acErr('#apErr');
  const name = $('#apName').value.trim();
  const contact = $('#apContact').value.trim();
  if (!name) return acErr('#apErr', '请填写怎么称呼你');
  if (contact.length < 3) return acErr('#apErr', '请填写联系方式（微信 / 邮箱 / 手机），管理员要靠它把注册链接发给你');
  btn.disabled = true;
  try {
    await L.apply({ name, contact, purpose: $('#apPurpose').value.trim() });
    S = await L.get();
    await enterApply();
  } catch (err) {
    acErr('#apErr', acMsg(err));
  } finally { btn.disabled = false; }
}

document.addEventListener('click', async (e) => {
  const t = e.target.closest('[data-act]');
  if (!t) return;
  switch (t.dataset.act) {
    case 'ivUseClip': $('#ivLink').value = AC.clip; $('#ivClip').hidden = true; return acCheckInvite(t);
    case 'ivCheck': return acCheckInvite(t);
    case 'ivSignup': return acSignup(t);
    case 'apSubmit': return acApply(t);
    case 'apAgain': await L.applyReset(); S = await L.get(); return enterApply();
  }
});
document.addEventListener('keydown', (e) => {
  if (e.key !== 'Enter') return;
  if (e.target.id === 'ivLink') return void acCheckInvite($('[data-act=ivCheck]'));
  if (['ivUser', 'ivPass', 'ivPass2', 'ivMachine'].includes(e.target.id)) return void acSignup($('[data-act=ivSignup]'));
});
