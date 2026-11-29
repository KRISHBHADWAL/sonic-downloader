'use strict';

const {
  app: electronApp,
  BrowserWindow,
  clipboard,
  dialog,
  ipcMain,
  Menu,
  Notification,
  protocol,
  session,
  shell
} = require('electron');
const { detectMediaRuntime } = require('./runtime.cjs');
const { stageSavedFileDeletion } = require('./library.cjs');
const { randomUUID } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { pipeline } = require('node:stream/promises');
const { Readable } = require('node:stream');
const { executeFile } = require('./process.cjs');
const {
  validateNativeDownloadRequest,
  validateExternalUrl,
  isTrustedAppUrl,
  isAllowedRendererProtocolMethod
} = require('./security.cjs');

const APP_SCHEME = 'sonic';
const APP_HOST = 'app';
const APP_ORIGIN = APP_SCHEME + '://' + APP_HOST;
const HOST = '127.0.0.1';
const API_TOKEN = randomUUID();
const SINGLE_INSTANCE = electronApp.requestSingleInstanceLock();

protocol.registerSchemesAsPrivileged([{
  scheme: APP_SCHEME,
  privileges: {
    standard: true,
    secure: true,
    supportFetchAPI: true,
    corsEnabled: true,
    stream: true
  }
}]);

let mainWindow = null;
let apiServer = null;
let apiBaseUrl = null;
let backendModule = null;
let runtimeStatus = {
  ready: false,
  version: '',
  message: 'The media engine has not been checked yet.'
};
let savedDownloadsFile = '';
let savedDownloadsWriteQueue = Promise.resolve();

function rendererDirectory() {
  return path.join(electronApp.getAppPath(), 'dist');
}

function registerRendererProtocol() {
  const root = path.resolve(rendererDirectory());
  const contentTypes = {
    '.html': 'text/html; charset=utf-8',
    '.js': 'text/javascript; charset=utf-8',
    '.mjs': 'text/javascript; charset=utf-8',
    '.css': 'text/css; charset=utf-8',
    '.json': 'application/json; charset=utf-8',
    '.svg': 'image/svg+xml',
    '.png': 'image/png',
    '.jpg': 'image/jpeg',
    '.jpeg': 'image/jpeg',
    '.webp': 'image/webp',
    '.ico': 'image/x-icon',
    '.woff': 'font/woff',
    '.woff2': 'font/woff2',
    '.txt': 'text/plain; charset=utf-8',
    '.gif': 'image/gif',
    '.avif': 'image/avif',
    '.webmanifest': 'application/manifest+json'
  };
  const contentSecurityPolicy = [
    "default-src 'self'",
    "script-src 'self'",
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' https: data: blob:",
    "connect-src 'self' http://127.0.0.1:*",
    "font-src 'self' data:",
    "media-src 'self' https: blob:",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "frame-ancestors 'none'"
  ].join('; ');

  protocol.handle(APP_SCHEME, async request => {
    if (!isAllowedRendererProtocolMethod(request.method)) {
      return new Response('Method not allowed', {
        status: 405,
        headers: { Allow: 'GET' }
      });
    }

    let requestUrl;
    try {
      requestUrl = new URL(request.url);
    } catch {
      return new Response('Bad request', { status: 400 });
    }

    if (requestUrl.host !== APP_HOST || requestUrl.search || requestUrl.hash) {
      return new Response('Not found', { status: 404 });
    }

    let pathname;
    try {
      pathname = decodeURIComponent(requestUrl.pathname || '/');
    } catch {
      return new Response('Bad path', { status: 400 });
    }
    const filePath = await resolveTrustedRendererAssetPath(root, pathname);
    if (!filePath) return new Response('Forbidden', { status: 403 });

    try {
      const content = await fs.promises.readFile(filePath);
      const headers = {
        'Content-Type': contentTypes[path.extname(filePath).toLowerCase()] || 'application/octet-stream',
        'X-Content-Type-Options': 'nosniff',
        'Content-Security-Policy': contentSecurityPolicy,
        'Referrer-Policy': 'no-referrer',
        'X-Frame-Options': 'DENY'
      };
      return new Response(content, { status: 200, headers });
    } catch (error) {
      return new Response(error.code === 'ENOENT' ? 'Not found' : 'Unable to read application asset', {
        status: error.code === 'ENOENT' ? 404 : 500
      });
    }
  });
}

