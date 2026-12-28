// 就在 Awen 电脑端里看网页时：把“正在用的这台电脑”接到当前账号，点一下就行，不用找 6 位数、也不分是不是第一次打开。
// 出现在三处：聊天顶上一条（没接上才有，能关掉）、「设置 → 电脑」和「添加电脑」页、聊天里「把电脑接进来」那张卡（onboard.js）。
// 新版电脑端：errandDesktop.pairThis 弹系统确认框 → 给出配对码 → 这里用当前登录的账号确认。旧版电脑端没有 pairThis：打开它自己的本机页。
// 用 app.js 的全局（S、api、esc、toast）。状态变了发 awen-pair-here 事件，用到它的地方重画。
(() => {
  const desktop = window.errandDesktop;
  const HIDE = 'awen-pair-here-hide';
  let info = null; // errandDesktop.settingsInfo 的结果
  let me = null; // { token, username }：app.js 不是每条路都先拉账号（S.me 可能一直空着）
  let busy = false;
  let last = '';
  let missingAt = 0; // 本机记着接在这个账号上，可账号里没有它（离线时被断开了）：从什么时候开始的

  /** open 没接（含选过“只看网页”）；other 接在别的账号上；git 源码版、接在别的账号上；空 = 不在电脑端里 / 已经接在这个账号上 / 还不知道 */
  function kind() {
    if (!info) return '';
    if (!info.mode || info.mode === 'view') return 'open';
    if (info.mode === 'agent' && !info.machineId) return 'other';
    if (info.mode === 'agent') return missingAt && Date.now() - missingAt > 15_000 ? 'open' : ''; // 刚接上的要几秒才出现，等一等
    return info.machineId && !S.machines.some((m) => m.id === info.machineId) ? 'git' : '';
  }

  const btn = () => `<button type="button" class="small-btn" data-ph="pair"${busy ? ' disabled' : ''}>${busy ? '正在接…' : ['other', 'git'].includes(kind()) ? '改接到当前账号' : '接上这台电脑'}</button>`;

  function html() {
    const k = kind();
    if (!k) return '';
    // 旧版 App 不会改接源码版：先更新，或者从原账号断开
    if (k === 'git' && !info.rebind) return `<div class="ph-card" data-ph-card><b>你正在用的这台电脑接在别的账号上</b><p class="muted small">先把 Awen App 更新到最新，这里就能直接改接。也可以在原账号的「设置 → 电脑」里断开它，再到这里填那边给的 6 位数。</p></div>`;
    const other = k !== 'open';
    return `<div class="ph-card" data-ph-card><b>你正在用的这台电脑${other ? '接在别的账号上' : '还没接上'}</b>
      <p class="muted small">点一下就接到当前账号，不用填 6 位数。${other ? '原来那个账号就不能再用它干活了。' : ''}</p>${btn()}</div>`;
  }

  /** 顶上那一条：聊天里放在 app.js 画的 #sup-off 前面；还没聊天的主页（会话列表）放最前 */
  function bar() {
    let el = document.getElementById('ph-bar');
    const off = document.getElementById('sup-off') ?? [...(document.querySelector('main.page.home')?.children ?? [])].find((x) => x !== el);
    if (!off) return void el?.remove();
    let hidden = false;
    try { hidden = localStorage.getItem(HIDE) === '1'; } catch {}
    const inChat = !!document.querySelector('[data-fr-pair]:not(.ok)'); // 聊天里已经有那张卡
    if (kind() !== 'open' || hidden || inChat) return void el?.remove();
    const h = `<span>这台电脑还没接上，Awen 用不了它干活</span>${btn()}<button type="button" class="link-btn" data-ph="hide" aria-label="不再提示">✕</button>`;
    if (!el) { el = document.createElement('div'); el.id = 'ph-bar'; el.className = 'ph-bar'; }
    if (el.dataset.h !== h) { el.dataset.h = h; el.innerHTML = h; }
    el.classList.toggle('solo', !S.machines.length); // 一台电脑都没有时，下面那条“还没有接入电脑”就不重复说了
    if (off.previousElementSibling !== el) off.before(el); // 页面重画会把它带走，下一秒补回来
  }

  function changed() {
    const now = `${kind()}|${busy}`;
    if (now !== last) { last = now; window.dispatchEvent(new Event('awen-pair-here')); }
    bar();
  }

  async function refresh() {
    try {
      if (!S.token) me = null;
      else if (S.me?.username) me = { token: S.token, username: S.me.username };
      else if (me?.token !== S.token) me = { token: S.token, username: (await api('/api/me')).account.username };
      info = me ? await desktop.settingsInfo(me.username) : null;
    } catch { info = null; }
    const missing = info?.mode === 'agent' && info.machineId && S.gotState && !S.machines.some((m) => m.id === info.machineId);
    missingAt = missing ? missingAt || Date.now() : 0;
    changed();
  }

  async function pair() {
    if (!desktop.pairThis) return desktop.openSettings('home'); // 旧版：本机页里点「有账号」出 6 位数
    busy = true;
    changed();
    try {
      const r = await desktop.pairThis(me.username);
      if (r?.code) {
        const m = await api('/api/pair/confirm', { code: r.code, machineName: '' });
        toast(`接上「${m.machineName}」了`);
      }
    } finally {
      busy = false;
      await refresh();
    }
  }

  window.AwenPairHere = { html, kind };
  if (!desktop?.settingsInfo || !desktop.openSettings || window.Awen?.embed) return;
  document.addEventListener('click', (e) => {
    const t = e.target.closest('[data-ph]');
    if (!t) return;
    e.preventDefault();
    if (t.dataset.ph === 'hide') {
      try { localStorage.setItem(HIDE, '1'); } catch {}
      toast('好，要接的时候到「设置 → 电脑」');
      return bar();
    }
    void pair().catch((err) => toast(String(err.message || err).replace(/^Error invoking remote method '[^']+': (Error: )?/, ''), 'err'));
  });
  setInterval(bar, 1000);
  setInterval(() => void refresh(), 3000);
  void refresh();
})();
