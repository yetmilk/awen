// Awen 桌面壳（macOS + Windows）：一个只加载远程 Web 界面的窗口，外加托盘、全局快捷键、角标和系统通知。
// 界面代码只在 relay/public 一处维护，网页更新后桌面端刷新即生效，无需重装。
'use strict';

const {
  app, BrowserWindow, Menu, Tray, Notification, dialog, globalShortcut, ipcMain,
  nativeImage, nativeTheme, screen, session, shell, systemPreferences,
} = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const { setupCapture } = require('./capture'); // 快捷收集：剪贴板投进收件箱
const { setupFileOpen, isAppPage } = require('./fileopen'); // 在 Finder 中显示、用编辑器打开、文件预览窗口

const IS_MAC = process.platform === 'darwin';
const IS_WIN = process.platform === 'win32';
const DEBUG = process.env.ERRAND_DEBUG === '1';
const log = (...a) => { if (DEBUG) console.log('[errand]', ...a); };

// 默认连哪台服务器：打包时带上 src/instance.json（这台实例的私有配置，不进公开仓库；格式见 instance.example.json）；
// 没有就连本机开发用的 relay。用户自己在 config.json 里填的 serverUrl 优先。
const DEFAULT_URL = readJson(path.join(__dirname, 'instance.json')).serverUrl || 'http://localhost:8787/';
const APP_ID = 'io.errand.desktop';
const ASSETS = path.join(__dirname, '..', 'assets');
// 页面底色，窗口加载前/标题栏区域用它，和网页连成一片
const BG_LIGHT = '#F4EFE4';
const BG_DARK = '#0F1714';

// 名字决定数据目录（~/Library/Application Support/Errand、%APPDATA%\Errand）和开机启动项，改名为“Awen”后也必须保持 Errand，
// 否则老用户升级后数据和登录都找不到。界面上显示的名字都另外写成“Awen”。
// Mac 的 CFBundleName 也不能改：Electron 按它找“<名字> Helper.app”，改了直接起不来（实测）。
app.setName('Errand');
// 测试用：换一个数据目录（Mac 上 Electron 的数据目录不跟 HOME 环境变量走，测试必须用它隔开，免得碰到真实设置）
const safety = require('./runtime-safety').configure(app);
const local = require('./local'); // 本机干活：配对、向导、“本机”页、Awen 电脑端守护、外壳更新
local.setSafety(safety);
if (IS_WIN) app.setAppUserModelId(APP_ID); // 没有它 Windows 通知不显示、点击也回不到本应用

// ---------- 配置：环境变量 > 用户目录 config.json > 默认值 ----------
function readJson(file) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return {}; }
}
const configFile = path.join(app.getPath('userData'), 'config.json');
const userConfig = readJson(configFile);
const SERVER_URL = new URL(process.env.ERRAND_URL || userConfig.serverUrl || DEFAULT_URL);
const ORIGIN = SERVER_URL.origin;
const SHORTCUT = userConfig.shortcut || (IS_MAC ? 'Alt+Command+E' : 'Control+Alt+E');

function isRelayUrl(u) {
  try { return new URL(u).origin === ORIGIN; } catch { return false; }
}
function openExternalSafe(u) {
  try {
    const p = new URL(u).protocol;
    if (p === 'http:' || p === 'https:' || p === 'mailto:') shell.openExternal(u);
  } catch { /* 无效链接直接忽略 */ }
}

// ---------- 单实例 ----------
if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', (_e, argv) => {
    // 一行命令安装：已经开着的 App 收到 --pair-code 就去兑换
    if (local.pairCodeArg(argv)) void local.handlePairArg(argv);
    else showWindow();
  });
}

let win = null;
let tray = null;
let quitting = false;
let retryTimer = null;