async function startBackend() {
  const userDataDirectory = electronApp.getPath('userData');
  const downloadsDirectory = path.join(userDataDirectory, 'downloads');
  savedDownloadsFile = path.join(userDataDirectory, 'saved-downloads.json');

  process.env.HOST = HOST;
  process.env.PORT = '0';
  process.env.CORS_ORIGIN = APP_ORIGIN;
  process.env.SONIC_API_TOKEN = API_TOKEN;
  process.env.DOWNLOAD_DIR = downloadsDirectory;

  const defaultCookieFile = path.join(userDataDirectory, 'soundcloud-cookies.txt');
  if (!process.env.SOUNDCLOUD_COOKIES_FILE && fs.existsSync(defaultCookieFile)) {
    process.env.SOUNDCLOUD_COOKIES_FILE = defaultCookieFile;
  }

  fs.mkdirSync(downloadsDirectory, { recursive: true });

  const backendPath = electronApp.isPackaged
    ? path.join(process.resourcesPath, 'backend', 'server.js')
    : path.join(__dirname, '..', 'backend', 'server.js');
  if (!fs.existsSync(backendPath)) {
    throw new Error('The Sonic Downloader backend could not be found at ' + backendPath);
  }

  backendModule = require(backendPath);
  delete process.env.SONIC_API_TOKEN;
  apiServer = backendModule.app.listen(0, HOST);

  await new Promise((resolve, reject) => {
    apiServer.once('error', reject);
    apiServer.once('listening', resolve);
  });

  const address = apiServer.address();
  if (!address || typeof address !== 'object' || !address.port) {
    throw new Error('The local media API did not acquire a valid loopback port.');
  }
  apiBaseUrl = 'http://' + HOST + ':' + address.port;
  backendModule.startDownloadCleanup();
}

async function checkMediaRuntime() {
  runtimeStatus = await detectMediaRuntime({
    pythonCommand: process.env.PYTHON_COMMAND || (process.platform === 'win32' ? 'py' : 'python3'),
    execute: (command, args) => executeFile(command, args, {
      timeout: 8000,
      windowsHide: true,
      maxBuffer: 1024 * 1024
    })
  });

  if (runtimeStatus.jsRuntime) process.env.SONIC_YTDLP_JS_RUNTIME = runtimeStatus.jsRuntime;
  else delete process.env.SONIC_YTDLP_JS_RUNTIME;
  return runtimeStatus;
}

function readSavedDownloads() {
  try {
    const parsed = JSON.parse(fs.readFileSync(savedDownloadsFile, 'utf8'));
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(item =>
      item &&
      typeof item.id === 'string' &&
      typeof item.filename === 'string' &&
      typeof item.filePath === 'string' &&
      !item.filePath.includes('\\0') &&
      path.isAbsolute(item.filePath) &&
      typeof item.savedAt === 'string'
    );
  } catch {
    return [];
  }
}

async function writeSavedDownloads(items) {
  fs.mkdirSync(path.dirname(savedDownloadsFile), { recursive: true });
  const temporaryPath = savedDownloadsFile + '.' + randomUUID() + '.tmp';
  try {
    await fs.promises.writeFile(temporaryPath, JSON.stringify(items, null, 2), { mode: 0o600 });
    await replaceFileSafely(temporaryPath, savedDownloadsFile);
  } catch (error) {
    await fs.promises.unlink(temporaryPath).catch(() => {});
    throw error;
  }
}

