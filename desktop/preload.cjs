'use strict';

const { contextBridge, ipcRenderer } = require('electron');

function argumentValue(prefix, fallback = '') {
  const entry = process.argv.find(value => value.startsWith(prefix));
  return entry ? entry.slice(prefix.length) : fallback;
}

const runtime = Object.freeze({
  ready: argumentValue('--sonic-runtime-ready=') === 'true',
  version: decodeURIComponent(argumentValue('--sonic-runtime-version=')),
  pythonVersion: decodeURIComponent(argumentValue('--sonic-python-version=')),
  message: decodeURIComponent(argumentValue('--sonic-runtime-message=')),
  youtubeReady: argumentValue('--sonic-youtube-ready=') === 'true',
  youtubeMessage: decodeURIComponent(argumentValue('--sonic-youtube-message='))
});

const apiBaseUrl = argumentValue('--sonic-api-base-url=');

contextBridge.exposeInMainWorld('sonicDesktop', Object.freeze({
  isDesktop: true,
  apiBaseUrl,
  runtime,
  getApiConfig: () => ipcRenderer.invoke('sonic:get-api-config'),
  readClipboard: () => ipcRenderer.invoke('sonic:read-clipboard'),
  download: request => ipcRenderer.invoke('sonic:download', request),
  listSavedDownloads: () => ipcRenderer.invoke('sonic:list-saved-downloads'),
  showSavedDownload: id => ipcRenderer.invoke('sonic:show-saved-download', id),
  deleteSavedDownload: id => ipcRenderer.invoke('sonic:delete-saved-download', id),
  notify: payload => ipcRenderer.invoke('sonic:notify', payload),
  checkRuntime: () => ipcRenderer.invoke('sonic:check-runtime')
}));