// ---------- 窗口位置/大小记忆 ----------
const stateFile = path.join(app.getPath('userData'), 'window-state.json');
function loadWindowState() {
  const s = readJson(stateFile);
  const state = { width: 1440, height: 900 };
  if (Number.isFinite(s.width) && Number.isFinite(s.height)) {
    state.width = Math.max(1024, s.width);
    state.height = Math.max(700, s.height);
  }
  if (Number.isFinite(s.x) && Number.isFinite(s.y)) {
    // 只有落在某块现存屏幕里时才恢复位置（防止外接屏拔掉后窗口跑到屏幕外）
    const visible = screen.getAllDisplays().some(({ workArea: a }) =>
      s.x + 100 > a.x && s.x < a.x + a.width - 100 && s.y >= a.y - 10 && s.y < a.y + a.height - 100);
    if (visible) { state.x = s.x; state.y = s.y; }
  }
  state.maximized = !!s.maximized;
  return state;
}
let saveTimer = null;
function saveWindowState() {
  if (!win || win.isDestroyed()) return;
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    if (!win || win.isDestroyed() || win.isMinimized() || win.isFullScreen()) return;
    const b = win.getNormalBounds();
    try {
      fs.writeFileSync(stateFile, JSON.stringify({ ...b, maximized: win.isMaximized() }));
    } catch { /* 写不了就算了 */ }
  }, 400);
}

// ---------- 标题栏拖动区与红绿灯避让 ----------
// macOS 用 hiddenInset 标题栏（trafficLightPosition: { x: 16, y: 18 }）：网页铺满整个窗口，左上角是红绿灯。
// 仅在 macOS 桌面端给左栏 #side（宽屏常驻与窄窗抽屉）增加顶部留白避开红绿灯，并让左栏顶部空白区、.bar 和顶部 10px 可拖动；
// 交互元素保持可点，全屏隐藏红绿灯时（html.mac-fs）自动恢复网页默认留白，不影响 Windows 和普通网页版。
const MAC_DRAG_CSS = `
  html::before { content: ""; position: fixed; top: 0; left: 0; right: 0; height: 10px;
    -webkit-app-region: drag; z-index: 2147483647; }
  html:not(.mac-fs) body.desk #side { position: relative; padding-top: 48px; }
  html:not(.mac-fs) body:not(.desk) #side { padding-top: 48px; }
  html:not(.mac-fs) #side::before {
    content: ""; position: absolute; top: 0; left: 0; right: 0; height: 48px;
    -webkit-app-region: drag; }
  .bar { -webkit-app-region: drag; }
  .bar button, .bar a, .bar input, .bar select, .bar textarea, .bar label, .bar summary,
  .bar [role="button"], .bar [tabindex], .bar .chip, .bar .back, .bar .icon-btn {
    -webkit-app-region: no-drag; }
`;

