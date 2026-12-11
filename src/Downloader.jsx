import React, { useEffect, useRef, useState } from 'react';
import axios from 'axios';
import { deliverDownload } from './platform/download.js';
import { DEFAULT_PREFERENCES, MAX_QUEUE_ITEMS, STORAGE_KEYS, chooseVideoFormat, createQueueItems, normalizePreferences, parseUrlList, readStorage, writeStorage } from './downloads/workspace.js';
import './Downloader.css';

function getDesktopBridge() {
  return typeof window !== 'undefined' ? window.sonicDesktop || null : null;
}
function getAndroidBridge() {
  return typeof window !== 'undefined' ? window.sonicAndroidDownloads || null : null;
}
const isAndroidApp = Boolean(getAndroidBridge());
const DEFAULT_API_BASE_URL = import.meta.env.VITE_API_BASE_URL || (() => {
  if (isAndroidApp) return 'http://127.0.0.1:47631';
  if (typeof window === 'undefined' || ['127.0.0.1', 'localhost'].includes(window.location.hostname)) {
    return 'http://127.0.0.1:4000';
  }
  return window.location.protocol + '//' + window.location.hostname + ':4000';
})();

function readBrowserApiToken() {
  try { return window.localStorage.getItem('sonicApiToken') || ''; }
  catch { return ''; }
}

function awaitErrorMessage(error) {
  if (error && error.response && error.response.data && error.response.data.error) return error.response.data.error;
  if (error && typeof error.message === 'string') return error.message;
  return 'The queue item failed. Check the URL and backend service.';
}

async function errorMessage(error) {
  const payload = error && error.response && error.response.data;
  if (payload && typeof payload === 'object' && payload.error) return payload.error;
  if (error && typeof error.message === 'string' && error.message !== 'Failed to fetch') return error.message;
  return 'The request failed. Check the URL and backend service.';
}

function notifyIfEnabled(enabled, title, body) {
  if (!enabled) return;

  const bridge = getDesktopBridge();
  if (bridge && typeof bridge.notify === 'function') {
    try {
      Promise.resolve(bridge.notify({ title, body })).catch(() => {});
    } catch {
      // A notification failure must not change the download result.
    }
    return;
  }

  const android = getAndroidBridge();
  if (android && typeof android.notify === 'function') {
    try { android.notify(title, body); } catch { /* Notification errors do not affect a download. */ }
    return;
  }

  if (typeof Notification !== 'undefined' && Notification.permission === 'granted') {
    try {
      new Notification(title, { body });
    } catch {
      // Notifications must never interrupt download state handling.
    }
  }
}

function openDownload(downloadUrl, filename, apiBaseUrl) {
  return deliverDownload(downloadUrl, filename, apiBaseUrl);
}

function safeImageUrl(value) {
  if (typeof value !== 'string' || value.length > 2048) return '';
  try {
    const parsed = new URL(value);
    if (parsed.protocol !== 'https:' || parsed.username || parsed.password) return '';
    return parsed.toString();
  } catch {
    return '';
  }
}

function isPlayableMediaFilename(value) {
  return typeof value === 'string' && /\.(mp4|m4v|mov|webm|mkv|3gp|mp3|m4a|opus|ogg|oga|wav|aac|flac)$/i.test(value);
}

function formatBytes(bytes) {
  const value = Number(bytes);
  if (!Number.isFinite(value) || value < 0) return 'Unknown size';
  if (value < 1024) return value + ' B';
  const units = ['KB', 'MB', 'GB', 'TB'];
  let size = value / 1024;
  let unit = 0;
  while (size >= 1024 && unit < units.length - 1) {
    size /= 1024;
    unit += 1;
  }
  return size.toFixed(size >= 100 ? 0 : 1) + ' ' + units[unit];
}

function formatDuration(seconds) {
  if (!Number.isFinite(Number(seconds)) || Number(seconds) < 0) return null;
  const total = Math.floor(Number(seconds));
  const minutes = Math.floor(total / 60);
  const remainder = String(total % 60).padStart(2, '0');
  return minutes + ':' + remainder;
}

async function readDownloadEvents(response, onProgress, signal) {
  if (!response.ok) {
    const payload = await response.json().catch(() => ({}));
    throw new Error(payload.error || 'The backend could not prepare this download.');
  }
  if (!response.body || typeof response.body.getReader !== 'function') {
    throw new Error('This browser cannot read the live download progress stream.');
  }

  const reader = response.body.getReader();
  const abortReader = () => { reader.cancel().catch(() => {}); };
  if (signal) signal.addEventListener('abort', abortReader, { once: true });
  const decoder = new TextDecoder();
  let buffer = '';
  let result = null;
  let failure = null;

  function handleFrame(frame) {
    const lines = frame.split(/\r?\n/);
    const eventLine = lines.find(line => line.startsWith('event:'));
    const data = lines.filter(line => line.startsWith('data:'))
      .map(line => line.slice(5).trim())
      .join('\n');
    if (!eventLine || !data) return;

    let payload;
    try {
      payload = JSON.parse(data);
    } catch {
      return;
    }

    const eventName = eventLine.slice(6).trim();
    if (eventName === 'progress') {
      onProgress(payload);
    } else if (eventName === 'complete') {
      result = payload;
    } else if (eventName === 'failure') {
      failure = new Error(payload.error || 'The media download failed.');
    }
  }

  try {
    while (!result && !failure) {
      const chunk = await reader.read();
      if (chunk.value) buffer += decoder.decode(chunk.value, { stream: !chunk.done });
      if (chunk.done) buffer += decoder.decode();

      const frames = buffer.split(/\r?\n\r?\n/);
      buffer = frames.pop() || '';
      for (const frame of frames) {
        handleFrame(frame);
        if (result || failure) break;
      }

      if (chunk.done) {
        if (!result && !failure && buffer.trim()) handleFrame(buffer);
        break;
      }
    }
  } finally {
    if (signal) signal.removeEventListener('abort', abortReader);
    reader.releaseLock();
  }

  if (failure) throw failure;
  if (!result) throw new Error('The progress stream ended before the file was ready.');
  return result;
}

