// 还没配对时（欢迎 / 数据目录 / 配对 / 只看网页）的 App 更新入口：顶上一条“发现新版本 · 立即更新”，底下一行版本号和“检查更新”。
// 配对好以后在本机页“版本与更新”里看（local-ui.js 的 renderShellUpdate），这里不显示。
// 和 local-ui.js 共用全局的 S / page / hosted / busy / toast / esc / L（普通脚本，顶层声明互相看得见）；local-ui.js 的 render() 调 renderUnpairedUpdate()。
'use strict';

const UP_PAGES = ['welcome', 'datadir', 'pairing', 'view', 'account', 'invite', 'apply'];

/** 顶上那条提示：有新版本 / 下载中 / 下好了 / 没装上 才出现；其余返回 null */
function upBanner(u) {
  const v = u.version;
  const mb = (n) => `${(n / 1048576).toFixed(1)} MB`;
  const pct = u.total ? Math.min(100, Math.floor(((u.received || 0) / u.total) * 100)) : 0;
  switch (u.phase) {
    case 'downloading': return { title: `发现新版本 ${v}，正在下载 ${pct}%`, text: `${u.total ? `${mb(u.received || 0)} / ${mb(u.total)}。` : ''}${u.autoInstall ? '下完自动安装并重开 Awen' : '下完就能一键更新'}`, progress: pct };
    case 'ready': return { title: `新版本 ${v} 已下载好`, text: u.waitIdle ? '等在跑的执行 AI 做完后自动安装' : '点“立即更新”装上新版本，Awen 会自动重开', btn: u.waitIdle ? null : '立即更新' };
    case 'manual': return { title: `发现新版本 ${v}`, text: '这份 Awen 是免安装版，没法自己更新：去下载页下载安装包，装上后配对和设置都保留', btn: '去下载页' };
    case 'applying': return { title: '正在安装新版本', text: 'Awen 马上重开…' };
    case 'failed': return v ? { title: `新版本 ${v} 没装上`, text: u.error || '', btn: '重试' } : null;
    case 'latest': return u.available ? { title: `发现新版本 ${u.available}`, text: '点“立即更新”下载并安装，Awen 会自动重开', btn: '立即更新' } : null;
    default: return null;
  }
}

/** 底下那一行：当前版本 + 状态 */
function upFootText(u) {
  const s = { checking: '正在检查更新…', latest: u.available ? '' : '已是最新', unknown: `暂时没查到更新${u.reason ? `（${u.reason}）` : ''}` }[u.phase] || '';
  return `Awen App ${u.current || S.appVersion}${s ? ` · ${s}` : ''}`;
}

function renderUnpairedUpdate() {
  const box = document.querySelector('#upBanner');
  const foot = document.querySelector('#upFoot');
  if (!box || !foot || !S) return;
  const show = !hosted() && UP_PAGES.includes(page);
  const u = S.update || {};
  const b = show ? upBanner(u) : null;
  box.hidden = !b;
  if (b) {
    box.innerHTML = `<div class="grow"><b>${esc(b.title)}</b><span>${esc(b.text)}</span>${b.progress != null ? `<div class="uprogress"><div style="width:${b.progress}%"></div></div>` : ''}</div>${b.btn ? `<button class="btn sm" data-act="upNow">${esc(b.btn)}</button>` : ''}`;
  }
  foot.hidden = !show;
  if (show) {
    const off = u.phase === 'checking' || u.phase === 'downloading' || u.phase === 'applying';
    foot.innerHTML = `<span id="upFootText">${esc(upFootText(u))}</span>${off ? '' : ' · <span class="link" data-act="upCheck">检查更新</span>'}`;
  }
}

document.addEventListener('click', (e) => {
  const t = e.target.closest('[data-act="upCheck"],[data-act="upNow"]');
  if (!t) return;
  if (t.dataset.act === 'upCheck') {
    return busy(t, async () => {
      S.update = { ...S.update, phase: 'checking' };
      renderUnpairedUpdate();
      S.update = await L.checkUpdate();
      if (S.update.phase === 'latest' && !S.update.available) toast('已是最新版本');
      renderUnpairedUpdate();
    });
  }
  return busy(t, async () => { S.update = await L.updateNow(); renderUnpairedUpdate(); });
});