function createWindow() {
  if (win) return; // 主窗口永远只有一个：多建一个的话，“本机”页会留在看不见的那个里
  const st = loadWindowState();
  win = new BrowserWindow({
    width: st.width,
    height: st.height,
    x: st.x,
    y: st.y,
    minWidth: 1024,
    minHeight: 700,
    title: 'Awen',
    show: false,
    backgroundColor: nativeTheme.shouldUseDarkColors ? BG_DARK : BG_LIGHT,
    icon: IS_MAC ? undefined : path.join(ASSETS, 'icon.png'),
    // macOS：隐藏标题栏，红绿灯嵌在网页里；Windows：系统标准标题栏
    ...(IS_MAC ? { titleBarStyle: 'hiddenInset', trafficLightPosition: { x: 16, y: 18 } } : {}),
    autoHideMenuBar: IS_WIN, // Windows 菜单栏默认收起，按 Alt 显示
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
      spellcheck: false,
    },
  });
  if (st.maximized) win.maximize();

  nativeTheme.on('updated', () => {
    if (win && !win.isDestroyed()) win.setBackgroundColor(nativeTheme.shouldUseDarkColors ? BG_DARK : BG_LIGHT);
  });

  win.once('ready-to-show', () => {
    // 开机自动启动（Windows 带 --hidden；Mac 看 wasOpenedAtLogin）时只在托盘待命
    if (!process.argv.includes('--hidden') && !(safety.system && IS_MAC && app.getLoginItemSettings().wasOpenedAtLogin)) win.show();
  });
  for (const ev of ['resize', 'move', 'maximize', 'unmaximize']) win.on(ev, saveWindowState);

  // 关闭 = 隐藏（应用继续运行，WebSocket 保持连接）；只有真正退出时才关
  win.on('close', (e) => {
    if (!quitting) {
      e.preventDefault();
      if (IS_MAC && win.isFullScreen()) {
        win.once('leave-full-screen', () => win.hide());
        win.setFullScreen(false);
      } else {
        win.hide();
      }
      // 第一次关窗口时说一声：接活没停（只说一次）
      if (local.agentInfo().running && local.once('closeHint')) {
        notify({ title: 'Awen 还在后台待命', body: `窗口关了，Awen 留在${IS_MAC ? '菜单栏' : '托盘'}里继续待命。要停止干活：${IS_MAC ? '菜单栏' : '托盘'}图标 → 退出` });
      }
    }
  });
  win.on('closed', () => { win = null; });
  win.on('focus', () => { if (IS_WIN) win.flashFrame(false); });

  const wc = win.webContents;
  const syncMacFullScreen = () => {
    if (!IS_MAC || !win || win.isDestroyed() || !isRelayUrl(wc.getURL())) return;
    wc.executeJavaScript(`document.documentElement.classList.toggle('mac-fs', ${win.isFullScreen()})`).catch(() => {});
  };
  if (IS_MAC) {
    win.on('enter-full-screen', syncMacFullScreen);
    win.on('leave-full-screen', syncMacFullScreen);
  }

  // 只允许在 relay 同源内跳转，其它一律交给系统浏览器；同源的文件地址（PDF、原图）开预览窗口，不把主窗口换掉
  wc.on('will-navigate', (e, url) => {
    if (isAppPage(url, ORIGIN, SERVER_URL.pathname)) return;
    e.preventDefault();
    if (isRelayUrl(url)) fileOpen.openPreview(url);
    else openExternalSafe(url);
  });
  wc.on('will-redirect', (e, url) => {
    if (!isRelayUrl(url)) { e.preventDefault(); openExternalSafe(url); }
  });
  wc.on('will-attach-webview', (e) => e.preventDefault());

  wc.on('did-finish-load', () => {
    const url = wc.getURL();
    log('did-finish-load', url, JSON.stringify(wc.getTitle()));
    if (IS_MAC && isRelayUrl(url)) {
      wc.insertCSS(MAC_DRAG_CSS).catch(() => {});
      syncMacFullScreen();
    }
    // 调试：ERRAND_DEBUG=1 ERRAND_SNAPSHOT=/path/x.png 时，加载完 3 秒后截一张窗口图
    if (DEBUG && process.env.ERRAND_SNAPSHOT) {
      setTimeout(() => {
        if (!win) return;
        win.capturePage().then((img) => {
          fs.writeFileSync(process.env.ERRAND_SNAPSHOT, img.toPNG());
          log('snapshot', process.env.ERRAND_SNAPSHOT);
        }).catch((err) => log('snapshot failed', err.message));
      }, 3000);
    }
  });
  wc.on('did-fail-load', (_e, code, desc, url, isMainFrame) => {
    if (!isMainFrame || code === -3) return; // -3 = 被新的导航中断，不算失败
    log('did-fail-load', code, desc, url);
    win.loadFile(path.join(__dirname, 'offline.html'), { query: { url: SERVER_URL.href, err: desc } });
    clearTimeout(retryTimer);
    retryTimer = setTimeout(() => { if (win) win.loadURL(SERVER_URL.href); }, 5000);
  });
  wc.on('render-process-gone', (_e, d) => {
    log('render-process-gone', d.reason);
    if (d.reason !== 'clean-exit' && win) win.loadURL(SERVER_URL.href);
  });

  win.loadURL(SERVER_URL.href);
}

