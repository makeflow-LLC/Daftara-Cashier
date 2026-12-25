// الجسر بين صفحات دفترة كاشير وويندوز: window.cashierDesktop (يقرؤه src/core/app.js عند البدء)
'use strict';
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('cashierDesktop', {
  info: () => ipcRenderer.invoke('info'),
  printers: () => ipcRenderer.invoke('printers'),
  // الطباعة والدرج: target كما في src/domain/devices.js، والبيانات base64 ← { ok, code }
  warm: () => ipcRenderer.invoke('warm'),
  send: (target, data) => ipcRenderer.invoke('send', target, data),
  scanNet: () => ipcRenderer.invoke('net:scan'),
  ips: () => ipcRenderer.invoke('net:ips'),
  ports: () => ipcRenderer.invoke('com:list'),
  // الميزان: onText(نص) لكل ما يصل، و onEnd() إن فُصل
  scaleStart: (opts, onText, onEnd) => {
    ipcRenderer.removeAllListeners('scale:text');
    ipcRenderer.removeAllListeners('scale:end');
    ipcRenderer.on('scale:text', (ev, t) => onText(t));
    ipcRenderer.on('scale:end', () => onEnd());
    return ipcRenderer.invoke('scale:start', opts);
  },
  scaleStop: () => { ipcRenderer.removeAllListeners('scale:text'); ipcRenderer.removeAllListeners('scale:end'); return ipcRenderer.invoke('scale:stop'); },
  // شاشة الزبون
  displayInfo: () => ipcRenderer.invoke('display:info'),
  displayShow: () => ipcRenderer.invoke('display:show'),
  displayHide: () => ipcRenderer.invoke('display:hide'),
  displayExtend: () => ipcRenderer.invoke('display:extend'),
  displayTouch: () => ipcRenderer.invoke('display:touch'),
  // يفتح مع ويندوز، وملء الشاشة
  kiosk: () => ipcRenderer.invoke('kiosk:get'),
  setKiosk: (patch) => ipcRenderer.invoke('kiosk:set', patch),
});
