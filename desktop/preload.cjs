const { contextBridge, ipcRenderer } = require('electron');

const desktopConfig = ipcRenderer.sendSync('sonic:get-config') || {};

contextBridge.exposeInMainWorld('sonicDesktop', Object.freeze({
  platform: 'electron',
  apiBaseUrl: desktopConfig.apiBaseUrl || '',
  download: payload => ipcRenderer.invoke('sonic:download', payload),
  readClipboardText: () => ipcRenderer.invoke('sonic:clipboard-read'),
  openDownloadsFolder: () => ipcRenderer.invoke('sonic:open-downloads-folder')
}));