function showWindow() {
  if (!win) { createWindow(); return; }
  if (win.isMinimized()) win.restore();
  win.show();
  win.focus();
  if (IS_MAC) app.focus({ steal: true });
}
function toggleWindow() {
  if (win && win.isVisible() && win.isFocused()) {
    if (IS_MAC) app.hide(); else win.hide();
  } else {
    showWindow();
  }
}

// ---------- 权限：只对 relay 同源授予以下几种 ----------
const ALLOWED_PERMISSIONS = new Set([
  'notifications', 'clipboard-read', 'clipboard-sanitized-write', 'media', 'fullscreen',
]);
async function askMacMediaAccess(mediaTypes) {
  const kinds = [];
  if (mediaTypes.includes('audio')) kinds.push('microphone');
  if (mediaTypes.includes('video')) kinds.push('camera');
  for (const kind of kinds) {
    const status = systemPreferences.getMediaAccessStatus(kind);
    if (status === 'granted') continue;
    // not-determined 时弹系统框；denied / restricted 时 askForMediaAccess 直接返回 false（要用户去系统设置 → 隐私与安全性里打开）
    const granted = await systemPreferences.askForMediaAccess(kind);
    log('media access', kind, status, granted);
    if (!granted) return false;
  }
  return true;
}
function setupPermissions() {
  const ses = session.defaultSession;
  ses.setPermissionRequestHandler((wc, permission, callback, details) => {
    const url = details.requestingUrl || wc.getURL();
    const ok = ALLOWED_PERMISSIONS.has(permission) && isRelayUrl(url);
    log('permission', permission, url, ok);
    if (ok && permission === 'media' && IS_MAC) {
      // macOS：网页要麦克风 / 摄像头时先过系统隐私授权（第一次弹系统框），系统没给就拒，网页 getUserMedia 得到 NotAllowedError
      askMacMediaAccess(details.mediaTypes || []).then(callback, (e) => { log('media access', e && e.message); callback(false); });
      return;
    }
    callback(ok);
  });
  ses.setPermissionCheckHandler((wc, permission, requestingOrigin) =>
    ALLOWED_PERMISSIONS.has(permission) && isRelayUrl(requestingOrigin || (wc && wc.getURL()) || ''));
}

// ---------- 网页桥：window.errandDesktop ----------
let badgeCount = 0;
function setBadge(n) {
  badgeCount = Math.max(0, Math.min(9999, Math.floor(Number(n) || 0)));
  if (IS_MAC) {
    app.setBadgeCount(badgeCount);
  } else if (IS_WIN && win) {
    if (badgeCount > 0) {
      const name = badgeCount > 9 ? 'badge-more' : `badge-${badgeCount}`;
      win.setOverlayIcon(nativeImage.createFromPath(path.join(ASSETS, `${name}.png`)), `${badgeCount} 个待处理`);
      if (!win.isFocused()) win.flashFrame(true);
    } else {
      win.setOverlayIcon(null, '');
      win.flashFrame(false);
    }
  } else {
    app.setBadgeCount(badgeCount);
  }
  if (tray) {
    if (IS_MAC) tray.setTitle(badgeCount > 0 ? String(badgeCount) : '');
    tray.setToolTip(badgeCount > 0 ? `Awen · ${badgeCount} 个待处理` : 'Awen');
  }
}

const liveNotifications = new Set(); // 持有引用，避免被回收后点击失效
function notify({ title, body, url } = {}) {
  if (!Notification.isSupported()) return;
  const n = new Notification({
    title: String(title || 'Awen').slice(0, 200),
    body: String(body || '').slice(0, 1000),
    silent: false,
  });
  liveNotifications.add(n);
  const drop = () => liveNotifications.delete(n);
  n.on('click', () => {
    drop();
    showWindow();
    if (url && win) {
      let target;
      try { target = new URL(String(url), SERVER_URL).href; } catch { return; }
      if (!isRelayUrl(target)) return;
      // location.assign：只有 # 不同时走网页自己的路由，不整页刷新
      win.webContents.executeJavaScript(`location.assign(${JSON.stringify(target)})`).catch(() => {});
    }
  });
  n.on('close', drop);
  n.on('failed', drop);
  n.show();
}

