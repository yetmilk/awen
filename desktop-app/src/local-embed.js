// “本机”页收进主窗口（2026-12-22）：以前托盘「本机设置…」、网页设置里点本机项都会弹第二个独立小窗口「Awen · 本机」，
// 桌面上同时摆着两个 Awen 窗口。现在 local.html 作为主窗口里的一层（WebContentsView）铺满内容区，
// 顶上「‹ 回到 Awen」/ Esc 收起，回到下面原样开着的网页；永远只有一个窗口。
// local.js 只调 embed()，拿到的对象和以前的 BrowserWindow 用法一样（webContents / isDestroyed / isVisible / show / focus）。
'use strict';

const { WebContentsView } = require('electron');

/**
 * 在主窗口 win 里铺一层 local.html。
 * opts：{ win 主窗口, preload, file, hash, isMac, onClosed }
 */
function embed({ win, preload, file, hash, isMac, onClosed }) {
  const view = new WebContentsView({ webPreferences: { preload, contextIsolation: true, nodeIntegration: false, sandbox: true, backgroundThrottling: false } });
  view.setBackgroundColor('#F4EFE4');
  let dead = false;
  const fit = () => {
    if (dead || win.isDestroyed()) return;
    const [width, height] = win.getContentSize();
    view.setBounds({ x: 0, y: 0, width, height });
  };
  const finish = () => {
    if (dead) return;
    dead = true;
    if (!win.isDestroyed()) {
      win.removeListener('resize', fit);
      try { win.contentView.removeChildView(view); } catch {}
      // 键盘焦点还给下面的网页
      try { win.webContents.focus(); } catch {}
    }
    try { if (!view.webContents.isDestroyed()) view.webContents.close(); } catch {}
    if (onClosed) onClosed();
  };
  win.on('resize', fit);
  win.once('closed', finish);
  view.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  view.webContents.on('will-navigate', (e) => e.preventDefault());
  // 先挂进窗口、定好大小再加载
  win.contentView.addChildView(view);
  fit();
  view.webContents.loadFile(file, { hash: hash || undefined, query: isMac ? { embed: '1', mac: '1' } : { embed: '1' } });
  view.webContents.once('did-finish-load', () => { if (!dead) view.webContents.focus(); });
  return {
    embedded: true,
    window: win,
    webContents: view.webContents,
    isDestroyed: () => dead || view.webContents.isDestroyed(),
    isVisible: () => !dead && !win.isDestroyed() && win.isVisible(),
    show() {
      if (dead || win.isDestroyed()) return;
      if (win.isMinimized()) win.restore();
      win.show();
    },
    focus() {
      if (dead || win.isDestroyed()) return;
      win.focus();
      view.webContents.focus();
    },
    close: finish,
  };
}

module.exports = { embed };
