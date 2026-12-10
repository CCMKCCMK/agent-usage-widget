'use strict';
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('agentWidget', {
  // widget
  onRows: callback => ipcRenderer.on('rows', (_event, rows) => callback(rows)),
  ready: () => ipcRenderer.send('widget:ready'),
  onHit: callback => ipcRenderer.on('hit', (_event, hit) => callback(hit)),
  panel: (open, height) => ipcRenderer.send('widget:panel', Boolean(open), height),
  dragBy: (dx, dy) => ipcRenderer.send('widget:drag', dx, dy),
  dragEnd: () => ipcRenderer.send('widget:drag-end'),
  openSettings: () => ipcRenderer.send('settings:open'),
  loginRow: id => ipcRenderer.send('widget:login', id),
  contextMenu: () => ipcRenderer.send('widget:menu'),
  // settings
  listProfiles: () => ipcRenderer.invoke('profiles:list'),
  addProfile: (provider, label) => ipcRenderer.invoke('profiles:add', provider, label),
  removeProfile: id => ipcRenderer.invoke('profiles:remove', id),
  updateProfile: (id, patch) => ipcRenderer.invoke('profiles:update', id, patch),
  login: id => ipcRenderer.invoke('profiles:login', id),
  refresh: () => ipcRenderer.invoke('profiles:refresh'),
  detectLogins: () => ipcRenderer.invoke('profiles:detect'),
  getSettings: () => ipcRenderer.invoke('app:settings'),
  setSetting: (key, value) => ipcRenderer.invoke('app:set-setting', key, value),
  onProfilesChanged: callback => ipcRenderer.on('profiles-changed', () => callback())
});
