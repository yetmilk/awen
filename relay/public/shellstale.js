// 桌面 App 外壳太旧、自己又没更新上（relay/src/shellstale.ts 判断，MachineInfo.appStale）：
// - 就在这台电脑的 Awen 里看：顶上一条，点「去更新」打开本机的更新页（老外壳也有这个入口）；
// - 手机 / 别的电脑上看：设置 → 电脑 里那台电脑有一行「桌面 App」：版本、是不是最新、更新到哪一步、没装上的原因，落后时能点「更新」。
// 用 app.js 的全局（S、esc、toast、request）和 settings.js 的 setRow、warnTxt。
(() => {
  const HIDE = 'awen-shell-stale-hide';
  const desktop = window.errandDesktop;
  let here = null; // 正在用的这台电脑（errandDesktop.settingsInfo）

  /** 设置里那台电脑的「桌面 App」一行 */
  function row(m) {
    if (!m.appVersion) return ['launchd', 'windows', 'windows-old', 'manual'].includes(m.managed) ? setRow('桌面 App', '没有用桌面 App（源码方式运行）') : '';
    const behind = !!m.appNote;
    const sub = [`版本 ${esc(m.appVersion)}`, behind ? `最新是 ${esc(m.appLatest || '')}` : m.appLatest ? '最新' : '', behind ? (m.appStale ? warnTxt(esc(m.appNote)) : esc(m.appNote)) : ''].filter(Boolean).join(' · ');
    const busy = /^正在/.test(m.appNote || '');
    return setRow('桌面 App', sub, behind && m.online && m.appPush && !busy ? `<button class="small-btn" data-ss-up="${esc(m.id)}">更新</button>` : '');
  }
  window.AwenShellStale = { row };
  document.addEventListener('click', async (e) => {
    const b = e.target.closest('[data-ss-up]');
    if (!b) return;
    b.disabled = true;
    try {
      await request({ t: 'update_shell', reqId: '', machineId: b.dataset.ssUp });
      toast('已经让它更新：下好后，等手上的活做完自动装');
    } catch (err) { toast(err.message, 'err'); }
    b.disabled = false;
  });
  if (!desktop?.settingsInfo || !desktop.openSettings || window.Awen?.embed) return;

  function bar() {
    let el = document.getElementById('shell-stale-bar');
    const off = document.getElementById('sup-off') ?? [...(document.querySelector('main.page.home')?.children ?? [])].find((x) => x !== el && x.id !== 'ph-bar');
    const m = here?.machineId && S.machines.find((x) => x.id === here.machineId);
    let until = 0;
    try { until = Number(localStorage.getItem(HIDE)) || 0; } catch {}
    if (!off || !m?.appStale || Date.now() < until) return void el?.remove();
    if (!el) {
      el = document.createElement('div');
      el.id = 'shell-stale-bar';
      el.className = 'ph-bar';
      el.innerHTML = '<span>这台电脑的 Awen App 太旧，没能自己更新，更新后才有防休眠等新功能</span><button type="button" class="small-btn" data-ss="go">去更新</button><button type="button" class="link-btn" data-ss="hide" aria-label="明天再说">✕</button>';
    }
    if (off.previousElementSibling !== el) off.before(el);
  }
  async function refresh() {
    try { here = S.token ? await desktop.settingsInfo(S.me?.username ?? (await api('/api/me')).account.username) : null; } catch { here = null; }
    bar();
  }
  document.addEventListener('click', (e) => {
    const t = e.target.closest('[data-ss]');
    if (!t) return;
    if (t.dataset.ss === 'hide') {
      try { localStorage.setItem(HIDE, String(Date.now() + 24 * 3600_000)); } catch {}
      return bar();
    }
    desktop.openSettings('update').catch(() => toast('没打开更新页，请从 Awen 托盘菜单里点「检查更新」', 'err'));
  });
  setInterval(bar, 1000);
  setInterval(() => void refresh(), 30_000);
  void refresh();
})();
