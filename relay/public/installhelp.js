'use strict';

// ============ 第一次打开被系统拦住时怎么办（分步图解） ============
// 安装包没有 Apple / 微软的签名，第一次打开系统会拦一下。这里按 Mac / Windows 分开，一步一图（示意图，不是真实截图）告诉用户点哪里。
// 用在“设置 → 添加电脑”（pairing.js 的第 1 步，点下载之前就能看到）。
//
// 可复用：内容全在 INSTALL_HELP（纯数据），画法在 installHelpHtml(opts)。别的页面（比如下载页）要用：
//   引入 /installhelp.js（和 style.css 末尾“分步图解”那一块样式），在页面里放 AwenInstallHelp.html({ os: 'mac' | 'win' })。
//   切换 Mac / Windows 的点击由本文件自己处理（data-ih-os），不依赖 app.js。
// Mac 版 App 在“应用程序”里的名字是 Errand（打包配置的 productName），所以示意图和命令里用 Errand。

const MAC_APP_NAME = 'Errand'; // 打包配置的 productName（系统里的真实名字，改名前不能动）

const INSTALL_HELP = {
  macApp: MAC_APP_NAME,
  mac: {
    label: 'Mac',
    intro: '安装包没有 Apple 的签名，第一次打开 macOS 会拦一下。照着点 3 下，只有第一次要这样。',
    steps: [
      { title: '打开下载的 dmg，把 Awen 拖进“应用程序”', note: `Awen 电脑端在 Mac 上显示的名字是“${MAC_APP_NAME}”，下面提示里的 ${MAC_APP_NAME} 就是它。`, fig: 'macDmg' },
      { title: '双击打开，弹出“未打开”提示时，点“完成”', note: '不要点“移到废纸篓”。', fig: 'macBlocked' },
      { title: '打开“系统设置 → 隐私与安全性”，往下翻到“安全性”，点“仍要打开”', note: '再输一次开机密码（或按指纹），之后就能正常打开了。', fig: 'macSettings' },
    ],
    damaged: {
      title: '提示“已损坏，无法打开”？',
      fig: 'macDamaged',
      text: '不是真的坏了，是从网上下载的文件带着“隔离标记”。打开“终端”（启动台 → 其他 → 终端），粘贴下面这一行，回车，再打开就好：',
      cmd: 'xattr -dr com.apple.quarantine /Applications/Errand.app',
    },
  },
  win: {
    label: 'Windows',
    intro: '安装包没有微软认证的签名，Windows 的 SmartScreen 第一次会拦一下。照着点 3 下，只有第一次要这样。',
    steps: [
      { title: '浏览器提示“不常被下载”时，点“保留”', note: 'Edge 里要先点“…”再点“保留”。没出现就跳过这步。', fig: 'winBrowser' },
      { title: '运行安装包，弹出蓝色的“Windows 已保护你的电脑”，点“更多信息”', fig: 'winSmart1' },
      { title: '再点“仍要运行”', note: '之后正常安装，装好会自动打开。', fig: 'winSmart2' },
    ],
  },
  stuck: '还是打不开？用下面第 3 步的“一行命令安装”：在终端里粘贴运行，系统不会拦，装好自动接到你的账号。',
};

const IH = { os: '' };

/** 示意图：用 HTML 画个简化的系统窗口，要点的按钮标黄 */
function ihFig(kind) {
  const app = INSTALL_HELP.macApp;
  const icon = '<span class="ihf-app"><img src="/icon.svg" alt=""></span>';
  const F = {
    macDmg: `<div class="ihf ihf-mac ihf-dmg">${icon}<span class="ihf-arrow">→</span><span class="ihf-folder">应用程序</span></div>`,
    macBlocked: `<div class="ihf ihf-mac">${icon}<b>未打开“${app}”</b><span>Apple 无法验证“${app}”是否包含可能危害 Mac 安全或泄漏隐私的恶意软件。</span><div class="ihf-bt"><i>移到废纸篓</i><i class="hl">完成</i></div></div>`,
    macSettings: `<div class="ihf ihf-set"><div class="ihf-side"><i>通用</i><i>外观</i><i>…</i><i class="on">隐私与安全性</i><i>桌面与程序坞</i></div><div class="ihf-main"><b>安全性</b><span>允许以下来源的应用程序：App Store 与已知开发者</span><div class="ihf-row"><span>已阻止“${app}”以保护 Mac。</span><i class="hl">仍要打开</i></div></div></div>`,
    macDamaged: `<div class="ihf ihf-mac">${icon}<b>“${app}”已损坏，无法打开。</b><span>你应该将它移到废纸篓。</span><div class="ihf-bt"><i>取消</i><i>移到废纸篓</i></div></div>`,
    winBrowser: `<div class="ihf ihf-bar"><span>Awen-Setup.exe 不常被下载，可能有危险</span><i class="hl">保留</i><i>删除</i></div>`,
    winSmart1: `<div class="ihf ihf-win"><b>Windows 已保护你的电脑</b><span>Microsoft Defender SmartScreen 阻止了无法识别的应用启动。运行此应用可能会导致你的电脑存在风险。</span><u class="hl">更多信息</u><div class="ihf-bt"><i>不运行</i></div></div>`,
    winSmart2: `<div class="ihf ihf-win"><b>Windows 已保护你的电脑</b><span>应用：Awen-Setup-x64.exe<br>发布者：未知发布者</span><div class="ihf-bt"><i class="hl">仍要运行</i><i>不运行</i></div></div>`,
  };
  return F[kind] ?? '';
}

