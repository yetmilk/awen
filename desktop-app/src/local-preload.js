// “本机”窗口（local.html，本地文件）的预加载：只暴露 window.errandLocal 这几个调用。主进程还会校验消息来自这个窗口。
'use strict';

const { contextBridge, ipcRenderer } = require('electron');

const call = (ch) => (...args) => ipcRenderer.invoke(ch, ...args);
contextBridge.exposeInMainWorld('errandLocal', {
  get: call('local:get'),
  pairStart: call('local:pairStart'),
  pairStop: call('local:pairStop'),
  redeem: call('local:redeem'),
  login: call('local:login'),
  setMode: call('local:setMode'),
  checkEnv: call('local:checkEnv'),
  install: call('local:install'),
  agent: call('local:agent'),
  pickFolder: call('local:pickFolder'),
  autostart: call('local:autostart'),
  openLogs: call('local:openLogs'),
  openWeb: call('local:openWeb'),
  checkUpdate: call('local:checkUpdate'),
  applyUpdate: call('local:applyUpdate'),
  unpair: call('local:unpair'),
  on(ch, fn) {
    const ok = ['local:state', 'local:paired', 'local:pairFailed', 'local:install', 'local:goto'];
    if (!ok.includes(ch)) return;
    ipcRenderer.on(ch, (_e, v) => fn(v));
  },
});
