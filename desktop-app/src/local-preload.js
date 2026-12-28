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
  // 第 1 步分流（local-account.js）
  inviteCheck: call('local:inviteCheck'),
  signup: call('local:signup'),
  applyOpen: call('local:applyOpen'),
  apply: call('local:apply'),
  applyReset: call('local:applyReset'),
  clipInvite: call('local:clipInvite'),
  setMode: call('local:setMode'),
  checkEnv: call('local:checkEnv'),
  install: call('local:install'),
  agent: call('local:agent'),
  pickFolder: call('local:pickFolder'),
  autostart: call('local:autostart'),
  keepAwake: call('local:keepAwake'),
  openLogs: call('local:openLogs'),
  openWeb: call('local:openWeb'),
  // 收进主窗口后：收起“本机”这一层，回到网页（local-embed.js）
  close: call('local:close'),
  openUrl: call('local:openUrl'),
  checkUpdate: call('local:checkUpdate'),
  applyUpdate: call('local:applyUpdate'),
  cancelUpdate: call('local:cancelUpdate'),
  updateNow: call('local:updateNow'),
  unpair: call('local:unpair'),
  dataDirInfo: call('local:dataDirInfo'),
  checkDataDir: call('local:checkDataDir'),
  setDataDir: call('local:setDataDir'),
  pickDataDir: call('local:pickDataDir'),
  // 迁移数据目录 / 清理半成品 worktree（进度：on('local:dataDirProgress')）
  dataDirStatus: call('local:dataDirStatus'),
  dataDirMigrate: call('local:dataDirMigrate'),
  worktreeCleanup: call('local:worktreeCleanup'),
  on(ch, fn) {
    const ok = ['local:state', 'local:paired', 'local:pairFailed', 'local:pairRenew', 'local:install', 'local:goto', 'local:dataDirProgress'];
    if (!ok.includes(ch)) return;
    ipcRenderer.on(ch, (_e, v) => fn(v));
  },
});