function fromRelay(event) {
  const url = (event.senderFrame && event.senderFrame.url) || '';
  return isRelayUrl(url);
}
// 只允许主窗口的同源顶层页面打开预定义本机设置。密钥、安装、解除配对仍在本机窗口操作。
function settingsSender(e) {
  if (!win || win.isDestroyed() || e.sender !== win.webContents || e.senderFrame !== win.webContents.mainFrame || !fromRelay(e))
    throw new Error('forbidden');
}
ipcMain.handle('errand:settingsInfo', (e, username) => {
  settingsSender(e);
  return local.settingsInfo(username);
});
ipcMain.handle('errand:openSettings', (e, section) => {
  settingsSender(e);
  if (section === 'logs') return local.openLogs().then(error => { if (error) throw new Error(error); });
  if (section === 'pair') return void local.openPair(); // 登录页的“用 6 位数接这台电脑”（apply.js）
  if (!['env', 'home', 'update', 'key', 'unpair', 'models'].includes(section)) throw new Error('bad section');
  local.openLocal(section);
});
// 网页里点“接上这台电脑”：系统确认框点了才给配对码，网页拿它用当前登录的账号确认，不用人抄 6 位数
ipcMain.handle('errand:pairThis', async (e, username) => {
  settingsSender(e);
  const plan = await local.pairHerePlan();
  const { response, checkboxChecked } = await dialog.showMessageBox(win, {
    message: `把这台电脑接到账号「${String(username).slice(0, 40)}」？`,
    detail: ['接上以后，这个账号可以让 Awen 用这台电脑干活、看它的文件和终端。', ...plan.notes].join('\n\n'),
    ...(plan.askAutostart ? { checkboxLabel: '开机自动启动 Awen', checkboxChecked: plan.autostartOn } : {}),
    buttons: ['接上', '取消'], defaultId: 0, cancelId: 1, noLink: true });
  settingsSender(e);
  return response === 0 ? { code: await local.pairHere(plan, plan.askAutostart && checkboxChecked) } : null;
});
ipcMain.handle('errand:autostart', async (e, on) => {
  settingsSender(e);
  if (typeof on !== 'boolean') throw new Error('bad value');
  const { response } = await dialog.showMessageBox(win, { message: on ? '让 Awen 开机自动启动？' : '关闭 Awen 开机自动启动？',
    buttons: ['取消', '确定'], defaultId: 0, cancelId: 0 });
  settingsSender(e);
  if (response === 1) await local.setAutostart(on);
  return local.autostartEnabled();
});
ipcMain.handle('errand:keepAwake', (e, on) => {
  settingsSender(e);
  if (typeof on !== 'boolean') throw new Error('bad value');
  return local.setKeepAwake(on);
});
ipcMain.on('errand:netOnline', (e) => { if (fromRelay(e)) local.notifyOnline(); });
ipcMain.on('errand:setBadge', (e, n) => { if (fromRelay(e)) setBadge(n); });
ipcMain.on('errand:notify', (e, opts) => { if (fromRelay(e) && opts && typeof opts === 'object') notify(opts); });
ipcMain.on('errand:retry', () => { if (win) win.loadURL(SERVER_URL.href); });
const fileOpen = setupFileOpen({ ipcMain, BrowserWindow, shell, isRelayUrl, openExternalSafe, getWin: () => win, fromMainFrame: settingsSender, log });