const Downloader = () => {
  const [mode, setMode] = useState('video');
  const [url, setUrl] = useState('');
  const [desktopRuntime, setDesktopRuntime] = useState(() =>
    typeof window !== 'undefined' && window.sonicDesktop ? window.sonicDesktop.runtime : null
  );
  const [desktopLibrary, setDesktopLibrary] = useState([]);
  const [desktopLibrarySearch, setDesktopLibrarySearch] = useState('');
  const [desktopLibrarySort, setDesktopLibrarySort] = useState('newest');
  const isDesktop = typeof window !== 'undefined' && Boolean(window.sonicDesktop && window.sonicDesktop.isDesktop);
  const [installPrompt, setInstallPrompt] = useState(null);
  const [pwaInstallHint, setPwaInstallHint] = useState('');
  const [menuOpen, setMenuOpen] = useState(false);
  const [activeSection, setActiveSection] = useState('home');
  const [managedInput, setManagedInput] = useState('');
  const [managedTasks, setManagedTasks] = useState([]);
  const [torrentInput, setTorrentInput] = useState('');
  const [torrentTasks, setTorrentTasks] = useState([]);
  const [torrentMessage, setTorrentMessage] = useState('');
  const [managedFilter, setManagedFilter] = useState('all');
  const [managedSchedule, setManagedSchedule] = useState('');
  const [managedMessage, setManagedMessage] = useState('');
  const [launchSplashVisible, setLaunchSplashVisible] = useState(isAndroidApp);
  const [launchSplashLeaving, setLaunchSplashLeaving] = useState(false);
  const isAppleMobile = typeof navigator !== 'undefined' &&
    (/iPhone|iPad|iPod/.test(navigator.userAgent) ||
      (navigator.userAgent.includes('Macintosh') && navigator.maxTouchPoints > 1));
  const isPwaInstalled = typeof window !== 'undefined' &&
    ((typeof window.matchMedia === 'function' && window.matchMedia('(display-mode: standalone)').matches) || navigator.standalone === true);
  const [desktopApiToken, setDesktopApiToken] = useState('');
  const [browserApiToken, setBrowserApiToken] = useState(readBrowserApiToken);
  const [desktopApiConfigReady, setDesktopApiConfigReady] = useState(!isDesktop);
  const [desktopApiConfigError, setDesktopApiConfigError] = useState('');
  const desktopBridge = getDesktopBridge();
  const API_BASE_URL = (desktopBridge && desktopBridge.apiBaseUrl) || DEFAULT_API_BASE_URL;
  const API_TOKEN_VALUE = desktopApiToken || browserApiToken;
  const androidApiToken = isAndroidApp && typeof window.sonicAndroidDownloads.getApiToken === 'function'
    ? window.sonicAndroidDownloads.getApiToken() : '';
  const API_HEADERS = API_TOKEN_VALUE || androidApiToken
    ? { 'X-Sonic-API-Token': API_TOKEN_VALUE || androidApiToken } : {};
  const desktopApiReady = !isDesktop || desktopApiConfigReady;
  const desktopBackendReady = !isDesktop || (desktopApiReady && Boolean(desktopRuntime && desktopRuntime.ready));

  useEffect(() => {
    if (isDesktop || typeof window === 'undefined') return undefined;
    const handleInstallAvailable = event => {
      event.preventDefault();
      setInstallPrompt(event);
    };
    const handleInstalled = () => {
      setInstallPrompt(null);
      setPwaInstallHint('SONIC is installed on this device.');
    };
    window.addEventListener('beforeinstallprompt', handleInstallAvailable);
    window.addEventListener('appinstalled', handleInstalled);
    return () => {
      window.removeEventListener('beforeinstallprompt', handleInstallAvailable);
      window.removeEventListener('appinstalled', handleInstalled);
    };
  }, [isDesktop]);

  useEffect(() => {
    if (!isAndroidApp) return undefined;
    const reducedMotion = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    const leaveTimer = window.setTimeout(() => setLaunchSplashLeaving(true), reducedMotion ? 100 : 1120);
    const hideTimer = window.setTimeout(() => setLaunchSplashVisible(false), reducedMotion ? 180 : 1680);
    return () => { window.clearTimeout(leaveTimer); window.clearTimeout(hideTimer); };
  }, []);

  useEffect(() => {
    if (!isAndroidApp) return undefined;
    const bridge = getAndroidBridge();
    try { setInstalledAppVersion(bridge.getAppVersion()); } catch { setInstalledAppVersion(''); }
    const handleAppUpdate = event => {
      if (event.detail && typeof event.detail === 'object') setAppUpdateState(current => ({ ...current, ...event.detail }));
    };
    window.addEventListener('sonic-app-update', handleAppUpdate);
    return () => window.removeEventListener('sonic-app-update', handleAppUpdate);
  }, []);

  useEffect(() => {
    if (!menuOpen) return undefined;
    const closeOnEscape = event => {
      if (event.key === 'Escape') setMenuOpen(false);
    };
    window.addEventListener('keydown', closeOnEscape);
    return () => window.removeEventListener('keydown', closeOnEscape);
  }, [menuOpen]);

  async function installPwa() {
    if (!installPrompt) {
      setPwaInstallHint('In Safari, tap Share, then choose Add to Home Screen.');
      return;
    }
    await installPrompt.prompt();
    const choice = await installPrompt.userChoice;
    if (choice.outcome === 'accepted') setPwaInstallHint('SONIC is being installed on this device.');
    setInstallPrompt(null);
  }
  const [resolution, setResolution] = useState('');
  const [fps, setFps] = useState('Any');
  const [formats, setFormats] = useState([]);
  const [subtitleLanguages, setSubtitleLanguages] = useState([]);
  const [videoTitle, setVideoTitle] = useState('');
  const [videoThumbnail, setVideoThumbnail] = useState('');
  const [musicInfo, setMusicInfo] = useState(null);
  const [message, setMessage] = useState('');
  const [variant, setVariant] = useState('info');
  const [loadingInfo, setLoadingInfo] = useState(false);
  const [loadingDownload, setLoadingDownload] = useState(false);
  const [downloadProgress, setDownloadProgress] = useState(0);
  const [downloadStage, setDownloadStage] = useState('');
  const [showProgress, setShowProgress] = useState(false);
  const [downloadComplete, setDownloadComplete] = useState(false);
  const [downloadFailed, setDownloadFailed] = useState(false);
  const [queueInput, setQueueInput] = useState('');
  const [queue, setQueue] = useState(() => {
    const stored = readStorage(STORAGE_KEYS.queue, []);
    return Array.isArray(stored) ? stored
      .filter(item => item && typeof item.id === 'string' && typeof item.url === 'string' && ['video', 'music'].includes(item.mode))
      .filter(item => ['queued', 'downloading', 'failed', 'cancelled', 'completed'].includes(item.status))
      .slice(0, MAX_QUEUE_ITEMS)
      .map(item => item.status === 'downloading'
        ? { ...item, status: 'queued', error: 'Previous session ended before this item completed.' }
        : item) : [];
  });
  const [history, setHistory] = useState(() => {
    const stored = readStorage(STORAGE_KEYS.history, []);
    return Array.isArray(stored) ? stored.filter(item =>
      item && typeof item.id === 'string' && typeof item.url === 'string' && typeof item.downloadedAt === 'string'
    ) : [];
  });
  const [preferences, setPreferences] = useState(() =>
    normalizePreferences(readStorage(STORAGE_KEYS.preferences, DEFAULT_PREFERENCES))
  );
  const [queueRunning, setQueueRunning] = useState(false);
  const [queuePaused, setQueuePaused] = useState(false);
  const [queueNativeSaveOpen, setQueueNativeSaveOpen] = useState(false);
  const [loadingPlaylist, setLoadingPlaylist] = useState(false);
  const [engineUpdating, setEngineUpdating] = useState(false);
  const [appUpdateState, setAppUpdateState] = useState({ type: 'idle', message: '', version: '' });
  const [installedAppVersion, setInstalledAppVersion] = useState('');
  const [playlistInfo, setPlaylistInfo] = useState(null);
  const [playlistSelected, setPlaylistSelected] = useState([]);
  const queueRef = useRef(queue);
  const queueRunningRef = useRef(false);
  const queuePausedRef = useRef(false);
  const queueStopRequestedRef = useRef(false);
  const componentMountedRef = useRef(true);
  const activeControllerRef = useRef(null);
  const directDownloadControllerRef = useRef(null);
  const infoControllerRef = useRef(null);
  const playlistControllerRef = useRef(null);

  const refreshDesktopLibrary = async () => {
    const android = getAndroidBridge();
    if (android && typeof android.listSavedDownloads === 'function') {
      try {
        const items = JSON.parse(android.listSavedDownloads());
        if (componentMountedRef.current) setDesktopLibrary(Array.isArray(items) ? items : []);
      } catch {
        if (componentMountedRef.current) setDesktopLibrary([]);
      }
      return;
    }
    const bridge = typeof window !== 'undefined' ? window.sonicDesktop : null;
    if (!bridge || typeof bridge.listSavedDownloads !== 'function') return;
    try {
      const items = await bridge.listSavedDownloads();
      if (componentMountedRef.current) setDesktopLibrary(Array.isArray(items) ? items : []);
    } catch {
      if (componentMountedRef.current) setDesktopLibrary([]);
    }
  };

  const playSavedMedia = item => {
    const android = getAndroidBridge();
    if (!android || typeof android.playSavedDownload !== 'function') return;
    try {
      if (!android.playSavedDownload(item.id)) throw new Error('Sonic could not open this media file. Check that it is still saved in Downloads/Sonic.');
    } catch (error) {
      setVariant('warning');
      setMessage(error && error.message ? error.message : 'Sonic could not play this file.');
    }
  };

  const visibleDesktopLibrary = desktopLibrary
    .filter(item => !desktopLibrarySearch.trim() ||
      String(item.filename || '').toLowerCase().includes(desktopLibrarySearch.trim().toLowerCase()))
    .slice()
    .sort((left, right) => {
      if (desktopLibrarySort === 'name') {
        return String(left.filename || '').localeCompare(String(right.filename || ''), undefined, { sensitivity: 'base' });
      }
      if (desktopLibrarySort === 'size') {
        return (Number(right.size) || 0) - (Number(left.size) || 0);
      }
      return (Date.parse(right.savedAt) || 0) - (Date.parse(left.savedAt) || 0);
    });

  const checkDesktopRuntime = async () => {
    const bridge = typeof window !== 'undefined' ? window.sonicDesktop : null;
    if (!bridge || typeof bridge.checkRuntime !== 'function') return;
    try {
      const status = await bridge.checkRuntime();
      if (componentMountedRef.current) setDesktopRuntime(status);
    } catch {
      if (!componentMountedRef.current) return;
      setDesktopRuntime({
        ready: false,
        message: 'Could not check Python and yt-dlp. Restart the desktop application and try again.'
      });
    }
  };

  useEffect(() => {
    componentMountedRef.current = true;
    refreshDesktopLibrary();
    return () => {
      componentMountedRef.current = false;
      queueStopRequestedRef.current = true;
      activeControllerRef.current?.abort();
      directDownloadControllerRef.current?.abort();
      infoControllerRef.current?.abort();
      playlistControllerRef.current?.abort();
    };
  }, []);

  useEffect(() => {
    if (!isDesktop) return undefined;
    const bridge = typeof window !== 'undefined' ? window.sonicDesktop : null;
    if (!bridge || typeof bridge.getApiConfig !== 'function') {
      setDesktopApiConfigError('The desktop API handshake is unavailable. Restart the desktop application.');
      setDesktopApiConfigReady(false);
      return undefined;
    }

    let active = true;
    bridge.getApiConfig()
      .then(config => {
        if (!active) return;
        if (!config || typeof config.apiToken !== 'string' || !config.apiToken) {
          throw new Error('The desktop API did not provide an authorisation token.');
        }
        setDesktopApiToken(config.apiToken);
        setDesktopApiConfigReady(true);
        setDesktopApiConfigError('');
      })
      .catch(error => {
        if (!active) return;
        setDesktopApiConfigReady(false);
        setDesktopApiConfigError(error && error.message
          ? error.message
          : 'Could not connect to the local desktop API.');
      });

    return () => { active = false; };
  }, [isDesktop]);

  useEffect(() => {
    queueRef.current = queue;
    writeStorage(STORAGE_KEYS.queue, queue);
  }, [queue]);

  const refreshManagedDownloads = () => {
    const bridge = getAndroidBridge();
    if (!bridge || typeof bridge.listManagedDownloads !== 'function') return;
    try { setManagedTasks(JSON.parse(bridge.listManagedDownloads()) || []); }
    catch { setManagedTasks([]); }
  };

  const refreshTorrents = () => {
    const bridge = getAndroidBridge();
    if (!bridge || typeof bridge.listTorrents !== 'function') return;
    try { setTorrentTasks(JSON.parse(bridge.listTorrents()) || []); }
    catch { setTorrentTasks([]); }
  };

  useEffect(() => {
    if (!isAndroidApp || !['manager', 'torrent'].includes(activeSection)) return undefined;
    refreshManagedDownloads();
    refreshTorrents();
    const timer = window.setInterval(() => { refreshManagedDownloads(); refreshTorrents(); }, 1000);
    return () => window.clearInterval(timer);
  }, [activeSection]);

  const addManagedDownloads = () => {
    const bridge = getAndroidBridge();
    if (!bridge || typeof bridge.enqueueManagedDownload !== 'function') return;
    const urls = [...new Set(managedInput.split(/[\r\n]+/).map(line => line.trim()).filter(Boolean))];
    if (!urls.length) return;
    if (urls.length > 40) {
      setManagedMessage('Add up to 40 direct links at a time.');
      return;
    }
    const bridgeForPermission = getAndroidBridge();
    if (bridgeForPermission && typeof bridgeForPermission.requestNotifications === 'function') bridgeForPermission.requestNotifications();
    const scheduledAt = managedSchedule ? new Date(managedSchedule).getTime() : 0;
    let added = 0;
    const errors = [];
    urls.forEach(value => {
      try {
        const parsed = new URL(value);
        if (!['http:', 'https:'].includes(parsed.protocol)) throw new Error('Only HTTP and HTTPS links are supported.');
        const result = JSON.parse(bridge.enqueueManagedDownload(parsed.toString(), '', Number.isFinite(scheduledAt) ? scheduledAt : 0));
        if (!result.ok) throw new Error(result.error || 'Could not add that link.');
        added += 1;
      } catch (error) { errors.push(error.message || 'Invalid link.'); }
    });
    setManagedInput('');
    setManagedMessage(errors.length ? `${added} added · ${errors[0]}` : `${added} download${added === 1 ? '' : 's'} added to the separate file manager.`);
    refreshManagedDownloads();
  };

  const pasteManagedLinks = () => {
    const bridge = getAndroidBridge();
    const clipboard = bridge && typeof bridge.readClipboard === 'function' ? bridge.readClipboard() : '';
    if (!clipboard) {
      setManagedMessage('There are no links in the clipboard.');
      return;
    }
    setManagedInput(current => current ? current + '\\n' + clipboard : clipboard);
  };

  const manageDirectDownload = (id, action) => {
    const bridge = getAndroidBridge();
    if (!bridge || typeof bridge.controlManagedDownload !== 'function') return;
    if (!bridge.controlManagedDownload(id, action)) setManagedMessage('Could not update that download.');
    else setManagedMessage('Download ' + (action === 'remove' ? 'removed from the manager.' : action + ' requested.'));
    window.setTimeout(refreshManagedDownloads, 180);
  };

  const addTorrent = () => {
    const bridge = getAndroidBridge();
    if (!bridge || typeof bridge.enqueueTorrent !== 'function') return;
    const value = torrentInput.trim();
    if (!value) return;
    try {
      const result = JSON.parse(bridge.enqueueTorrent(value));
      if (!result.ok) throw new Error(result.error || 'Could not add that torrent.');
      setTorrentInput('');
      setTorrentMessage('Torrent added to the queue.');
      refreshTorrents();
    } catch (error) { setTorrentMessage(error.message || 'Enter a valid magnet or .torrent URL.'); }
  };

  const controlTorrent = (id, action) => {
    const bridge = getAndroidBridge();
    if (!bridge || typeof bridge.controlTorrent !== 'function' || !bridge.controlTorrent(id, action)) {
      setTorrentMessage('Could not update that torrent.');
      return;
    }
    setTorrentMessage(action === 'pause' ? 'Torrent paused.' : action === 'resume' ? 'Torrent resumed.' : action === 'cancel' ? 'Torrent cancelled.' : 'Torrent removed.');
    window.setTimeout(refreshTorrents, 250);
  };

  useEffect(() => {
    writeStorage(STORAGE_KEYS.history, history);
  }, [history]);

  useEffect(() => {
    writeStorage(STORAGE_KEYS.preferences, preferences);
  }, [preferences]);

  const resetResults = () => {
    setFormats([]);
    setSubtitleLanguages([]);
    setResolution('');
    setVideoTitle('');
    setVideoThumbnail('');
    setMusicInfo(null);
    setPlaylistInfo(null);
    setPlaylistSelected([]);
    setMessage('');
    setShowProgress(false);
    setDownloadComplete(false);
    setDownloadFailed(false);
    setDownloadProgress(0);
    setDownloadStage('');
  };

  const changeMode = nextMode => {
    if (mode === nextMode || loadingInfo || loadingDownload || loadingPlaylist) return;
    setMode(nextMode);
    setUrl('');
    resetResults();
  };

  const updateUrl = value => {
    infoControllerRef.current?.abort();
    playlistControllerRef.current?.abort();
    setUrl(value);
    resetResults();
  };

  const updateQueue = updater => {
    const current = queueRef.current;
    const next = typeof updater === 'function' ? updater(current) : updater;
    queueRef.current = next;
    if (componentMountedRef.current) setQueue(next);
  };

  const addQueueUrls = (urls, modeOverride = mode) => {
    const parsed = Array.isArray(urls) ? { urls, invalid: [] } : parseUrlList(urls);
    const created = createQueueItems(parsed.urls, modeOverride, queueRef.current);
    if (created.items.length) updateQueue(current => [...current, ...created.items]);
    const details = [];
    if (created.items.length) details.push(created.items.length + ' item(s) added');
    if (created.duplicates) details.push(created.duplicates + ' duplicate(s) skipped');
    const invalidCount = parsed.invalid.length + (created.invalid || 0);
    if (invalidCount) details.push(invalidCount + ' invalid URL(s) ignored');
    if (created.limitReached) details.push(created.limitReached + ' item(s) skipped because the queue limit is ' + MAX_QUEUE_ITEMS);
    setMessage(details.length ? details.join(' · ') + '.' : 'No new valid URLs were found.');
    setVariant(created.items.length ? 'success' : 'warning');
    return created.items.length;
  };

  const readClipboardText = async () => {
    const android = getAndroidBridge();
    if (android && typeof android.readClipboard === 'function') return android.readClipboard();
    const bridge = getDesktopBridge();
    if (bridge && typeof bridge.readClipboard === 'function') {
      return bridge.readClipboard();
    }
    if (typeof navigator !== 'undefined' && navigator.clipboard && typeof navigator.clipboard.readText === 'function') {
      return navigator.clipboard.readText();
    }
    throw new Error('Clipboard access is unavailable.');
  };

  const pasteQueue = async () => {
    try {
      const clipboardText = await readClipboardText();
      setQueueInput(current => current ? current + '\n' + clipboardText : clipboardText);
      setVariant('info');
      setMessage('Clipboard content added to the batch input.');
    } catch {
      setVariant('warning');
      setMessage('Clipboard access was unavailable. Paste the URLs into the batch box manually.');
    }
  };

  const pasteCurrentUrl = async () => {
    try {
      const clipboardText = (await readClipboardText()).trim();
      if (clipboardText) updateUrl(clipboardText);
    } catch {
      setVariant('warning');
      setMessage('Clipboard access was unavailable. Paste the URL into the source field manually.');
    }
  };

  const fetchPlaylistInfo = async () => {
    if (!url.trim()) {
      setVariant('warning');
      setMessage('Paste a playlist URL first.');
      return;
    }
    const controller = new AbortController();
    playlistControllerRef.current = controller;
    setLoadingPlaylist(true);
    setPlaylistInfo(null);
    setPlaylistSelected([]);
    try {
      const response = await axios.post(API_BASE_URL + '/playlist-info', {
        url: url.trim(),
        mode
      }, { timeout: 120000, headers: API_HEADERS, signal: controller.signal });
      const entries = Array.isArray(response.data && response.data.entries)
        ? response.data.entries.filter(entry => entry && typeof entry.url === 'string')
        : [];
      if (!entries.length) {
        throw new Error('No supported individual items were found in this playlist.');
      }
      setPlaylistInfo({ ...(response.data || {}), mode, entries });
      setPlaylistSelected(entries.map(entry => entry.url));
      setVariant('success');
      setMessage('Playlist scanned. Select the individual items to add to your queue.');
    } catch (error) {
      if (!controller.signal.aborted && componentMountedRef.current) {
        setVariant('danger');
        setMessage(await errorMessage(error));
      }
    } finally {
      if (playlistControllerRef.current === controller) playlistControllerRef.current = null;
      if (componentMountedRef.current) setLoadingPlaylist(false);
    }
  };

  const addSelectedPlaylist = () => {
    if (!playlistInfo || !playlistSelected.length) {
      setVariant('warning');
      setMessage('Select at least one playlist item first.');
      return;
    }
    addQueueUrls(playlistSelected, playlistInfo.mode);
  };

  const updateMediaEngine = async () => {
    if (engineUpdating) return;
    setEngineUpdating(true);
    setVariant('info');
    setMessage('Checking for a newer yt-dlp engine on this phone…');
    try {
      const response = await axios.post(API_BASE_URL + '/engine-update', {}, {
        timeout: 600000,
        headers: API_HEADERS
      });
      setVariant('success');
      setMessage(response.data && response.data.updated
        ? 'Media engine updated to ' + response.data.version + '.'
        : 'Media engine is already current' + (response.data && response.data.version ? ' (' + response.data.version + ')' : '') + '.');
    } catch (error) {
      setVariant('danger');
      setMessage(await errorMessage(error));
    } finally {
      setEngineUpdating(false);
    }
  };

  const checkForAppUpdate = () => {
    const bridge = getAndroidBridge();
    if (!bridge || typeof bridge.checkAppUpdate !== 'function') return;
    setAppUpdateState({ type: 'check-start', message: 'Checking the latest SONIC release…', version: '' });
    bridge.checkAppUpdate();
  };

  const downloadAppUpdate = () => {
    const bridge = getAndroidBridge();
    if (!bridge || typeof bridge.downloadAppUpdate !== 'function') return;
    setAppUpdateState(current => ({ ...current, type: 'download-start', progress: 0, message: 'Downloading and verifying the update…' }));
    bridge.downloadAppUpdate();
  };

  const installAppUpdate = () => {
    const bridge = getAndroidBridge();
    if (!bridge || typeof bridge.installAppUpdate !== 'function') return;
    bridge.installAppUpdate();
  };

  const processQueue = async () => {
    if (queueRunningRef.current || !componentMountedRef.current || !desktopBackendReady) return;
    queuePausedRef.current = false;
    setQueuePaused(false);
    queueStopRequestedRef.current = false;
    queueRunningRef.current = true;
    setQueueRunning(true);
    let completedCount = 0;
    let failedCount = 0;
    let libraryWarningCount = 0;

    try {
      while (componentMountedRef.current && !queueStopRequestedRef.current && !queuePausedRef.current) {
        const next = queueRef.current.find(item => item && item.status === 'queued');
        if (!next) break;

        const controller = new AbortController();
        activeControllerRef.current = controller;
        updateQueue(current => current.map(item => item.id === next.id
          ? { ...item, status: 'downloading', attempts: (item.attempts || 0) + 1, error: '' }
          : item));

        try {
          const isTrack = next.mode === 'music';
          const infoResponse = await axios.post(
            API_BASE_URL + (isTrack ? '/music-info' : '/video-info'),
            { url: next.url },
            { timeout: 120000, signal: controller.signal, headers: API_HEADERS }
          );
          const itemTitle = infoResponse.data.title || infoResponse.data.artist || next.url;
          const itemThumbnail = safeImageUrl(infoResponse.data.thumbnail);
          updateQueue(current => current.map(item => item.id === next.id
            ? { ...item, title: itemTitle, thumbnail: itemThumbnail }
            : item));
          let endpoint;
          let payload;

          if (isTrack) {
            if (!infoResponse.data.downloadAvailable && !infoResponse.data.streamDownloadAvailable) {
              throw new Error(infoResponse.data.premiumOnly
                ? 'This SoundCloud track is premium, private, or restricted and cannot be downloaded by Sonic.'
                : 'SoundCloud did not provide a downloadable audio stream for this track.');
            }
            endpoint = '/music-download';
            payload = {
              url: next.url,
              source: infoResponse.data.downloadAvailable ? 'original' : 'stream',
              audioFormat: preferences.audioFormat || 'mp3'
            };
          } else {
            endpoint = '/download';
            if (preferences.outputType === 'audio') {
              payload = { url: next.url, mediaType: 'audio', audioFormat: preferences.audioFormat || 'mp3' };
            } else {
              const selected = chooseVideoFormat(infoResponse.data.formats, preferences.defaultResolution);
              if (!selected) throw new Error('No downloadable video formats were found for this URL.');
              payload = { url: next.url, resolution: selected.resolution, fps: selected.fps };
              if (preferences.containerFormat && preferences.containerFormat !== 'auto') payload.containerFormat = preferences.containerFormat;
              const itemSubtitleLanguages = Array.isArray(infoResponse.data.subtitleLanguages)
                ? infoResponse.data.subtitleLanguages
                : [];
              if (preferences.includeSubtitles && itemSubtitleLanguages.length) {
                payload.includeSubtitles = true;
                payload.subtitleLanguage = preferences.subtitleLanguage === 'all'
                  ? 'all'
                  : itemSubtitleLanguages.includes(preferences.subtitleLanguage)
                    ? preferences.subtitleLanguage
                    : itemSubtitleLanguages[0];
              }
            }
          }

          const streamResponse = await fetch(API_BASE_URL + endpoint, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Accept: 'text/event-stream', ...API_HEADERS },
            body: JSON.stringify(payload),
            signal: controller.signal
          });
          const result = await readDownloadEvents(streamResponse, progress => {
            const percent = Number(progress.percent);
            updateQueue(current => current.map(item => item.id === next.id
              ? {
                ...item,
                progress: Number.isFinite(percent) ? Math.round(Math.max(0, Math.min(100, percent))) : item.progress,
                stage: progress.stage || item.stage || 'Downloading'
              }
              : item));
          }, controller.signal);
          if (!result || typeof result.downloadUrl !== 'string') {
            throw new Error('The backend did not return a download link.');
          }
          const nativeSaveDialog = isDesktop &&
            typeof window !== 'undefined' &&
            window.sonicDesktop &&
            typeof window.sonicDesktop.download === 'function';
          let delivery;
          if (nativeSaveDialog) setQueueNativeSaveOpen(true);
          try {
            delivery = await openDownload(result.downloadUrl, result.filename, API_BASE_URL);
          } finally {
            if (nativeSaveDialog && componentMountedRef.current) setQueueNativeSaveOpen(false);
          }
          if (!componentMountedRef.current || queueStopRequestedRef.current) break;
          if (delivery && delivery.savedDownload) {
            setDesktopLibrary(current => [
              delivery.savedDownload,
              ...current.filter(item => item.id !== delivery.savedDownload.id)
            ]);
          }
          if (delivery && delivery.libraryWarning) libraryWarningCount += 1;

          const title = infoResponse.data.title || infoResponse.data.artist || 'Downloaded media';
          const completedAt = new Date().toISOString();
          setHistory(current => [{
            id: 'history-' + next.id,
            url: next.url,
            mode: next.mode,
            title,
            filename: result.filename || '',
            downloadedAt: completedAt
          }, ...current.filter(item => item.url !== next.url)].slice(0, 100));
          updateQueue(current => current.map(item => item.id === next.id
            ? { ...item, status: 'completed', title, filename: result.filename || '', completedAt, error: '' }
            : item));
          completedCount += 1;
        } catch (error) {
          const cancelled = controller.signal.aborted ||
            (error && (error.name === 'AbortError' || error.code === 'DOWNLOAD_CANCELLED'));
          updateQueue(current => current.map(item => item.id === next.id
            ? { ...item, status: cancelled ? 'cancelled' : 'failed', error: cancelled ? 'Cancelled by user.' : awaitErrorMessage(error) }
            : item));
          if (!cancelled) failedCount += 1;
        } finally {
          if (activeControllerRef.current === controller) activeControllerRef.current = null;
        }
      }
    } finally {
      queueRunningRef.current = false;
      if (componentMountedRef.current) {
        setQueueRunning(false);
        if (queuePausedRef.current && queueRef.current.some(item => item.status === 'queued')) {
          setVariant('info');
          setMessage('Queue paused after the current item. Resume when you are ready.');
        } else if (!queueRef.current.some(item => item.status === 'queued')) {
          queuePausedRef.current = false;
          setQueuePaused(false);
        }
      }
      if (componentMountedRef.current && libraryWarningCount) {
        setVariant('warning');
        setMessage(libraryWarningCount + ' file(s) were saved, but the local desktop library could not be updated. You can still use the saved file at its chosen location.');
      }
      if (componentMountedRef.current && (completedCount || failedCount)) {
        notifyIfEnabled(
          preferences.notifications,
          'SONIC — The Ultimate Manager',
          completedCount + ' completed · ' + failedCount + ' failed'
        );
      }
    }
  };

  const cancelActiveDownload = () => {
    if (queueNativeSaveOpen) {
      setVariant('info');
      setMessage('Use Cancel in the native Save As dialog to cancel this queue item.');
      return;
    }
    if (activeControllerRef.current) activeControllerRef.current.abort();
  };

  const pauseQueue = () => {
    if (!queueRunningRef.current || !componentMountedRef.current) return;
    queuePausedRef.current = true;
    setQueuePaused(true);
  };

  const retryQueueItem = itemId => {
    updateQueue(current => current.map(item =>
      item.id === itemId && ['failed', 'cancelled'].includes(item.status)
        ? { ...item, status: 'queued', error: '' }
        : item
    ));
    processQueue();
  };

  const removeQueueItem = itemId => {
    updateQueue(current => current.filter(item => item.id !== itemId || item.status === 'downloading'));
  };

  const enableNotifications = async checked => {
    if (!checked) {
      setPreferences(current => ({ ...current, notifications: false }));
      return;
    }
    if (isDesktop && window.sonicDesktop && typeof window.sonicDesktop.notify === 'function') {
      setPreferences(current => ({ ...current, notifications: true }));
      setVariant('success');
      setMessage('Native desktop notifications are enabled. Your operating system may control whether they are displayed.');
      return;
    }
    if (isAndroidApp && window.sonicAndroidDownloads && typeof window.sonicAndroidDownloads.requestNotifications === 'function') {
      window.sonicAndroidDownloads.requestNotifications();
      setPreferences(current => ({ ...current, notifications: true }));
      setVariant('info');
      setMessage('Android notifications are enabled. Allow the permission prompt if Android displays one.');
      return;
    }
    if (typeof Notification === 'undefined') {
      setVariant('warning');
      setMessage('Desktop notifications are not supported by this browser.');
      return;
    }
    let permission = Notification.permission;
    try {
      if (permission === 'default') permission = await Notification.requestPermission();
    } catch {
      permission = 'denied';
    }
    setPreferences(current => ({ ...current, notifications: permission === 'granted' }));
    if (permission !== 'granted') {
      setVariant('warning');
      setMessage('Notification permission was not granted. Queue processing will still work.');
    }
  };

  const fetchMediaInfo = async event => {
    event.preventDefault();
    if (!url.trim()) {
      setVariant('warning');
      setMessage(mode === 'music' ? 'Paste an individual SoundCloud track URL first.' : 'Enter a video URL first.');
      return;
    }

    const controller = new AbortController();
    infoControllerRef.current = controller;
    setLoadingInfo(true);
    setFormats([]);
    setSubtitleLanguages([]);
    setResolution('');
    setVideoTitle('');
    setVideoThumbnail('');
    setMusicInfo(null);
    setDownloadProgress(0);
    setShowProgress(false);
    setDownloadComplete(false);
    setDownloadFailed(false);
    setMessage('');

    try {
      const endpoint = mode === 'music' ? '/music-info' : '/video-info';
      const response = await axios.post(API_BASE_URL + endpoint, { url: url.trim() }, { timeout: 120000, headers: API_HEADERS, signal: controller.signal });

      if (mode === 'music') {
        setMusicInfo(response.data);
        if (response.data.downloadAvailable) {
          const extension = response.data.originalFormat && response.data.originalFormat.ext;
          setVariant('success');
          setMessage('Original track download is available.' + (extension ? ' Source format: ' + extension.toUpperCase() + '.' : ''));
        } else {
          setVariant('warning');
          setMessage(response.data.streamDownloadAvailable
            ? 'The original file is not available. Sonic can save the available public audio as ' + String(preferences.audioFormat || 'mp3').toUpperCase() + '.'
            : response.data.premiumOnly
              ? 'This SoundCloud track is premium, private, or restricted. Open SoundCloud to listen.'
              : 'No downloadable audio is available for this track. Open SoundCloud to sign in or listen.');
        }
        return;
      }

      const nextFormats = Array.isArray(response.data.formats)
        ? response.data.formats.filter(item => Number(item.height) <= 4320)
        : [];
      setSubtitleLanguages(Array.isArray(response.data.subtitleLanguages)
        ? response.data.subtitleLanguages.filter(item => typeof item === 'string' && item.length <= 32).slice(0, 50)
        : []);
      setVideoTitle(response.data.title || 'Video ready');
      setVideoThumbnail(safeImageUrl(response.data.thumbnail));
      const heights = [...new Set(nextFormats.map(item => String(item.height)))]
        .sort((a, b) => Number(b) - Number(a));
      setFormats(nextFormats);
      const preferredFormat = chooseVideoFormat(nextFormats, preferences.defaultResolution);
      setResolution(preferredFormat ? preferredFormat.resolution : (heights[0] || ''));

      if (!nextFormats.length && preferences.outputType !== 'audio') {
        setVariant('warning');
        setMessage('No downloadable video formats were found for this URL. Switch the output preference to audio-only to try extracting an available audio stream.');
        return;
      }

      setVariant('success');
      setMessage(nextFormats.length
        ? 'Video information loaded. Choose a quality and start the download.'
        : 'Source information loaded. Audio-only extraction is ready.');
    } catch (error) {
      if (!controller.signal.aborted && componentMountedRef.current) {
        setVariant('danger');
        setMessage(await errorMessage(error));
      }
    } finally {
      if (infoControllerRef.current === controller) infoControllerRef.current = null;
      if (componentMountedRef.current) setLoadingInfo(false);
    }
  };

  const resolutions = [...new Set(formats.map(item => String(item.height)))]
    .sort((a, b) => Number(b) - Number(a));
  const fpsOptions = [...new Set(formats
    .filter(item => String(item.height) === resolution && item.fps)
    .map(item => Number(item.fps))
    .filter(Number.isFinite)
  )].sort((a, b) => b - a);

  const startDownload = async event => {
    event.preventDefault();
    if (mode === 'video' && (!url.trim() || (preferences.outputType !== 'audio' && !resolution))) {
      setVariant('warning');
      setMessage('Fetch video information and select a resolution first.');
      return;
    }
    if (mode === 'music' && (!url.trim() || !musicInfo || (!musicInfo.downloadAvailable && !musicInfo.streamDownloadAvailable))) {
      setVariant('warning');
      setMessage('This SoundCloud track does not have downloadable original or public audio.');
      return;
    }

    const controller = new AbortController();
    directDownloadControllerRef.current = controller;
    setLoadingDownload(true);
    if (isAndroidApp) setActiveSection('progress');
    setShowProgress(true);
    setDownloadComplete(false);
    setDownloadFailed(false);
    setDownloadProgress(0);
    setDownloadStage(mode === 'music'
      ? musicInfo.downloadAvailable ? 'Preparing original SoundCloud audio' : 'Preparing available SoundCloud audio'
      : 'Connecting to platform');
    setVariant('info');
    setMessage(mode === 'music'
      ? musicInfo.downloadAvailable ? 'Preparing the original SoundCloud file...' : 'Converting the available SoundCloud audio...'
      : 'Your download session is starting...');

    try {
      const endpoint = mode === 'music' ? '/music-download' : '/download';
      const payload = mode === 'music'
        ? {
          url: url.trim(),
          source: musicInfo.downloadAvailable ? 'original' : 'stream',
          audioFormat: preferences.audioFormat || 'mp3'
        }
        : preferences.outputType === 'audio'
          ? { url: url.trim(), mediaType: 'audio', audioFormat: preferences.audioFormat || 'mp3' }
          : { url: url.trim(), resolution, fps: fps === 'Any' ? null : fps };
      if (mode === 'video' && preferences.outputType !== 'audio') {
        if (preferences.containerFormat && preferences.containerFormat !== 'auto') payload.containerFormat = preferences.containerFormat;
        if (preferences.includeSubtitles && subtitleLanguages.length) {
          payload.includeSubtitles = true;
          payload.subtitleLanguage = preferences.subtitleLanguage === 'all'
            ? 'all'
            : subtitleLanguages.includes(preferences.subtitleLanguage)
              ? preferences.subtitleLanguage
              : subtitleLanguages[0];
        }
      }
      const response = await fetch(API_BASE_URL + endpoint, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'text/event-stream',
          ...API_HEADERS
        },
        body: JSON.stringify(payload),
        signal: controller.signal
      });

      const result = await readDownloadEvents(response, progress => {
        if (!componentMountedRef.current) return;
        if (Number.isFinite(Number(progress.percent))) {
          setDownloadProgress(Math.round(Math.max(0, Math.min(100, Number(progress.percent)))));
        }
        if (progress.stage && componentMountedRef.current) setDownloadStage(progress.stage);
      }, controller.signal);

      if (!result || typeof result.downloadUrl !== 'string') {
        throw new Error('The backend did not return a download link.');
      }

      const delivery = await openDownload(result.downloadUrl, result.filename, API_BASE_URL);
      if (delivery && delivery.savedDownload) {
        setDesktopLibrary(current => [
          delivery.savedDownload,
          ...current.filter(item => item.id !== delivery.savedDownload.id)
        ]);
      }
      const completedAt = new Date().toISOString();
      const completedTitle = mode === 'music'
        ? (musicInfo && musicInfo.title) || 'Downloaded SoundCloud track'
        : videoTitle || 'Downloaded video';
      setHistory(current => [{
        id: 'history-direct-' + Date.now(),
        url: url.trim(),
        mode,
        title: completedTitle,
        filename: result.filename || '',
        downloadedAt: completedAt
      }, ...current.filter(item => item.url !== url.trim())].slice(0, 100));
      setDownloadProgress(100);
      setDownloadStage(isDesktop ? 'File saved to your selected location' : isAndroidApp ? 'File saved to Downloads/Sonic' : 'File ready — browser download started');
      setDownloadComplete(true);
      setVariant(delivery && delivery.libraryWarning ? 'warning' : 'success');
      setMessage(delivery && delivery.libraryWarning
        ? delivery.libraryWarning
        : isDesktop
          ? 'Your file was saved to the location you selected.'
          : isAndroidApp ? 'Your file was saved to Downloads/Sonic on this phone.' : 'Your file is ready. Check your browser download manager for the transfer.');
      notifyIfEnabled(
        preferences.notifications,
        'SONIC — The Ultimate Manager',
        isDesktop
          ? 'Saved ' + (result.filename || 'your media file')
          : 'Your download is ready: ' + (result.filename || 'media file')
      );
    } catch (error) {
      if (!componentMountedRef.current || controller.signal.aborted) return;
      if (error && error.code === 'DOWNLOAD_CANCELLED') {
        setVariant('info');
        setDownloadProgress(0);
        setDownloadFailed(false);
        setDownloadStage('Save cancelled');
        setMessage('Save cancelled. No file was saved.');
      } else {
        setVariant('danger');
        setDownloadProgress(0);
        setDownloadComplete(false);
        setDownloadFailed(true);
        setDownloadStage('Download failed · ready to retry');
        setMessage(await errorMessage(error));
      }
    } finally {
      if (directDownloadControllerRef.current === controller) directDownloadControllerRef.current = null;
      if (componentMountedRef.current) setLoadingDownload(false);
    }
  };

  const navigateTo = (target, fallback = target) => {
    setMenuOpen(false);
    if (isAndroidApp) {
      setActiveSection(target);
      if (target === 'settings') {
        const settings = document.getElementById('settings');
        if (settings) settings.open = true;
      }
      return;
    }
    if (target === 'settings') {
      const settings = document.getElementById('settings');
      if (settings) settings.open = true;
    }
    requestAnimationFrame(() => {
      const element = document.getElementById(target) || document.getElementById(fallback);
      const reducedMotion = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
      element?.scrollIntoView({ behavior: reducedMotion ? 'auto' : 'smooth', block: 'start' });
    });
  };

  const resetDownloadProgress = () => {
    setShowProgress(false);
    setDownloadProgress(0);
    setDownloadStage('');
    setDownloadComplete(false);
    setDownloadFailed(false);
    setMessage('');
    setVariant('info');
  };

  const isMusic = mode === 'music';
  const musicCanDownload = Boolean(musicInfo && (musicInfo.downloadAvailable || musicInfo.streamDownloadAvailable));

  return (
    <div className={'sonic-app' + (isAndroidApp ? ' sonic-app--android sonic-app--view-' + activeSection : '')} data-active-section={activeSection}>
      {launchSplashVisible && <div className={'launch-splash' + (launchSplashLeaving ? ' launch-splash--leaving' : '')} aria-hidden="true">
        <div className="launch-splash-core">
          <div className="launch-splash-emblem">
            <span className="splash-mark-orbit" aria-hidden="true"><i /></span>
            <img src="./sonic-symbol.svg" alt="" />
          </div>
          <strong>SONIC<span>THE ULTIMATE MANAGER</span></strong>
          <small>THE ULTIMATE MANAGER / READY</small>
          <div className="splash-loading-line"><i /></div>
        </div>
      </div>}
      <div className="ambient ambient--cyan" aria-hidden="true" />
      <div className="ambient ambient--violet" aria-hidden="true" />

      <header className="topbar">
        <a className="brand" href="/" aria-label="SONIC — The Ultimate Manager home">
          <img className="brand-wordmark" src="./sonic-wordmark.svg" alt="SONIC — The Ultimate Manager" />
          <span className="brand-orbit" aria-hidden="true"><i /></span>
        </a>
        <div className="topbar-actions">
          {!isDesktop && !isPwaInstalled && (installPrompt || isAppleMobile) && (
            <button type="button" className="pwa-install-button" onClick={installPwa}>
              {isAppleMobile ? 'HOW TO INSTALL' : 'INSTALL APP'}
            </button>
          )}
          <div className="system-status"><span className="status-dot" /> LOCAL NODE <span className="status-divider">/</span> ONLINE</div>
          <button
            className={'menu-toggle' + (menuOpen ? ' menu-toggle--open' : '')}
            type="button"
            aria-label={menuOpen ? 'Close navigation menu' : 'Open navigation menu'}
            aria-expanded={menuOpen}
            aria-controls="sonic-navigation"
            onClick={() => setMenuOpen(open => !open)}
          >
            <span /><span /><span />
          </button>
        </div>
        {menuOpen && <button className="menu-backdrop" type="button" aria-label="Close navigation menu" onClick={() => setMenuOpen(false)} />}
        <nav id="sonic-navigation" className={'menu-drawer' + (menuOpen ? ' menu-drawer--open' : '')} aria-label="Main navigation" aria-hidden={!menuOpen}>
          <span className="menu-eyebrow">COMMAND DECK / JUMP TO</span>
          <button type="button" aria-current={activeSection === 'home' ? 'page' : undefined} onClick={() => navigateTo('home')}>01 <span>HOME</span><i>⌂</i></button>
          <button type="button" aria-current={activeSection === 'source' ? 'page' : undefined} onClick={() => navigateTo('source')}>02 <span>DOWNLOAD</span><i>↓</i></button>
          <button type="button" aria-current={activeSection === 'progress' ? 'page' : undefined} onClick={() => navigateTo('progress', 'source')}>03 <span>PROGRESS</span><i>◌</i></button>
          <button type="button" aria-current={activeSection === 'queue' ? 'page' : undefined} onClick={() => navigateTo('queue')}>04 <span>QUEUE</span><i>≋</i></button>
          <button type="button" aria-current={activeSection === 'downloads' ? 'page' : undefined} onClick={() => navigateTo('downloads')}>05 <span>LIBRARY</span><i>▣</i></button>
          {isAndroidApp && <button type="button" aria-current={activeSection === 'manager' ? 'page' : undefined} onClick={() => navigateTo('manager')}>06 <span>DOWNLOAD MANAGER</span><i>⇩</i></button>}
          {isAndroidApp && <button type="button" aria-current={activeSection === 'torrent' ? 'page' : undefined} onClick={() => navigateTo('torrent')}>07 <span>TORRENT MANAGER</span><i>◈</i></button>}
          <button type="button" aria-current={activeSection === 'settings' ? 'page' : undefined} onClick={() => navigateTo('settings')}>08 <span>SETTINGS</span><i>⚙</i></button>
        </nav>
      </header>

      {pwaInstallHint && <p className="pwa-install-hint" role="status">{pwaInstallHint}</p>}

      <main className="page-content">
        <section className="hero" id="home">
          <div className="eyebrow"><span className="eyebrow-line" /> YOUR ALL-IN-ONE DOWNLOAD COMMAND DECK <span className="eyebrow-index">SYS // 001</span></div>
          <h1>OWN YOUR<br /><span>MEDIA FLOW.</span></h1>
          <p className="hero-copy">Meet SONIC — The Ultimate Manager. Video, music, browser-captured files, torrents and playback in one cyberpunk workspace.</p>
          {isAndroidApp && <div className="home-console">
            <div className="home-console-orbit" aria-hidden="true"><span /><span /><b>SONIC</b></div>
            <div className="home-console-copy"><span className="panel-kicker">SONIC CORE / READY</span><strong>All your downloads, under control.</strong><small>{queue.filter(item => item.status === 'queued').length} in queue <i>·</i> {history.length} recent downloads</small></div>
            <button type="button" className="neon-button neon-button--primary" onClick={() => navigateTo('source')}>OPEN DOWNLOAD DECK <span aria-hidden="true">↗</span></button>
          </div>}
          <div className="home-support" aria-label="Support and project links">
            <a href="https://github.com/KRISHBHADWAL/sonic-downloader"><span className="support-icon" aria-hidden="true">⌘</span><span><strong>SONIC ON GITHUB</strong><small>Explore the code · star the project</small></span><i aria-hidden="true">↗</i></a>
            <a href="https://github.com/KRISHBHADWAL/sonic-downloader/issues/new"><span className="support-icon support-icon--pink" aria-hidden="true">✦</span><span><strong>SUPPORT &amp; FEEDBACK</strong><small>Report a problem or suggest an improvement</small></span><i aria-hidden="true">↗</i></a>
          </div>
        </section>

        {isAndroidApp && activeSection !== 'home' && <div className="mobile-section-ribbon" key={activeSection}>
          <span className="mobile-ribbon-mark"><i /></span>
          <div><small>SONIC / WORKSPACE</small><strong>{({ source: 'DOWNLOAD', progress: 'LIVE PROGRESS', queue: 'QUEUE MANAGER', downloads: 'YOUR LIBRARY', manager: 'DOWNLOAD MANAGER', torrent: 'TORRENT MANAGER', settings: 'SYSTEM SETTINGS' })[activeSection] || 'WORKSPACE'}</strong></div>
          <span className="ribbon-index">{({ source: '02', progress: '03', queue: '04', downloads: '05', manager: '06', torrent: '07', settings: '08' })[activeSection]}</span>
        </div>}

        <section className="download-panel" id="source" aria-label="SONIC download workspace">
          <div className="panel-header">
            <div><span className="panel-kicker">01 / SOURCE INPUT</span><h2>{isMusic ? 'Find your sound' : 'Start your download'}</h2></div>
            <span className="panel-chip"><span /> {isMusic ? 'SOUNDCLOUD MODE' : 'VIDEO MODE'}</span>
          </div>

          <div className="mode-switch-wrap">
            <div className="mode-switch" role="tablist" aria-label="Choose media mode">
              <button
                className={'mode-option' + (!isMusic ? ' mode-option--active mode-option--video' : '')}
                type="button"
                role="tab"
                aria-selected={!isMusic}
                onClick={() => changeMode('video')}
                disabled={loadingDownload}
              >
                <span className="mode-icon" aria-hidden="true">▶</span>
                <span><strong>VIDEO</strong><small>PUBLIC VIDEO SOURCES</small></span>
              </button>
              <button
                className={'mode-option' + (isMusic ? ' mode-option--active mode-option--music' : '')}
                type="button"
                role="tab"
                aria-selected={isMusic}
                onClick={() => changeMode('music')}
                disabled={loadingInfo || loadingDownload}
              >
                <span className="mode-icon" aria-hidden="true">♫</span>
                <span><strong>MUSIC</strong><small>SOUNDCLOUD</small></span>
              </button>
            </div>
            <span className="mode-caption">{isMusic ? 'ORIGINAL FILE OR PUBLIC AUDIO' : 'VIDEO FORMAT CONTROL'}</span>
          </div>

          <form onSubmit={fetchMediaInfo} className="source-form">
            <label htmlFor="media-url">{isMusic ? 'SOUNDCLOUD TRACK OR SET URL' : 'VIDEO SOURCE URL'}</label>
            <div className="url-row">
              <span className="url-prefix" aria-hidden="true">↗</span>
              <input
                id="media-url"
                type="url"
                value={url}
                disabled={loadingDownload}
                onChange={event => updateUrl(event.target.value)}
                placeholder={isMusic ? 'https://soundcloud.com/artist/track' : 'https://youtube.com/watch?v=...'}
                maxLength={2048}
                autoComplete="url"
                required
              />
              <button className="neon-button neon-button--primary" type="submit" disabled={loadingInfo || loadingDownload || loadingPlaylist || !desktopBackendReady}>
                {loadingInfo ? <><span className="button-spinner" /> SCANNING</> : isMusic ? 'SCAN TRACK ↗' : 'ANALYSE LINK ↗'}
              </button>
            </div>
            <div className="field-action-row">
              <button className="text-button" type="button" onClick={pasteCurrentUrl} disabled={loadingDownload}>PASTE FROM CLIPBOARD</button>
              <span className="field-hint">{isMusic
                ? 'SOUNDCLOUD TRACKS · ORIGINAL OR AVAILABLE PUBLIC AUDIO'
                : 'SUPPORTED SOURCES: YOUTUBE · INSTAGRAM · SNAPCHAT · TIKTOK · X · PINTEREST'}</span>
            </div>
          </form>
          <div className="playlist-import-row">
            <button className="text-button" type="button" onClick={fetchPlaylistInfo} disabled={loadingPlaylist || loadingInfo || loadingDownload || !desktopBackendReady}>
              {loadingPlaylist ? 'SCANNING PLAYLIST…' : isMusic ? 'SCAN SOUNDCLOUD SET' : 'SCAN YOUTUBE PLAYLIST'}
            </button>
            <span>Imports individual items into your queue; each item is validated again before downloading.</span>
          </div>

          {isDesktop && !desktopApiReady && (
            <div className="notice notice--warning desktop-runtime-warning" role="alert">
              <strong>CONNECTING TO LOCAL DESKTOP API</strong>
              <p>{desktopApiConfigError || 'Establishing a secure connection to the embedded media service…'}</p>
            </div>
          )}

          {desktopRuntime && !desktopRuntime.ready && (
            <div className="notice notice--warning desktop-runtime-warning" role="alert">
              <strong>DESKTOP MEDIA ENGINE NOT READY</strong>
              <p>{desktopRuntime.message || 'Install Python 3.11 or newer and yt-dlp, then restart the application.'}</p>
              <button type="button" className="text-button" onClick={checkDesktopRuntime}>CHECK AGAIN</button>
            </div>
          )}

          {desktopRuntime && desktopRuntime.ready && (
            <p className="desktop-runtime-ready" role="status">
              <span aria-hidden="true">●</span> DESKTOP MEDIA ENGINE READY · yt-dlp {desktopRuntime.version} · Python {desktopRuntime.pythonVersion || '3.11+'}
            </p>
          )}

          {desktopRuntime && desktopRuntime.ready && !desktopRuntime.youtubeReady && desktopRuntime.youtubeMessage && (
            <div className="notice notice--warning desktop-youtube-warning" role="note">
              <strong>YOUTUBE SUPPORT MAY BE LIMITED</strong>
              <p>{desktopRuntime.youtubeMessage}</p>
            </div>
          )}

          {message && <div className={'notice notice--' + variant} role="status">{message}</div>}

          {playlistInfo && Array.isArray(playlistInfo.entries) && (
            <section className="playlist-result" aria-label="Playlist item selection">
              <div className="workspace-heading">
                <div><span className="panel-kicker">PLAYLIST IMPORT</span><h3>{playlistInfo.title}</h3></div>
                <span className="panel-chip">{playlistInfo.entries.length} ITEMS</span>
              </div>
              <div className="playlist-tools">
                <button type="button" className="text-button" onClick={() => setPlaylistSelected(playlistInfo.entries.map(entry => entry.url))}>SELECT ALL</button>
                <button type="button" className="text-button" onClick={() => setPlaylistSelected([])}>SELECT NONE</button>
                <span>{playlistSelected.length} selected</span>
              </div>
              <div className="playlist-track-list">
                {playlistInfo.entries.map((entry, index) => (
                  <label className="playlist-track" key={entry.url}>
                    <input
                      type="checkbox"
                      checked={playlistSelected.includes(entry.url)}
                      onChange={event => setPlaylistSelected(current => event.target.checked
                        ? [...current, entry.url]
                        : current.filter(urlValue => urlValue !== entry.url))}
                    />
                    <span className="playlist-track-index">{String(index + 1).padStart(2, '0')}</span>
                    {safeImageUrl(entry.thumbnail) && (
                      <img
                        className="playlist-track-thumb"
                        src={safeImageUrl(entry.thumbnail)}
                        alt=""
                        loading="lazy"
                        referrerPolicy="no-referrer"
                      />
                    )}
                    <span className="playlist-track-title">{entry.title}</span>
                    {formatDuration(entry.duration) && <small>{formatDuration(entry.duration)}</small>}
                  </label>
                ))}
              </div>
              {playlistInfo.truncated && <p className="workspace-note">The import is limited to the first 200 items. Split a larger playlist into smaller sections.</p>}
              {playlistInfo.mode === 'music' && <p className="workspace-note">Each SoundCloud track is checked separately. Available public audio can be saved; premium, private, or restricted tracks remain unavailable.</p>}
              <button type="button" className="neon-button neon-button--primary" onClick={addSelectedPlaylist} disabled={!playlistSelected.length}>ADD SELECTED TO QUEUE</button>
            </section>
          )}

          {isMusic && musicInfo && (
            <section className="music-result" aria-label="SoundCloud track information">
              <div className="section-divider"><span>02 / TRACK INTELLIGENCE</span><span className={musicCanDownload ? 'ready-indicator' : 'restricted-indicator'}>{musicInfo.downloadAvailable ? 'ORIGINAL FILE READY' : musicInfo.streamDownloadAvailable ? 'PUBLIC AUDIO READY' : 'DOWNLOAD UNAVAILABLE'}</span></div>
              <div className="track-card">
                {musicInfo.thumbnail
                  ? <img className="track-artwork" src={musicInfo.thumbnail} alt="" loading="lazy" />
                  : <div className="track-artwork track-artwork--placeholder" aria-hidden="true">♫</div>}
                <div className="track-details">
                  <span className="track-overline">SOUNDCLOUD / SINGLE TRACK</span>
                  <h3>{musicInfo.title}</h3>
                  <p>{musicInfo.artist}</p>
                  <div className="track-meta">
                    {formatDuration(musicInfo.duration) && <span>{formatDuration(musicInfo.duration)}</span>}
                    {musicInfo.originalFormat && musicInfo.originalFormat.ext && <span>{musicInfo.originalFormat.ext.toUpperCase()} ORIGINAL</span>}
                    {musicInfo.originalFormat && musicInfo.originalFormat.filesize && <span>{(musicInfo.originalFormat.filesize / (1024 * 1024)).toFixed(1)} MB</span>}
                  </div>
                  <a className="soundcloud-link" href={musicInfo.permalink || url} target={isAndroidApp ? undefined : '_blank'} rel="noreferrer">
                    {musicInfo.downloadAvailable ? 'OPEN ON SOUNDCLOUD' : 'SIGN IN / STREAM ON SOUNDCLOUD'} ↗
                  </a>
                </div>
                <div className={'track-permission' + (musicCanDownload ? ' track-permission--yes' : '')} aria-label={musicInfo.downloadAvailable ? 'Original download available' : musicInfo.streamDownloadAvailable ? 'Public audio available' : 'Download not available'}>
                  <span>{musicCanDownload ? '✓' : '×'}</span>
                  <small>{musicInfo.downloadAvailable ? 'ORIGINAL\nFILE' : musicInfo.streamDownloadAvailable ? 'PUBLIC\nAUDIO' : musicInfo.premiumOnly ? 'RESTRICTED' : 'UNAVAILABLE'}</small>
                </div>
              </div>
              <div className="music-action-row">
                <div className="music-policy-note">
                  {musicInfo.downloadAvailable
                    ? "The uploader has enabled the original file, so Sonic will save that source file."
                    : musicInfo.streamDownloadAvailable
                      ? "No original file is offered. Sonic can save the available audio stream as " + String(preferences.audioFormat || 'mp3').toUpperCase() + ". Only save tracks you have permission to keep."
                      : musicInfo.premiumOnly
                        ? "This track is premium, private, or restricted. Sign in or listen in SoundCloud; Sonic cannot save it."
                        : "Open SoundCloud to sign in or stream. This track has no audio available for Sonic to save."}
                </div>
                <button
                  className="neon-button neon-button--music"
                  type="button"
                  onClick={startDownload}
                  disabled={!musicCanDownload || loadingDownload || loadingInfo || !desktopBackendReady}
                >
                  {loadingDownload ? <><span className="button-spinner" /> PREPARING</> : <><span aria-hidden="true">↓</span> {musicInfo.downloadAvailable ? 'DOWNLOAD ORIGINAL' : 'DOWNLOAD PUBLIC AUDIO'}</>}
                </button>
              </div>
            </section>
          )}

          {!isMusic && (formats.length > 0 || (preferences.outputType === 'audio' && videoTitle)) && (
            <form className="quality-form" onSubmit={startDownload}>
              <div className="section-divider"><span>02 / OUTPUT CONFIGURATION</span><span className="ready-indicator">{preferences.outputType === 'audio' ? 'AUDIO EXTRACTION READY' : 'FORMATS READY'}</span></div>
              <div className="video-preview">
                {videoThumbnail && (
                  <img
                    className="video-preview-thumbnail"
                    src={videoThumbnail}
                    alt=""
                    loading="lazy"
                    referrerPolicy="no-referrer"
                  />
                )}
                <div className="video-title">{videoTitle}</div>
              </div>
              {preferences.outputType === 'audio' && (
                <p className="workspace-note">Audio-only output: {String(preferences.audioFormat || 'mp3').toUpperCase()}. FFmpeg is required for conversion.</p>
              )}
              <div className="quality-grid">
                {preferences.outputType !== 'audio' && (
                  <>
                    <div className="input-block">
                      <label htmlFor="resolution">VIDEO QUALITY</label>
                      <select id="resolution" value={resolution} onChange={event => { setResolution(event.target.value); setFps('Any'); }}>
                        {resolutions.map(item => <option key={item} value={item}>{item}p</option>)}
                      </select>
                    </div>
                    <div className="input-block">
                      <label htmlFor="fps">FRAME RATE</label>
                      <select id="fps" value={fps} onChange={event => setFps(event.target.value)}>
                        <option value="Any">Any available</option>
                        {fpsOptions.map(item => <option key={item} value={item + 'fps'}>{item} FPS or lower</option>)}
                      </select>
                    </div>
                  </>
                )}
                <button className="neon-button neon-button--download" type="submit" disabled={loadingDownload || loadingInfo || !desktopBackendReady || (preferences.outputType !== 'audio' && !resolution)}>
                  {loadingDownload ? <><span className="button-spinner" /> PREPARING</> : <><span aria-hidden="true">↓</span> DOWNLOAD {preferences.outputType === 'audio' ? 'AUDIO' : 'VIDEO'}</>}
                </button>
              </div>
            </form>
          )}

          {showProgress && (
            <section id="progress" className={'progress-panel' + (downloadComplete ? ' progress-panel--complete' : '') + (downloadFailed ? ' progress-panel--failed' : '')} aria-label="Download progress">
              <div className="progress-topline">
                <div><span className="panel-kicker">03 / DOWNLOAD PIPELINE</span><h3>{loadingDownload ? (isMusic ? 'Preparing your track' : 'Preparing your media') : downloadComplete ? 'Ready to roll' : downloadFailed ? 'Download needs attention' : 'Download status'}</h3></div>
                <strong className="progress-value">{downloadProgress}<span>%</span></strong>
              </div>
              <div
                className="sonic-progress"
                role="progressbar"
                aria-label="Media download preparation progress"
                aria-valuemin="0"
                aria-valuemax="100"
                aria-valuenow={downloadProgress}
              >
                <span className="sonic-progress-fill" style={{ width: downloadProgress + '%' }} />
                <span className="sonic-progress-sheen" aria-hidden="true" />
              </div>
              <div className="progress-caption">
                <span className="progress-pulse" />
                <span>{downloadStage || 'Waiting for media engine'}</span>
                <span className="progress-live">{loadingDownload ? 'LIVE' : downloadComplete ? 'COMPLETE' : downloadFailed ? 'RETRY READY' : 'IDLE'}</span>
              </div>
              {(downloadFailed || downloadComplete) && <div className="progress-actions">
                {downloadFailed && <button className="text-button" type="button" onClick={() => startDownload({ preventDefault() {} })}>RETRY DOWNLOAD</button>}
                {downloadFailed && !isMusic && <button className="text-button" type="button" onClick={() => fetchMediaInfo({ preventDefault() {} })}>REFRESH LINK DATA</button>}
                <button className="text-button" type="button" onClick={resetDownloadProgress}>RESET PROGRESS</button>
              </div>}
      <p className="progress-footnote">{isAndroidApp ? 'Live on-device yt-dlp progress. Files are saved to Downloads/Sonic.' : 'Live yt-dlp preparation progress. Your browser manages the final file transfer.'}</p>
            </section>
          )}
          {!showProgress && isAndroidApp && <section id="progress" className="progress-empty-panel" aria-label="Download progress">
            <div className="empty-progress-orbit" aria-hidden="true"><span /><i>◌</i></div>
            <span className="panel-kicker">PIPELINE STANDING BY</span>
            <h2>No active download</h2>
            <p>Your live progress and recovery controls will appear here when a download starts.</p>
            <button type="button" className="neon-button neon-button--primary" onClick={() => navigateTo('source')}>CHOOSE A VIDEO <span aria-hidden="true">↗</span></button>
          </section>}
        </section>

        {isAndroidApp && <section className="workspace-panel torrent-manager-panel" id="torrent" aria-label="Torrent manager">
          <div className="workspace-heading"><div><span className="panel-kicker">07 / PEER TO PEER</span><h2>Torrent manager</h2></div><span className="panel-chip">{torrentTasks.filter(task => ['queued', 'downloading', 'paused'].includes(task.status)).length} ACTIVE</span></div>
          <p className="workspace-note">Add a magnet link or torrent file URL. Transfers run on this device and completed files are saved under Downloads/Sonic.</p>
          <label className="workspace-label" htmlFor="torrent-source">TORRENT / MAGNET LINK</label>
          <div className="workspace-actions">
            <input id="torrent-source" className="managed-torrent-input" value={torrentInput} onChange={event => setTorrentInput(event.target.value)} placeholder="magnet:?xt=urn:btih:… or https://…/file.torrent" autoCapitalize="off" autoCorrect="off" />
            <button type="button" className="text-button" onClick={addTorrent} disabled={!torrentInput.trim()}>ADD TORRENT</button>
          </div>
          {torrentMessage && <p className="managed-download-message" role="status" aria-live="polite">{torrentMessage}</p>}
          <div className="managed-download-list managed-torrent-list">
            {torrentTasks.map(task => <article className="managed-download-card" key={task.id}>
              <div className="managed-download-summary"><span className={'queue-status queue-status--' + task.status}>{task.status.toUpperCase()}</span><strong>{task.name}</strong><small>TORRENT · {task.progress}%</small>{task.error && <small className="queue-error">{task.error}</small>}</div>
              {['downloading', 'paused'].includes(task.status) && <div className="managed-download-progress" role="progressbar" aria-label={'Torrent progress for ' + task.name} aria-valuemin="0" aria-valuemax="100" aria-valuenow={task.progress}><span style={{ width: task.progress + '%' }} /></div>}
              <div className="managed-download-actions">
                {task.status === 'downloading' && <button type="button" className="text-button" onClick={() => controlTorrent(task.id, 'pause')}>Ⅱ PAUSE</button>}
                {task.status === 'paused' && <button type="button" className="text-button" onClick={() => controlTorrent(task.id, 'resume')}>▶ RESUME</button>}
                {['failed', 'cancelled'].includes(task.status) && <button type="button" className="text-button" onClick={() => controlTorrent(task.id, 'resume')}>RETRY</button>}
                {['downloading', 'paused', 'queued'].includes(task.status) && <button type="button" className="text-button queue-error" onClick={() => controlTorrent(task.id, 'cancel')}>CANCEL</button>}
                {['completed', 'failed', 'cancelled'].includes(task.status) && <button type="button" className="text-button" onClick={() => controlTorrent(task.id, 'remove')}>REMOVE</button>}
              </div>
            </article>)}
            {!torrentTasks.length && <p className="workspace-empty">Magnet links and torrent files appear here. Downloads save under Downloads/Sonic.</p>}
          </div>
        </section>}

        {isAndroidApp && <section className="workspace-panel direct-manager-panel" id="manager" aria-label="Direct file download manager">
          <div className="workspace-heading"><div><span className="panel-kicker">06 / DIRECT FILE TRANSFERS</span><h2>Download manager</h2></div><span className="panel-chip">{managedTasks.filter(task => ['queued', 'downloading', 'scheduled'].includes(task.status)).length} ACTIVE</span></div>
          <p className="workspace-note">Manage direct file links separately from media downloads. Transfers run in the background, can resume when the server supports byte ranges, and save to Downloads/Sonic.</p>
          <div className="workspace-actions"><button type="button" className="neon-button neon-button--primary" onClick={() => getAndroidBridge()?.openDownloadBrowser?.('')}>OPEN DOWNLOAD BROWSER ↗</button></div>
          <label className="workspace-label" htmlFor="managed-download-urls">DIRECT FILE LINKS · ONE PER LINE</label>
          <textarea
            id="managed-download-urls"
            className="batch-input"
            value={managedInput}
            onChange={event => setManagedInput(event.target.value)}
            placeholder="https://example.com/archive.zip"
            rows={3}
            autoCapitalize="off"
            autoCorrect="off"
          />
          <div className="managed-download-options">
            <label htmlFor="managed-download-schedule">START LATER <span>OPTIONAL</span></label>
            <input id="managed-download-schedule" type="datetime-local" value={managedSchedule} onChange={event => setManagedSchedule(event.target.value)} />
          </div>
          <div className="workspace-actions">
            <button type="button" className="text-button" onClick={pasteManagedLinks}>PASTE LINKS</button>
            <button type="button" className="neon-button neon-button--primary" onClick={addManagedDownloads} disabled={!managedInput.trim()}>ADD DOWNLOADS</button>
          </div>
          {managedMessage && <p className="managed-download-message" role="status" aria-live="polite">{managedMessage}</p>}
          <div className="managed-download-toolbar">
            <label className="workspace-label" htmlFor="managed-download-filter">FILTER FILES</label>
            <select id="managed-download-filter" value={managedFilter} onChange={event => setManagedFilter(event.target.value)}>
              {['all', 'downloading', 'queued', 'scheduled', 'completed', 'failed', 'audio', 'video', 'images', 'documents', 'archives', 'other'].map(category => <option key={category} value={category}>{category === 'all' ? 'All downloads' : category[0].toUpperCase() + category.slice(1)}</option>)}
            </select>
            <button type="button" className="text-button" onClick={() => managedTasks.filter(task => task.status === 'completed').forEach(task => manageDirectDownload(task.id, 'remove'))}>CLEAR FINISHED</button>
          </div>
          <div className="managed-download-list">
            {managedTasks.filter(task => managedFilter === 'all' || task.status === managedFilter || task.category === managedFilter).map(task => {
              const percent = task.total > 0 ? Math.min(100, Math.round(task.bytes * 100 / task.total)) : 0;
              return <article className="managed-download-card" key={task.id}>
                <div className="managed-download-summary">
                  <span className={'queue-status queue-status--' + task.status}>{task.status.toUpperCase()}</span>
                  <strong>{task.filename}</strong>
                  <small>{task.category.toUpperCase()} · {formatBytes(task.bytes)}{task.total > 0 ? ' / ' + formatBytes(task.total) : ''}</small>
                  {task.error && <small className="queue-error">{task.error}</small>}
                  {task.status === 'scheduled' && task.scheduledAt > 0 && <small>Starts {new Date(task.scheduledAt).toLocaleString()}</small>}
                </div>
                {task.status === 'downloading' && <div className="managed-download-progress" role="progressbar" aria-label={'Download progress for ' + task.filename} aria-valuemin="0" aria-valuemax="100" aria-valuenow={percent}><span style={{ width: percent + '%' }} /></div>}
                <div className="managed-download-actions">
                  {task.status === 'downloading' && <button type="button" className="text-button" onClick={() => manageDirectDownload(task.id, 'pause')}>Ⅱ PAUSE</button>}
                  {['queued', 'scheduled', 'paused'].includes(task.status) && <button type="button" className="text-button" onClick={() => manageDirectDownload(task.id, 'resume')}>{task.status === 'scheduled' ? 'START NOW' : '▶ RESUME'}</button>}
                  {['failed', 'cancelled'].includes(task.status) && <button type="button" className="text-button" onClick={() => manageDirectDownload(task.id, 'retry')}>RETRY</button>}
                  {['queued', 'scheduled', 'downloading', 'paused'].includes(task.status) && <button type="button" className="text-button queue-error" onClick={() => manageDirectDownload(task.id, 'cancel')}>CANCEL</button>}
                  {task.status === 'completed' && task.contentUri && <button type="button" className="text-button" onClick={() => getAndroidBridge().openSavedDownload(task.contentUri)}>OPEN FILE</button>}
                  {!['downloading', 'queued', 'scheduled', 'paused'].includes(task.status) && <button type="button" className="text-button" onClick={() => manageDirectDownload(task.id, 'remove')}>REMOVE</button>}
                </div>
              </article>;
            })}
            {!managedTasks.some(task => managedFilter === 'all' || task.status === managedFilter || task.category === managedFilter) && <p className="workspace-empty">No downloads in this view yet. Paste a direct file link above to get started.</p>}
          </div>
          <p className="workspace-note">Up to two direct downloads can run at once. Scheduled items use Android alarms. Some servers do not support resumable byte-range downloads; those links restart if interrupted.</p>
        </section>}

        <section className="workspace-panel" id="queue" aria-label="Download queue">
          <div className="workspace-heading">
            <div><span className="panel-kicker">04 / DOWNLOAD WORKSPACE</span><h2>Queue manager</h2></div>
            <span className="panel-chip">{queue.filter(item => item.status === 'queued').length} WAITING</span>
          </div>
          <label className="workspace-label" htmlFor="batch-urls">PASTE MULTIPLE URLS · ONE PER LINE</label>
          <textarea
            id="batch-urls"
            className="batch-input"
            value={queueInput}
            onChange={event => setQueueInput(event.target.value)}
            onDragOver={event => event.preventDefault()}
            onDrop={event => {
              event.preventDefault();
              const dropped = event.dataTransfer.getData('text/uri-list') || event.dataTransfer.getData('text/plain');
              if (dropped) setQueueInput(current => current ? current + '\n' + dropped : dropped);
            }}
            placeholder={mode === 'music'
              ? 'https://soundcloud.com/artist/track-one\nhttps://soundcloud.com/artist/track-two'
              : 'https://www.youtube.com/watch?v=video-one\nhttps://www.youtube.com/watch?v=video-two'}
            rows={3}
          />
          <div className="workspace-actions">
            <button type="button" className="text-button" onClick={pasteQueue}>PASTE CLIPBOARD</button>
            <button type="button" className="text-button" onClick={() => setQueueInput('')}>CLEAR INPUT</button>
            <button type="button" className="neon-button neon-button--primary" onClick={() => { addQueueUrls(queueInput); setQueueInput(''); }} disabled={!queueInput.trim()}>ADD TO QUEUE</button>
          </div>
          <div className="queue-actions">
            <button type="button" className="neon-button neon-button--download" onClick={processQueue} disabled={queueRunning || !desktopBackendReady || !queue.some(item => item.status === 'queued')}> {queueRunning ? 'QUEUE RUNNING' : queuePaused ? 'RESUME QUEUE' : 'START QUEUE'} </button>
            <button type="button" className="text-button" onClick={pauseQueue} disabled={!queueRunning || queuePaused}>PAUSE AFTER CURRENT</button>
            <button
              type="button"
              className="text-button"
              onClick={cancelActiveDownload}
              disabled={!queueRunning || queueNativeSaveOpen}
            >{queueNativeSaveOpen ? 'NATIVE SAVE IN PROGRESS' : 'CANCEL CURRENT'}</button>
            <button type="button" className="text-button" onClick={() => updateQueue(current => current.filter(item => item.status !== 'completed'))}>CLEAR COMPLETED</button>
          </div>
          <div className="queue-list">
            {queue.length ? queue.map(item => (
              <div className="queue-item" key={item.id}>
                <div className="queue-item-main">
                  <div className="queue-item-preview">
                    <div className="queue-item-artwork" aria-hidden="true">
                      <span>{item.mode === 'music' ? '♫' : '▶'}</span>
                      {item.thumbnail && <img src={item.thumbnail} alt="" loading="lazy" referrerPolicy="no-referrer" onError={event => { event.currentTarget.style.display = 'none'; }} />}
                    </div>
                    <div className="queue-item-summary">
                      <span className={'queue-status queue-status--' + item.status}>{item.status.toUpperCase()}</span>
                      <strong>{item.title || item.url}</strong>
                      <small>{item.mode === 'music' ? 'SOUNDCLOUD' : 'VIDEO'} · {item.filename || item.url}</small>
                    </div>
                  </div>
                  {item.status === 'downloading' && (
                    <>
                      <div className="queue-progress" role="progressbar" aria-label="Queue item progress" aria-valuemin="0" aria-valuemax="100" aria-valuenow={item.progress || 0}>
                        <span style={{ width: (item.progress || 0) + '%' }} />
                      </div>
                      <small>{item.progress || 0}% · {item.stage || 'Preparing download'}</small>
                    </>
                  )}
                  {item.error && <small className="queue-error">{item.error}</small>}
                </div>
                <div className="queue-item-actions">
                  {item.status === 'downloading' && <>
                    <button
                      type="button"
                      className="text-button queue-control-button queue-control-button--pause"
                      onClick={pauseQueue}
                      disabled={queuePaused || !queueRunning}
                      aria-label="Pause queue after this item"
                      title="Finish this item, then pause the queue"
                    ><span aria-hidden="true">Ⅱ</span> PAUSE</button>
                    <button
                      type="button"
                      className="text-button queue-control-button queue-control-button--cancel"
                      onClick={cancelActiveDownload}
                      disabled={queueNativeSaveOpen}
                      aria-label="Cancel current queue item"
                      title={queueNativeSaveOpen ? 'Cancel from the native Save As dialog' : 'Cancel this item and continue with the queue'}
                    ><span aria-hidden="true">×</span> CANCEL</button>
                  </>}
                  {['failed', 'cancelled'].includes(item.status) && <button type="button" className="text-button" disabled={!desktopBackendReady} onClick={() => retryQueueItem(item.id)}>RETRY</button>}
                  {item.status !== 'downloading' && <button type="button" className="text-button" onClick={() => removeQueueItem(item.id)}>{item.status === 'queued' ? 'CANCEL' : 'REMOVE'}</button>}
                </div>
              </div>
            )) : <p className="workspace-empty">Your queue is empty. Add URLs above or import a playlist.</p>}
          </div>
          <p className="workspace-note">{queueNativeSaveOpen
            ? 'Sonic is saving the prepared file to your selected desktop location. If the Save As dialog is still open, use its Cancel button; after choosing a destination, let the local file transfer finish.'
            : isAndroidApp
              ? 'Queue items run one at a time. Each completed file is saved on this phone in Downloads/Sonic.'
              : 'Queue jobs run one at a time. In the desktop app, each item opens a native save dialog and successful saves appear in the local file library. In the web app, the browser download manager controls the save location.'}</p>
        </section>

        <section className="workspace-panel" id="downloads" aria-label="Download history">
          <div className="workspace-heading">
            <div><span className="panel-kicker">05 / DOWNLOAD HISTORY</span><h2>{isAndroidApp ? 'Recent downloads' : 'Recent download hand-offs'}</h2></div>
            <span className="panel-chip">{history.length} SAVED</span>
          </div>
          {history.length ? (
            <div className="history-list">
              {history.map(item => (
                <div className="history-item" key={item.id}>
                  <div><strong>{item.title}</strong><small>{item.filename || item.url} · {new Date(item.downloadedAt).toLocaleString()}</small></div>
                  <button type="button" className="text-button" onClick={() => addQueueUrls([item.url], item.mode)}>QUEUE AGAIN</button>
                </div>
              ))}
            </div>
          ) : <p className="workspace-empty">{isAndroidApp ? 'Completed downloads saved on this phone will appear here.' : 'Completed queue items handed to the browser appear here. This history does not scan or verify files in your Downloads folder.'}</p>}
          {history.length > 0 && <button type="button" className="text-button" onClick={() => setHistory([])}>CLEAR HISTORY</button>}

          {(isDesktop || isAndroidApp) && (
            <section className="desktop-library" aria-label="Saved files on this computer">
              <div className="workspace-heading">
                <div><span className="panel-kicker">NATIVE FILE LIBRARY</span><h3>{isAndroidApp ? 'Saved on this phone' : 'Saved on this computer'}</h3></div>
                <button type="button" className="text-button" onClick={refreshDesktopLibrary}>REFRESH</button>
              </div>
              {desktopLibrary.length > 0 && (
                <div className="desktop-library-controls">
                  <input
                    type="search"
                    aria-label="Search saved files"
                    value={desktopLibrarySearch}
                    onChange={event => setDesktopLibrarySearch(event.target.value)}
                    placeholder="Search saved filenames"
                  />
                  <select
                    aria-label="Sort saved files"
                    value={desktopLibrarySort}
                    onChange={event => setDesktopLibrarySort(event.target.value)}
                  >
                    <option value="newest">Newest first</option>
                    <option value="name">Name A–Z</option>
                    <option value="size">Largest first</option>
                  </select>
                </div>
              )}
              {visibleDesktopLibrary.length ? (
                <div className="history-list">
                  {visibleDesktopLibrary.map(item => (
                    <div className="history-item" key={item.id}>
                      <div>
                        <strong>{item.filename}</strong>
                        <small>{formatBytes(item.size)} · {new Date(item.savedAt).toLocaleString()}{item.exists === false ? ' · FILE NOT FOUND' : ''}</small>
                      </div>
                      <button
                        type="button"
                        className={isAndroidApp && isPlayableMediaFilename(item.filename) ? 'text-button play-media-button' : 'text-button'}
                        disabled={item.exists === false}
                        onClick={async () => {
                          try {
                            if (isAndroidApp && isPlayableMediaFilename(item.filename)) playSavedMedia(item);
                            else if (isAndroidApp) window.sonicAndroidDownloads.openSavedDownload(item.id);
                            else await window.sonicDesktop.showSavedDownload(item.id);
                          } catch (error) {
                            setVariant('warning');
                            setMessage(error && error.message ? error.message : 'Could not show that saved file.');
                          }
                        }}
                      >{isAndroidApp && isPlayableMediaFilename(item.filename) ? 'PLAY IN SONIC' : isAndroidApp ? 'OPEN FILE' : 'SHOW IN FOLDER'}</button>
                      <button
                        type="button"
                        className="text-button queue-error"
                        onClick={async () => {
                          try {
                            const result = isAndroidApp
                              ? JSON.parse(window.sonicAndroidDownloads.deleteSavedDownload(item.id))
                              : await window.sonicDesktop.deleteSavedDownload(item.id);
                            if (!componentMountedRef.current) return;
                            if (result && !result.cancelled) {
                              setDesktopLibrary(current => current.filter(saved => saved.id !== item.id));
                              setVariant('success');
                              setMessage(result.fileMissing
                                ? 'Removed the missing file from the local library.'
                                : 'Deleted the saved file.');
                            }
                          } catch (error) {
                            if (!componentMountedRef.current) return;
                            setVariant('danger');
                            setMessage(error && error.message ? error.message : 'Could not delete that saved file.');
                          }
                        }}
                      >DELETE FILE</button>
                    </div>
                  ))}
                </div>
              ) : desktopLibrary.length > 0 ? (
                <p className="workspace-empty">No saved files match that search.</p>
              ) : <p className="workspace-empty">{isAndroidApp ? 'Files in Downloads/Sonic on this phone will appear here.' : 'Files saved through the desktop app will appear here. The web app cannot read your computer\'s Downloads folder.'}</p>}
            </section>
          )}
        </section>

        <details className="workspace-panel settings-panel" id="settings">
            <summary>{isAndroidApp ? 'DOWNLOAD SETTINGS' : 'SETTINGS & DESKTOP OPTIONS'}</summary>
          <div className="settings-grid">
            {!isAndroidApp && <label htmlFor="mobile-api-token">PHONE API PAIRING CODE</label>}
            {!isAndroidApp && (
            <div className="mobile-token-setting">
              <input
                id="mobile-api-token"
                type="password"
                value={browserApiToken}
                onChange={event => {
                  const value = event.target.value;
                  setBrowserApiToken(value);
                  try {
                    if (value) window.localStorage.setItem('sonicApiToken', value);
                    else window.localStorage.removeItem('sonicApiToken');
                  } catch { /* Continue with the in-memory token if storage is unavailable. */ }
                }}
                autoComplete="off"
                spellCheck="false"
                placeholder="Only needed for phone access"
              />
              <small>Enter the temporary code shown by the mobile server terminal.</small>
            </div>
            )}
            {isAndroidApp && <>
              <label htmlFor="android-engine-update">ON-DEVICE YT-DLP ENGINE</label>
              <button id="android-engine-update" className="neon-button neon-button--primary" type="button" onClick={updateMediaEngine} disabled={engineUpdating}>
                {engineUpdating ? 'CHECKING ENGINE…' : 'CHECK FOR ENGINE UPDATE'}
              </button>
              <section className={'app-updater-card app-updater-card--' + appUpdateState.type} aria-label="SONIC app updater">
                <div className="app-updater-heading">
                  <div><span>SONIC APP UPDATER</span><small>Installed version {installedAppVersion || '—'}</small></div>
                  <i aria-hidden="true">↻</i>
                </div>
                <p className="app-updater-message" role="status" aria-live="polite">
                  {appUpdateState.message || 'Check GitHub for a verified SONIC update for this phone.'}
                </p>
                {appUpdateState.type === 'download-start' || appUpdateState.type === 'download-progress' ? (
                  <div className="app-updater-progress" role="progressbar" aria-label="App update download progress" aria-valuemin="0" aria-valuemax="100" aria-valuenow={appUpdateState.progress || 0}>
                    <span style={{ width: (appUpdateState.progress || 0) + '%' }} />
                    <small>{appUpdateState.progress || 0}%</small>
                  </div>
                ) : null}
                {appUpdateState.version && <small className="app-updater-version">{appUpdateState.type === 'up-to-date' ? 'CURRENT' : 'LATEST'} / v{appUpdateState.version}</small>}
                <div className="app-updater-actions">
                  <button type="button" className="neon-button" onClick={checkForAppUpdate} disabled={['check-start', 'download-start', 'download-progress', 'install-start', 'install-confirmation'].includes(appUpdateState.type)}>
                    {appUpdateState.type === 'check-start' ? 'CHECKING…' : 'CHECK FOR APP UPDATE'}
                  </button>
                  {['update-available'].includes(appUpdateState.type) || (appUpdateState.type === 'error' && appUpdateState.releaseUrl) ? (
                    <button type="button" className="neon-button neon-button--primary" onClick={downloadAppUpdate}>DOWNLOAD UPDATE</button>
                  ) : null}
                  {['download-ready', 'install-permission-required', 'install-failed'].includes(appUpdateState.type) ? (
                    <button type="button" className="neon-button neon-button--primary" onClick={installAppUpdate}>
                      {appUpdateState.type === 'install-permission-required' ? 'CONTINUE INSTALL' : 'INSTALL UPDATE'}
                    </button>
                  ) : null}
                </div>
                <small className="app-updater-footnote">Downloads are checksum and signing key verified before Android opens its installer.</small>
              </section>
            </>}
            <label htmlFor="default-resolution">DEFAULT VIDEO QUALITY</label>
            <select id="default-resolution" value={preferences.defaultResolution} onChange={event => setPreferences(current => ({ ...current, defaultResolution: event.target.value }))}>
              <option value="480">480p</option>
              <option value="720">720p</option>
              <option value="1080">1080p</option>
              <option value="1440">1440p</option>
              <option value="2160">2160p</option>
            </select>
            <label htmlFor="output-type">VIDEO SOURCE OUTPUT</label>
            <select id="output-type" value={preferences.outputType || 'video'} onChange={event => setPreferences(current => ({ ...current, outputType: event.target.value }))}>
              <option value="video">Video file</option>
              <option value="audio">Extract audio only</option>
            </select>
            <label htmlFor="audio-format">AUDIO EXTRACTION FORMAT</label>
            <select id="audio-format" value={preferences.audioFormat || 'mp3'} onChange={event => setPreferences(current => ({ ...current, audioFormat: event.target.value }))}>
              <option value="mp3">MP3</option>
              <option value="m4a">M4A</option>
              <option value="opus">Opus</option>
            </select>
            <label htmlFor="container-format">VIDEO CONTAINER</label>
            <select id="container-format" value={preferences.containerFormat || 'auto'} onChange={event => setPreferences(current => ({ ...current, containerFormat: event.target.value }))}>
              <option value="auto">Automatic</option>
              <option value="mp4">MP4</option>
              <option value="mkv">MKV</option>
              <option value="webm">WebM</option>
            </select>
            <label className="notification-setting" htmlFor="include-subtitles">
              <input id="include-subtitles" type="checkbox" checked={Boolean(preferences.includeSubtitles)} disabled={preferences.outputType === 'audio' || !subtitleLanguages.length} onChange={event => setPreferences(current => ({ ...current, includeSubtitles: event.target.checked }))} />
              EMBED AVAILABLE SUBTITLES IN VIDEO
            </label>
            <label htmlFor="subtitle-language">SUBTITLE LANGUAGE</label>
            <select id="subtitle-language" value={preferences.subtitleLanguage || (subtitleLanguages[0] || 'en')} disabled={!subtitleLanguages.length || preferences.outputType === 'audio'} onChange={event => setPreferences(current => ({ ...current, subtitleLanguage: event.target.value }))}>
              {subtitleLanguages.length ? subtitleLanguages.map(language => <option key={language} value={language}>{language}</option>) : <option value="en">Not available for the current video</option>}
            </select>
            <label className="notification-setting" htmlFor="queue-notifications">
              <input id="queue-notifications" type="checkbox" checked={Boolean(preferences.notifications)} onChange={event => enableNotifications(event.target.checked)} />
              {isAndroidApp ? 'ENABLE DOWNLOAD NOTIFICATIONS' : 'ENABLE DESKTOP NOTIFICATIONS'}
            </label>
          </div>
          <p className="workspace-note">Output preferences apply to direct video downloads and the queue. Audio extraction and subtitle embedding require FFmpeg to be installed alongside yt-dlp. Subtitle choices come from the current video for direct downloads and from each queue item's own metadata. Preferences, queue state and browser hand-off history are saved locally. In the desktop app, the native library lists files saved through its save dialog; it does not scan other folders.</p>
          <a className="text-button desktop-roadmap-link" href="https://github.com/KRISHBHADWAL/sonic-downloader/tree/master/desktop" target="_blank" rel="noreferrer">DESKTOP SETUP & PACKAGING NOTES ↗</a>
        </details>

        <div className="trust-row">
          <span><i>✦</i> FORMAT CONTROL</span>
          <span><i>◈</i> ORIGINAL DOWNLOADS</span>
          <span><i>⌁</i> LOCAL FILE DELIVERY</span>
        </div>
      </main>

      <footer className="page-footer">
        <span>SONIC / THE ULTIMATE MANAGER</span>
        <span>YOUR DOWNLOADS. YOUR DEVICE. YOUR CONTROL.</span>
      </footer>

    </div>
  );
};

export default Downloader;