function publicSavedDownload(item) {
  return {
    id: item.id,
    filename: item.filename,
    savedAt: item.savedAt,
    size: item.size,
    exists: fs.existsSync(item.filePath)
  };
}

async function addSavedDownload(filePath) {
  const stats = await fs.promises.stat(filePath);
  if (!stats.isFile()) throw new Error('The saved path is not a regular file.');

  const entry = {
    id: randomUUID(),
    filename: path.basename(filePath),
    filePath: path.resolve(filePath),
    savedAt: new Date().toISOString(),
    size: stats.size
  };

  const saveOperation = savedDownloadsWriteQueue.then(async () => {
    const current = readSavedDownloads().filter(item => item.filePath !== entry.filePath);
    await writeSavedDownloads([entry, ...current].slice(0, 200));
    return publicSavedDownload(entry);
  });
  savedDownloadsWriteQueue = saveOperation.catch(() => {});
  return saveOperation;
}

async function removeSavedDownload(id) {
  const removalOperation = savedDownloadsWriteQueue.then(async () => {
    const current = readSavedDownloads();
    const entry = current.find(item => item.id === id);
    if (!entry) throw new Error('That saved download is no longer in the Sonic library.');

    let staged = null;
    let fileMissing = false;
    try {
      staged = await stageSavedFileDeletion(entry.filePath);
    } catch (error) {
      if (error.code === 'ENOENT') fileMissing = true;
      else throw error;
    }

    const remaining = current.filter(item => item.id !== id);
    try {
      await writeSavedDownloads(remaining);
    } catch (error) {
      if (staged) await staged.rollback().catch(() => {});
      throw error;
    }

    if (staged) {
      try {
        await staged.commit();
      } catch (error) {
        await writeSavedDownloads(current).catch(() => {});
        await staged.rollback().catch(() => {});
        throw error;
      }
    }

    return { removed: true, fileMissing };
  });

  savedDownloadsWriteQueue = removalOperation.catch(() => {});
  return removalOperation;
}

function assertTrustedRenderer(event) {
  if (!mainWindow || event.sender !== mainWindow.webContents) {
    throw new Error('This desktop action is not available to this window.');
  }
  if (!event.senderFrame || event.senderFrame !== event.sender.mainFrame) {
    throw new Error('Subframes cannot invoke desktop actions.');
  }

  if (!isTrustedAppUrl(event.sender.getURL(), APP_SCHEME, APP_HOST)) {
    throw new Error('The desktop application origin is not trusted.');
  }
}

async function replaceFileSafely(temporaryPath, destinationPath) {
  const backupPath = destinationPath + '.sonic-backup-' + randomUUID();
  let backupCreated = false;
  try {
    try {
      await fs.promises.rename(destinationPath, backupPath);
      backupCreated = true;
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }

    await fs.promises.rename(temporaryPath, destinationPath);
    if (backupCreated) await fs.promises.unlink(backupPath).catch(() => {});
  } catch (error) {
    if (backupCreated && !fs.existsSync(destinationPath)) {
      await fs.promises.rename(backupPath, destinationPath).catch(() => {});
    }
    throw error;
  }
}

async function downloadTicketToFile(url, destinationPath) {
  const temporaryPath = path.join(
    path.dirname(destinationPath),
    '.' + path.basename(destinationPath) + '.' + randomUUID() + '.part'
  );

  try {
    const response = await fetch(url, {
      method: 'GET',
      redirect: 'error',
      headers: { 'X-Sonic-API-Token': API_TOKEN }
    });
    if (!response.ok) {
      const responseText = await response.text().catch(() => '');
      let message = 'The local download could not be retrieved.';
      try {
        const payload = JSON.parse(responseText);
        if (payload && typeof payload.error === 'string') message = payload.error;
      } catch {
        // Keep the safe generic message for non-JSON responses.
      }
      if (response.status === 404) message = 'The download link expired. Start the download again.';
      throw new Error(message);
    }
    if (!response.body) throw new Error('The local download returned an empty response body.');

    await pipeline(
      Readable.fromWeb(response.body),
      fs.createWriteStream(temporaryPath, { flags: 'wx' })
    );
    await replaceFileSafely(temporaryPath, destinationPath);
  } catch (error) {
    await fs.promises.unlink(temporaryPath).catch(() => {});
    throw error;
  }
}

