// 快捷收集（12-21 收件箱，稿子见 docs/proposals/inbox/）：任何地方按 ⌥⌘J（Windows Ctrl+Alt+J），弹一个置顶小窗，
// 带上剪贴板里的文字 / 图片，补一句回车就投进收件箱（网页的 AwenInbox.drop，用网页已经登录的身份）；Esc 关掉。
// main.js 只调 setupCapture。
'use strict';

const { BrowserWindow, clipboard, globalShortcut, ipcMain, screen } = require('electron');
const path = require('node:path');

const IMAGE_MAX = 20 * 1024 * 1024;
const TEXT_MAX = 20000;

/**
 * deps：{ getWin()（主窗口）, notify({title, body, url}), log, shortcut }
 */
function setupCapture(deps) {
  let box = null;
  let clip = null; // 这次弹窗时剪贴板里的东西

  function readClip() {
    const text = clipboard.readText().slice(0, TEXT_MAX);
    const img = clipboard.readImage();
    let image = null;
    if (!img.isEmpty()) {
      const png = img.toPNG();
      if (png.length <= IMAGE_MAX) image = { data: png.toString('base64'), thumb: img.resize({ height: 120 }).toDataURL() };
    }
    return { text, image };
  }

  function open() {
    clip = readClip();
    if (!box || box.isDestroyed()) {
      const d = screen.getDisplayNearestPoint(screen.getCursorScreenPoint());
      box = new BrowserWindow({
        width: 540, height: 300, x: Math.round(d.workArea.x + (d.workArea.width - 540) / 2), y: Math.round(d.workArea.y + d.workArea.height * 0.18),
        frame: false, resizable: false, alwaysOnTop: true, skipTaskbar: true, show: false, fullscreenable: false, minimizable: false, maximizable: false,
        transparent: false, backgroundColor: '#FFFDF8', title: '投进收件箱',
        webPreferences: { preload: path.join(__dirname, 'capture-preload.js'), contextIsolation: true, sandbox: true, nodeIntegration: false },
      });
      box.setAlwaysOnTop(true, 'floating');
      box.on('blur', () => { if (box && !box.isDestroyed() && !box.webContents.isDevToolsOpened()) box.hide(); });
      box.loadFile(path.join(__dirname, 'capture.html'));
      box.once('ready-to-show', () => show());
    } else show();
  }
  function show() {
    if (!box || box.isDestroyed()) return;
    box.webContents.send('capture:init', { text: clip.text, thumb: clip.image ? clip.image.thumb : '', shortcut: deps.shortcut });
    box.show();
    box.focus();
  }

  ipcMain.handle('capture:submit', async (e, o) => {
    if (!box || e.sender !== box.webContents) return { ok: false, error: '来源不对' };
    const note = String(o && o.note || '').slice(0, TEXT_MAX).trim();
    const withClip = !(o && o.noClip);
    const text = [note, withClip ? clip.text : ''].filter(Boolean).join('\n\n');
    const images = withClip && clip.image ? [{ name: 'clipboard.png', mime: 'image/png', data: clip.image.data }] : [];
    if (!text && !images.length) return { ok: false, error: '没有内容：剪贴板是空的，写一句再投' };
    const win = deps.getWin();
    if (!win || win.isDestroyed()) return { ok: false, error: 'Awen 窗口没开' };
    try {
      const payload = JSON.stringify({ text, via: 'hotkey', source: '快捷收集 · 剪贴板', images });
      const id = await win.webContents.executeJavaScript(
        `(window.AwenInbox ? window.AwenInbox.drop(${payload}) : Promise.reject(new Error('网页还不是新版本，刷新一下 Awen 窗口再试')))`, true);
      box.hide();
      deps.notify({ title: '收进收件箱了', body: 'Awen 攒一会儿一起看，点这里打开收件箱', url: `/#/inbox/${encodeURIComponent(id)}` });
      return { ok: true, id };
    } catch (err) {
      deps.log('快捷收集失败', err && err.message);
      return { ok: false, error: String(err && err.message || err).replace(/^Error:\s*/, '') };
    }
  });
  ipcMain.on('capture:close', (e) => { if (box && e.sender === box.webContents) box.hide(); });

  if (!globalShortcut.register(deps.shortcut, open)) deps.log('快捷收集的快捷键注册失败（可能被占用）:', deps.shortcut);
  return { open };
}

module.exports = { setupCapture };