// ---------- 菜单 ----------
function buildMenu() {
  const template = [
    ...(IS_MAC ? [{
      label: 'Awen',
      submenu: [
        { role: 'about', label: '关于 Awen' },
        { type: 'separator' },
        { role: 'hide', label: '隐藏 Awen' },
        { role: 'hideOthers', label: '隐藏其他' },
        { role: 'unhide', label: '全部显示' },
        { type: 'separator' },
        { label: '退出 Awen', accelerator: 'Command+Q', click: confirmQuit },
      ],
    }] : [{
      label: '文件',
      submenu: [
        { label: '关闭窗口', accelerator: 'Ctrl+W', click: () => win && win.hide() },
        { label: '退出', accelerator: 'Ctrl+Q', click: confirmQuit },
      ],
    }]),
    {
      label: '编辑',
      submenu: [
        { role: 'undo', label: '撤销' },
        { role: 'redo', label: '重做' },
        { type: 'separator' },
        { role: 'cut', label: '剪切' },
        { role: 'copy', label: '拷贝' },
        { role: 'paste', label: '粘贴' },
        { role: 'pasteAndMatchStyle', label: '粘贴并匹配样式' },
        { role: 'delete', label: '删除' },
        { role: 'selectAll', label: '全选' },
      ],
    },
    {
      label: '显示',
      submenu: [
        { role: 'reload', label: '重新加载' },
        { role: 'forceReload', label: '强制重新加载' },
        { role: 'toggleDevTools', label: '开发者工具' },
        { type: 'separator' },
        { role: 'resetZoom', label: '实际大小' },
        { role: 'zoomIn', label: '放大' },
        { role: 'zoomIn', accelerator: 'CmdOrCtrl+=', visible: false },
        { role: 'zoomOut', label: '缩小' },
        { type: 'separator' },
        { role: 'togglefullscreen', label: '全屏' },
      ],
    },
    {
      label: '窗口',
      submenu: [
        { role: 'minimize', label: '最小化' },
        { role: 'zoom', label: '缩放' },
        ...(IS_MAC ? [
          { role: 'close', label: '关闭窗口' },
          { type: 'separator' },
          { role: 'front', label: '前置全部窗口' },
        ] : []),
      ],
    },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

// ---------- 托盘 / 菜单栏图标 ----------
// 开机自动启动：和“本机”页同一个开关（local.js → autostart.js），勾上时会把旧的 git 方式自启迁过来
function loginItemEnabled() {
  return local.autostartEnabled();
}
function setLoginItem(enabled) {
  void local.setAutostart(enabled).finally(() => tray && tray.setContextMenu(buildTrayMenu()));
}
function buildTrayMenu() {
  return Menu.buildFromTemplate([
    ...local.trayItems(),
    { type: 'separator' },
    { label: '打开 Awen', click: showWindow },
    { label: '开机自动启动', type: 'checkbox', checked: loginItemEnabled(),
      click: (item) => { setLoginItem(item.checked); tray.setContextMenu(buildTrayMenu()); } },
    { label: '防止电脑休眠', type: 'checkbox', checked: local.keepAwakeEnabled(),
      click: (item) => { local.setKeepAwake(item.checked); tray.setContextMenu(buildTrayMenu()); } },
    { type: 'separator' },
    { label: local.agentInfo().running ? '退出（停止干活）' : '退出', click: confirmQuit },
  ]);
}

// ---------- 退出：在接活时先确认（关窗口只是缩到托盘，退出才停接活） ----------
// 只在用户点的“退出”（托盘、菜单、⌘Q / Ctrl+Q）时问；更新重启、关机、kill 走 before-quit，不问
let confirming = false;
async function confirmQuit() {
  const a = local.agentInfo();
  if (!a.running) return app.quit();
  if (confirming) return;
  confirming = true;
  try {
    const where = IS_MAC ? '菜单栏' : '托盘';
    const opts = {
      type: 'warning',
      title: '退出 Awen',
      message: '退出后 Awen 不能再用这台电脑干活',
      detail: `这台电脑会显示离线，你在手机上交代的事不会再交给它${a.busy ? `；正在干的 ${a.busy} 件事会被打断，下次打开 Awen 后自动接着做` : ''}。\n\n只是不想看窗口的话，关掉窗口就行：Awen 会留在${where}里继续待命。`,
      buttons: ['退出（Awen 不再用这台电脑）', '取消'],
      defaultId: 1,
      cancelId: 1,
      noLink: true,
    };
    const r = win && win.isVisible() ? await dialog.showMessageBox(win, opts) : await dialog.showMessageBox(opts);
    if (r.response === 0) app.quit();
  } finally {
    confirming = false;
  }
}
function createTray() {
  const icon = nativeImage.createFromPath(path.join(ASSETS, IS_MAC ? 'trayTemplate.png' : 'tray.png'));
  if (IS_MAC) icon.setTemplateImage(true);
  tray = new Tray(icon);
  tray.setToolTip('Awen');
  tray.setContextMenu(buildTrayMenu());
  // Windows 习惯：单击托盘图标打开窗口
  if (IS_WIN) tray.on('click', showWindow);
}

// ---------- 生命周期 ----------
if (IS_MAC) {
  app.setAboutPanelOptions({ applicationName: 'Awen', applicationVersion: app.getVersion() });
}

app.whenReady().then(() => {
  log('ready', 'url=' + SERVER_URL.href, 'shortcut=' + SHORTCUT);
  setupPermissions();
  buildMenu();
  // 是不是开机自动启动的（Windows 登录项带 --hidden，Mac 看 wasOpenedAtLogin）：要在下面补 --hidden 之前判断
  const atLogin = process.argv.includes('--hidden') || (safety.system && IS_MAC && app.getLoginItemSettings().wasOpenedAtLogin);
  // 先有主窗口再 init：一行命令安装时，init 会把本机页铺在主窗口里（local-embed.js）
  createWindow();
  local.init({ serverUrl: SERVER_URL, log, rebuildTray: () => tray && tray.setContextMenu(buildTrayMenu()), showMain: showWindow, mainWin: () => win, notify, atLogin });
  createTray();
  if (!globalShortcut.register(SHORTCUT, toggleWindow)) log('全局快捷键注册失败（可能被占用）:', SHORTCUT);
  // 快捷收集（capture.js）：剪贴板投进收件箱
  setupCapture({ getWin: () => win, notify, log, shortcut: userConfig.captureShortcut || (IS_MAC ? 'Alt+Command+J' : 'Control+Alt+J') });
  if (DEBUG && process.env.ERRAND_QUIT_AFTER) {
    setTimeout(() => { log('ERRAND_QUIT_AFTER 到时，退出'); app.quit(); }, Number(process.env.ERRAND_QUIT_AFTER));
  }
});

app.on('activate', () => showWindow()); // 点 Dock 图标重新打开
let agentStopped = false;
app.on('before-quit', (e) => {
  quitting = true;
  // 先停接活程序（最多等 5 秒），再真的退出
  if (!agentStopped) {
    e.preventDefault();
    agentStopped = true;
    local.beforeQuit().finally(() => {
      app.quit();
      // 保底：收到 SIGTERM（kill、关机脚本）时，向导还开着的话窗口全关了也走不到 will-quit，主进程会一直留在后台。
      // 接活程序已经停好了，3 秒还没退就直接结束
      setTimeout(() => app.exit(0), 3000).unref();
    });
  }
});
app.on('will-quit', () => globalShortcut.unregisterAll());
// 窗口只是隐藏，不会触发 window-all-closed；保底不退出
app.on('window-all-closed', () => {});

// 网页不能开新窗口：Awen 界面本身的链接在主窗口打开，同源的文件（PDF、原图）开预览窗口，其它交给系统浏览器
app.on('web-contents-created', (_e, contents) => {
  contents.setWindowOpenHandler(({ url }) => {
    if (isAppPage(url, ORIGIN, SERVER_URL.pathname) && win) win.webContents.loadURL(url);
    else if (isRelayUrl(url)) fileOpen.openPreview(url);
    else openExternalSafe(url);
    return { action: 'deny' };
  });
});