function registerIpcHandlers() {
  ipcMain.handle('sonic:read-clipboard', event => {
    assertTrustedRenderer(event);
    return clipboard.readText();
  });

  ipcMain.handle('sonic:get-api-config', event => {
    assertTrustedRenderer(event);
    return { apiBaseUrl, apiToken: API_TOKEN };
  });

  ipcMain.handle('sonic:download', async (event, request) => {
    assertTrustedRenderer(event);
    const checked = validateNativeDownloadRequest(request, apiBaseUrl);
    const result = await dialog.showSaveDialog(mainWindow, {
      title: 'Save your media',
      buttonLabel: 'Save file',
      defaultPath: path.join(electronApp.getPath('downloads'), checked.filename),
      properties: ['createDirectory', 'showOverwriteConfirmation']
    });
    if (result.canceled || !result.filePath) return { cancelled: true };

    await downloadTicketToFile(checked.url, result.filePath);
    let savedDownload = null;
    let libraryWarning = '';
    try {
      savedDownload = await addSavedDownload(result.filePath);
    } catch (error) {
      console.warn('File saved but local library index could not be updated:', error.code || error.message);
      libraryWarning = 'Your file was saved, but Sonic could not update its local library index.';
    }
    return { cancelled: false, savedDownload, libraryWarning };
  });

  ipcMain.handle('sonic:list-saved-downloads', event => {
    assertTrustedRenderer(event);
    return readSavedDownloads()
      .slice(0, 200)
      .map(publicSavedDownload);
  });

  ipcMain.handle('sonic:show-saved-download', (event, id) => {
    assertTrustedRenderer(event);
    if (typeof id !== 'string') throw new Error('Invalid saved-download ID.');
    const entry = readSavedDownloads().find(item => item.id === id);
    if (!entry) throw new Error('That saved download is not in the Sonic library.');
    if (!fs.existsSync(entry.filePath)) throw new Error('That file is no longer at its saved location.');
    shell.showItemInFolder(entry.filePath);
    return true;
  });

  ipcMain.handle('sonic:delete-saved-download', async (event, id) => {
    assertTrustedRenderer(event);
    if (typeof id !== 'string' || !id.trim()) throw new Error('Invalid saved-download ID.');
    const entry = readSavedDownloads().find(item => item.id === id);
    if (!entry) throw new Error('That saved download is no longer in the Sonic library.');

    const confirmation = await dialog.showMessageBox(mainWindow, {
      type: 'warning',
      title: 'Delete saved file?',
      message: 'Permanently delete "' + entry.filename + '"?',
      detail: entry.filePath,
      buttons: ['Delete file', 'Cancel'],
      defaultId: 1,
      cancelId: 1,
      noLink: true
    });
    if (confirmation.response !== 0) return { cancelled: true };
    return removeSavedDownload(id);
  });

  ipcMain.handle('sonic:notify', (event, payload) => {
    assertTrustedRenderer(event);
    if (!Notification.isSupported()) return false;
    const title = payload && typeof payload.title === 'string'
      ? payload.title.slice(0, 80)
      : 'Sonic Downloader';
    const body = payload && typeof payload.body === 'string'
      ? payload.body.slice(0, 240)
      : '';
    new Notification({ title, body }).show();
    return true;
  });

  ipcMain.handle('sonic:check-runtime', async event => {
    assertTrustedRenderer(event);
    return checkMediaRuntime();
  });
}

function openSafeExternalUrl(value) {
  const safeUrl = validateExternalUrl(value);
  if (safeUrl) void shell.openExternal(safeUrl).catch(() => {});
}

