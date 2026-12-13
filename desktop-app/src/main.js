// Awen 桌面壳（macOS + Windows）：一个只加载远程 Web 界面的窗口，外加托盘、全局快捷键、角标和系统通知。
// 界面代码只在 relay/public 一处维护，网页更新后桌面端刷新即生效，无需重装。
'use strict';

const {
  app, BrowserWindow, Menu, Tray, Notification, globalShortcut, ipcMain,
  nativeImage, nativeTheme, screen, session, shell,
} = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const local = require('./local'); // 本机接活：配对、向导、“本机”页、接活程序守护、外壳更新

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
if (process.env.ERRAND_USER_DATA) app.setPath('userData', path.resolve(process.env.ERRAND_USER_DATA));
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

// ---------- 标题栏拖动区 ----------
// macOS 用 hiddenInset 标题栏：网页铺满整个窗口，左上角是红绿灯。
// 这里给网页顶栏 .bar 和顶部 10px 加上可拖动区域，按钮/输入框等保持可点；不改网页自身布局。
const MAC_DRAG_CSS = `
  html::before { content: ""; position: fixed; top: 0; left: 0; right: 0; height: 10px;
    -webkit-app-region: drag; z-index: 2147483647; }
  .bar { -webkit-app-region: drag; }
  .bar button, .bar a, .bar input, .bar select, .bar textarea, .bar label, .bar summary,
  .bar [role="button"], .bar [tabindex], .bar .chip, .bar .back, .bar .icon-btn {
    -webkit-app-region: no-drag; }
`;

function createWindow() {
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
    if (!process.argv.includes('--hidden') && !(IS_MAC && app.getLoginItemSettings().wasOpenedAtLogin)) win.show();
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
    }
  });
  win.on('closed', () => { win = null; });
  win.on('focus', () => { if (IS_WIN) win.flashFrame(false); });

  const wc = win.webContents;

  // 只允许在 relay 同源内跳转，其它一律交给系统浏览器
  wc.on('will-navigate', (e, url) => {
    if (isRelayUrl(url)) return;
    e.preventDefault();
    openExternalSafe(url);
  });
  wc.on('will-redirect', (e, url) => {
    if (!isRelayUrl(url)) { e.preventDefault(); openExternalSafe(url); }
  });
  wc.on('will-attach-webview', (e) => e.preventDefault());

  wc.on('did-finish-load', () => {
    const url = wc.getURL();
    log('did-finish-load', url, JSON.stringify(wc.getTitle()));
    if (IS_MAC && isRelayUrl(url)) wc.insertCSS(MAC_DRAG_CSS).catch(() => {});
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
function setupPermissions() {
  const ses = session.defaultSession;
  ses.setPermissionRequestHandler((wc, permission, callback, details) => {
    const url = details.requestingUrl || wc.getURL();
    const ok = ALLOWED_PERMISSIONS.has(permission) && isRelayUrl(url);
    log('permission', permission, url, ok);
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
ipcMain.on('errand:setBadge', (e, n) => { if (fromRelay(e)) setBadge(n); });
ipcMain.on('errand:notify', (e, opts) => { if (fromRelay(e) && opts && typeof opts === 'object') notify(opts); });
ipcMain.on('errand:retry', () => { if (win) win.loadURL(SERVER_URL.href); });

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
        { role: 'quit', label: '退出 Awen' },
      ],
    }] : [{
      label: '文件',
      submenu: [
        { label: '关闭窗口', accelerator: 'Ctrl+W', click: () => win && win.hide() },
        { label: '退出', accelerator: 'Ctrl+Q', click: () => app.quit() },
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
    { type: 'separator' },
    { label: '退出', click: () => app.quit() },
  ]);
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
  // 只有第一次打开（还没选接活 / 只看网页）、或者一行命令安装时，先出向导，网页窗口隐藏着
  // 是不是开机自动启动的（Windows 登录项带 --hidden，Mac 看 wasOpenedAtLogin）：要在下面补 --hidden 之前判断
  const atLogin = process.argv.includes('--hidden') || (IS_MAC && app.getLoginItemSettings().wasOpenedAtLogin);
  const first = local.init({ serverUrl: SERVER_URL, log, rebuildTray: () => tray && tray.setContextMenu(buildTrayMenu()), showMain: showWindow, atLogin });
  if (first.firstRun || local.pairCodeArg(process.argv)) process.argv.push('--hidden');
  createWindow();
  createTray();
  if (!globalShortcut.register(SHORTCUT, toggleWindow)) log('全局快捷键注册失败（可能被占用）:', SHORTCUT);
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

// 网页不能开新窗口：同源链接在主窗口打开，其它交给系统浏览器
app.on('web-contents-created', (_e, contents) => {
  contents.setWindowOpenHandler(({ url }) => {
    if (isRelayUrl(url) && win) win.webContents.loadURL(url);
    else openExternalSafe(url);
    return { action: 'deny' };
  });
});
