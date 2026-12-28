// 预加载脚本（contextIsolation + sandbox）：只向网页暴露一个很小的 window.errandDesktop。
// 网页拿不到 Node / Electron 本身，只能调用列出的接口；主进程还会再校验消息来自 relay 同源。
'use strict';

const { contextBridge, ipcRenderer, webUtils } = require('electron');

contextBridge.exposeInMainWorld('errandDesktop', {
  isDesktopApp: true,
  platform: process.platform, // 'darwin' | 'win32'
  settingsInfo: username => ipcRenderer.invoke('errand:settingsInfo', username),
  openSettings: section => ipcRenderer.invoke('errand:openSettings', section),
  pairThis: username => ipcRenderer.invoke('errand:pairThis', String(username ?? '')),
  setAutostart: on => ipcRenderer.invoke('errand:autostart', on),
  setKeepAwake: on => ipcRenderer.invoke('errand:keepAwake', on),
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
  // 文件：拖进来的文件在本机的路径（项目里的文件改成引用路径，不重复上传）、在 Finder 中显示、用编辑器打开、直接打开本机文件/目录、预览窗口
  getPathForFile(file) {
    try { return webUtils.getPathForFile(file) || ''; } catch { return ''; }
  },
  revealInFinder: (p, opts) => ipcRenderer.invoke('errand:revealPath', String(p ?? ''), opts && typeof opts === 'object' ? { homeOnly: !!opts.homeOnly } : undefined),
  openLocalPath: p => ipcRenderer.invoke('errand:openLocalPath', String(p ?? '')),
  statLocalPaths: paths => ipcRenderer.invoke('errand:statLocalPaths', Array.isArray(paths) ? paths.slice(0, 50).map(x => String(x ?? '')) : []),
  openInEditor: (p, opts) => ipcRenderer.invoke('errand:openInEditor', String(p ?? ''), Number(opts && opts.line) || 0),
  openPreviewUrl: (url, title) => ipcRenderer.invoke('errand:openPreview', String(url ?? ''), String(title ?? '')),
});

window.addEventListener('online', () => {
  ipcRenderer.send('errand:netOnline');
});