function installApplicationMenu() {
  const template = [
    {
      label: 'Sonic Downloader',
      submenu: [
        { role: 'about' },
        { type: 'separator' },
        { role: 'quit' }
      ]
    },
    {
      label: 'Edit',
      submenu: [{ role: 'undo' }, { role: 'redo' }, { type: 'separator' }, { role: 'cut' }, { role: 'copy' }, { role: 'paste' }, { role: 'selectAll' }]
    },
    {
      label: 'View',
      submenu: [{ role: 'reload' }, { role: 'resetZoom' }, { role: 'zoomIn' }, { role: 'zoomOut' }]
    }
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

async function createMainWindow() {
  mainWindow = new BrowserWindow({
    width: 1240,
    height: 900,
    minWidth: 760,
    minHeight: 640,
    show: false,
    title: 'Sonic Downloader',
    backgroundColor: '#080d19',
    webPreferences: {
      preload: path.join(electronApp.getAppPath(), 'desktop', 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
      webviewTag: false,
      additionalArguments: [
        '--sonic-api-base-url=' + apiBaseUrl,
        '--sonic-runtime-ready=' + String(runtimeStatus.ready),
        '--sonic-runtime-version=' + encodeURIComponent(runtimeStatus.version),
        '--sonic-python-version=' + encodeURIComponent(runtimeStatus.pythonVersion),
        '--sonic-runtime-message=' + encodeURIComponent(runtimeStatus.message),
        '--sonic-youtube-ready=' + String(runtimeStatus.youtubeReady),
        '--sonic-youtube-message=' + encodeURIComponent(runtimeStatus.youtubeMessage)
      ]
    }
  });

  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    openSafeExternalUrl(url);
    return { action: 'deny' };
  });
  mainWindow.webContents.on('will-navigate', (event, navigationUrl) => {
    let parsedUrl = null;
    try { parsedUrl = new URL(navigationUrl); } catch { /* Block malformed navigation. */ }
    const isAppNavigation = parsedUrl &&
      parsedUrl.protocol === APP_SCHEME + ':' &&
      parsedUrl.hostname === APP_HOST &&
      !parsedUrl.username &&
      !parsedUrl.password &&
      !parsedUrl.port;
    if (!isAppNavigation) {
      event.preventDefault();
      openSafeExternalUrl(navigationUrl);
    }
  });

  mainWindow.once('ready-to-show', () => {
    if (mainWindow) mainWindow.show();
  });
  mainWindow.on('closed', () => {
    mainWindow = null;
  });

  await mainWindow.loadURL(APP_ORIGIN + '/index.html');
}

async function startApplication() {
  try {
    registerRendererProtocol();
    await startBackend();
    await checkMediaRuntime();
    registerIpcHandlers();
    installApplicationMenu();
    session.defaultSession.setPermissionRequestHandler((_webContents, _permission, callback) => {
      callback(false);
    });

    await createMainWindow();
  } catch (error) {
    dialog.showErrorBox('Sonic Downloader could not start', error.message || 'An unexpected startup error occurred.');
    electronApp.quit();
  }
}

if (!SINGLE_INSTANCE) {
  electronApp.quit();
} else {
  electronApp.on('second-instance', () => {
    if (!mainWindow) return;
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.focus();
  });

  electronApp.whenReady().then(startApplication);
}

electronApp.on('activate', () => {
  if (SINGLE_INSTANCE && !mainWindow && apiServer) {
    void checkMediaRuntime().then(createMainWindow);
  }
});

electronApp.on('before-quit', () => {
  if (apiServer && apiServer.listening) {
    apiServer.close();
    if (typeof apiServer.closeAllConnections === 'function') {
      apiServer.closeAllConnections();
    }
  }
});

electronApp.on('window-all-closed', () => {
  if (process.platform !== 'darwin') electronApp.quit();
});
