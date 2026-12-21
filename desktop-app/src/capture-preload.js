// 快捷收集小窗（capture.html）的预加载：只暴露投递、关闭和收初始内容。
'use strict';

const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('capture', {
  onInit: (fn) => ipcRenderer.on('capture:init', (_e, d) => fn(d)),
  submit: (o) => ipcRenderer.invoke('capture:submit', o),
  close: () => ipcRenderer.send('capture:close'),
});