const ihEsc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

function ihOsBody(key) {
  const d = INSTALL_HELP[key];
  const steps = d.steps.map((s, i) => `<li class="ih-step"><div class="ih-t"><span class="ih-n">${i + 1}</span><b>${ihEsc(s.title)}</b></div>
      ${s.note ? `<p class="muted small">${ihEsc(s.note)}</p>` : ''}<div class="ih-fig">${ihFig(s.fig)}</div></li>`).join('');
  const dm = d.damaged
    ? `<details class="ih-damaged"><summary>${ihEsc(d.damaged.title)}</summary>
        <div class="ih-dm-body"><div class="ih-fig">${ihFig(d.damaged.fig)}</div><div><p class="small">${ihEsc(d.damaged.text)}</p>
        <div class="ih-cmd"><code>${ihEsc(d.damaged.cmd)}</code><button type="button" class="small-btn ghost" data-ih-copy="${ihEsc(d.damaged.cmd)}">复制</button></div></div></div></details>`
    : '';
  return `<p class="small ih-intro">${ihEsc(d.intro)}</p><ol class="ih-steps">${steps}</ol>${dm}`;
}

/**
 * 分步图解的 HTML。opts.os：先显示哪个系统（'mac' | 'win'，默认按浏览器猜，猜不出用 Mac）；
 * opts.stuck：最后要不要带“还是打不开”那句（默认带）。
 */
function installHelpHtml(opts = {}) {
  const ua = navigator.userAgent;
  const guess = /Windows/.test(ua) ? 'win' : 'mac';
  const os = IH.os || (opts.os === 'win' || opts.os === 'mac' ? opts.os : guess);
  const tab = (k) => `<button type="button" role="tab" class="ih-tab${os === k ? ' on' : ''}" data-ih-os="${k}" aria-selected="${os === k}">${INSTALL_HELP[k].label}</button>`;
  return `<div class="ih" data-os="${os}">
    <div class="ih-head"><b class="ih-title">第一次打开会被系统拦一下，这样点</b><div class="ih-tabs" role="tablist">${tab('mac')}${tab('win')}</div></div>
    <div class="ih-pane" data-ih-pane="mac"${os === 'mac' ? '' : ' hidden'}>${ihOsBody('mac')}</div>
    <div class="ih-pane" data-ih-pane="win"${os === 'win' ? '' : ' hidden'}>${ihOsBody('win')}</div>
    ${opts.stuck === false ? '' : `<p class="muted small ih-stuck">${ihEsc(INSTALL_HELP.stuck)}</p>`}
    <p class="muted small ih-cap">图是示意，实际界面随系统版本略有不同。</p></div>`;
}

document.addEventListener('click', (e) => {
  const t = e.target.closest('[data-ih-os],[data-ih-copy]');
  if (!t) return;
  e.preventDefault();
  if (t.dataset.ihCopy != null) {
    const text = t.dataset.ihCopy;
    if (typeof copyText === 'function') return void copyText(text);
    return void navigator.clipboard?.writeText(text);
  }
  const os = t.dataset.ihOs;
  IH.os = os; // 记住选择：页面重画后还停在这个系统
  const box = t.closest('.ih');
  box.dataset.os = os;
  box.querySelectorAll('[data-ih-os]').forEach((b) => { b.classList.toggle('on', b.dataset.ihOs === os); b.setAttribute('aria-selected', String(b.dataset.ihOs === os)); });
  box.querySelectorAll('[data-ih-pane]').forEach((p) => { p.hidden = p.dataset.ihPane !== os; });
});

window.AwenInstallHelp = { data: INSTALL_HELP, html: installHelpHtml };
