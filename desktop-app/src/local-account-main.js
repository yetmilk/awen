// “本机”窗口第 1 步的分流（主进程这边）：有邀请链接 → 原地注册并接上这台电脑；没有邀请 → 申请使用。
// 界面在 local-account.js；注册走服务器 /api/pair/signup（复用 /api/signup 的邀请校验和失败限流），申请走 /api/apply。
'use strict';

/** 从邀请链接（https://…/#/invite/<码>）或只有那串码里取出邀请码；认不出返回 '' */
function parseInvite(text, { bare = true } = {}) {
  const s = String(text || '').trim();
  const m = s.match(/#\/invite\/([A-Za-z0-9_-]{20,})/);
  if (m) return m[1];
  return bare && /^[A-Za-z0-9_-]{30,64}$/.test(s) ? s : '';
}

function register(handle, d) {
  handle('local:inviteCheck', async (text) => {
    const token = parseInvite(text);
    if (!token) throw new Error('认不出这是邀请链接：把管理员发的整条链接粘进来（里面有 /#/invite/）');
    const r = await d.apiGet(`/api/invite?token=${encodeURIComponent(token)}`).catch(() => null);
    if (!r) throw new Error('这个邀请链接已经用过或过期了（7 天内有效、只能用一次）。找发给你的人再要一个新的。');
    return { token, expiresAt: r.expiresAt };
  });
  handle('local:signup', async (token, username, password, machineName) => {
    let timezone;
    try { timezone = Intl.DateTimeFormat().resolvedOptions().timeZone; } catch {}
    const r = await d.api('/api/pair/signup', { ...d.deviceInfo(machineName), invite: String(token || ''), username: String(username || ''), password: String(password || ''), timezone });
    d.writeLocal({ applied: null });
    return d.finishPairing(r);
  });
  handle('local:applyOpen', async () => {
    try { return !!(await d.apiGet('/api/apply')).open; } catch { return null; } // null：连不上，界面照样给表单
  });
  handle('local:apply', async (body) => {
    const b = body || {};
    await d.api('/api/apply', { name: String(b.name || ''), contact: String(b.contact || ''), purpose: String(b.purpose || '') });
    d.writeLocal({ applied: { at: Date.now(), contact: String(b.contact || '').slice(0, 80) } });
    return true;
  });
  handle('local:applyReset', () => { d.writeLocal({ applied: null }); return true; });
  // 剪贴板里有 Awen 邀请链接就交给界面提示一键填入（只认带 /#/invite/ 的整条链接）
  handle('local:clipInvite', () => {
    try { return parseInvite(d.clipboard.readText(), { bare: false }) ? d.clipboard.readText().trim().slice(0, 300) : ''; } catch { return ''; }
  });
}

module.exports = { register, parseInvite };
