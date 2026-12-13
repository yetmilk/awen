// 预加载脚本（contextIsolation + sandbox）：只向网页暴露一个很小的 window.errandDesktop。
// 网页拿不到 Node / Electron 本身，只能发这两种消息；主进程还会再校验消息来自 relay 同源。
'use strict';

const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('errandDesktop', {
  isDesktopApp: true,
  platform: process.platform, // 'darwin' | 'win32'
  setBadge(n) {
    ipcRenderer.send('errand:setBadge', Number(n) || 0);
  },
  notify(opts) {
    const o = opts || {};
    ipcRenderer.send('errand:notify', {
      title: o.title == null ? '' : String(o.title),
      body: o.body == null ? '' : String(o.body),
      url: o.url == null ? '' : String(o.url),
    });
  },
  retry() {
    ipcRenderer.send('errand:retry');
  },
});
