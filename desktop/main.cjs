const {
  app,
  BrowserWindow,
  clipboard,
  dialog,
  ipcMain,
  net,
  protocol,
  session,
  shell
} = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const { createWriteStream } = require('node:fs');
const { Readable } = require('node:stream');
const { pipeline } = require('node:stream/promises');
const { pathToFileURL } = require('node:url');
const {
  APP_ORIGIN,
  sanitizeFilename,
  isAllowedDownloadUrl,
  isTrustedAppUrl,
  isPathInside
} = require('./security.cjs');

const APP_URL = APP_ORIGIN + '/';
const APP_SCHEME = 'sonic';
const CONTENT_SECURITY_POLICY = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: https:",
  "font-src 'self' data:",
  "connect-src 'self' http://127.0.0.1:*",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "frame-ancestors 'none'"
].join('; ');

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
let apiBaseUrl = '';
let downloadDirectory = '';
let backendTempDirectory = '';

function assertTrustedSender(event) {
  const senderUrl = event.senderFrame && event.senderFrame.url
    ? event.senderFrame.url
    : event.sender.getURL();
  if (!isTrustedAppUrl(senderUrl)) {
    throw new Error('This desktop action is not available to an untrusted page.');
  }
}

function getUiDirectory() {
  return app.isPackaged
    ? path.join(process.resourcesPath, 'app-ui')
    : path.join(__dirname, '..', 'desktop-dist');
}

function getBackendServerPath() {
  return app.isPackaged
    ? path.join(process.resourcesPath, 'backend', 'server.js')
    : path.join(__dirname, '..', 'backend', 'server.js');
}

async function registerAppProtocol() {
  const uiDirectory = path.resolve(getUiDirectory());
  await protocol.handle(APP_SCHEME, async request => {
    try {
      const requestUrl = new URL(request.url);
      if (requestUrl.hostname !== 'app') return new Response('Not found', { status: 404 });

      const decodedPath = decodeURIComponent(requestUrl.pathname);
      const relativePath = decodedPath.replace(/^\/+/, '');
      let filePath = path.resolve(uiDirectory, relativePath || 'index.html');
      if (!isPathInside(uiDirectory, filePath)) return new Response('Forbidden', { status: 403 });

      let stats;
      try {
        stats = await fs.promises.stat(filePath);
      } catch {
        return new Response('Not found', { status: 404 });
      }
      if (stats.isDirectory()) filePath = path.join(filePath, 'index.html');

      const fileResponse = await net.fetch(pathToFileURL(filePath).toString());
      const headers = new Headers(fileResponse.headers);
      headers.set('Content-Security-Policy', CONTENT_SECURITY_POLICY);
      headers.set('X-Content-Type-Options', 'nosniff');
      return new Response(fileResponse.body, {
        status: fileResponse.status,
        statusText: fileResponse.statusText,
        headers
      });
    } catch {
      return new Response('Unable to load the application.', { status: 500 });
    }
  });
}

function registerIpcHandlers() {
  ipcMain.on('sonic:get-config', event => {
    event.returnValue = { apiBaseUrl };
  });

  ipcMain.handle('sonic:clipboard-read', event => {
    assertTrustedSender(event);
    return clipboard.readText();
  });

  ipcMain.handle('sonic:open-downloads-folder', async event => {
    assertTrustedSender(event);
    await fs.promises.mkdir(downloadDirectory, { recursive: true });
    const error = await shell.openPath(downloadDirectory);
    if (error) throw new Error('Could not open the downloads folder: ' + error);
    return { opened: true };
  });

  ipcMain.handle('sonic:download', async (event, payload) => {
    assertTrustedSender(event);
    if (!payload || typeof payload !== 'object' ||
        typeof payload.url !== 'string' ||
        !isAllowedDownloadUrl(payload.url, apiBaseUrl)) {
      throw new Error('The API returned an invalid download location.');
    }

    const filename = sanitizeFilename(payload.filename);
    const saveDialog = await dialog.showSaveDialog(mainWindow, {
      title: 'Save media',
      buttonLabel: 'Save',
      defaultPath: path.join(downloadDirectory, filename)
    });
    if (saveDialog.canceled || !saveDialog.filePath) return { cancelled: true };

    const targetPath = path.resolve(saveDialog.filePath);
    const temporaryPath = path.join(
      path.dirname(targetPath),
      '.' + path.basename(targetPath) + '.' + require('node:crypto').randomUUID() + '.part'
    );
    let temporaryCreated = false;
    try {
      await fs.promises.mkdir(path.dirname(targetPath), { recursive: true });
      const response = await net.fetch(payload.url);
      if (!response.ok || !response.body) {
        throw new Error('The backend could not deliver the prepared file. Start a new download and try again.');
      }

      temporaryCreated = true;
      await pipeline(
        Readable.fromWeb(response.body),
        createWriteStream(temporaryPath, { flags: 'wx' })
      );

      try {
        await fs.promises.rename(temporaryPath, targetPath);
      } catch (error) {
        if (!['EEXIST', 'EPERM', 'ENOTEMPTY'].includes(error.code)) throw error;
        // The native save dialog has already confirmed overwrite; replace only
        // after the new transfer is complete, preserving the previous file on failure.
        await fs.promises.unlink(targetPath);
        await fs.promises.rename(temporaryPath, targetPath);
      }
      temporaryCreated = false;
      return {
        deliveryMode: 'desktop',
        savedPath: targetPath,
        filename: path.basename(targetPath)
      };
    } catch (error) {
      if (temporaryCreated) await fs.promises.unlink(temporaryPath).catch(() => {});
      throw new Error(error && error.message
        ? error.message
        : 'The file could not be saved to the selected location.');
    }
  });
}

async function startBackend() {
  const userData = app.getPath('userData');
  downloadDirectory = path.join(app.getPath('downloads'), 'Sonic Downloader');
  backendTempDirectory = path.join(userData, 'media-cache');

  await fs.promises.mkdir(downloadDirectory, { recursive: true });
  await fs.promises.mkdir(backendTempDirectory, { recursive: true });

  process.env.HOST = '127.0.0.1';
  process.env.CORS_ORIGIN = APP_ORIGIN;
  process.env.DOWNLOAD_DIR = backendTempDirectory;
  process.env.DOWNLOAD_RETENTION_HOURS = process.env.DOWNLOAD_RETENTION_HOURS || '168';

  const backend = require(getBackendServerPath());
  if (!backend.app || typeof backend.startDownloadCleanup !== 'function') {
    throw new Error('The local media service is missing required startup exports.');
  }

  apiServer = backend.app.listen(0, '127.0.0.1');
  await new Promise((resolve, reject) => {
    apiServer.once('listening', resolve);
    apiServer.once('error', reject);
  });

  const address = apiServer.address();
  apiBaseUrl = 'http://127.0.0.1:' + address.port;
  backend.startDownloadCleanup();
}

function createMainWindow() {
  mainWindow = new BrowserWindow({
    width: 1440,
    height: 980,
    minWidth: 860,
    minHeight: 640,
    show: false,
    autoHideMenuBar: true,
    backgroundColor: '#070b16',
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true
    }
  });

  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    try {
      const target = new URL(url);
      if (target.protocol === 'https:') shell.openExternal(target.toString());
    } catch {
      // Ignore malformed and unsupported external targets.
    }
    return { action: 'deny' };
  });

  mainWindow.webContents.on('will-navigate', (event, navigationUrl) => {
    if (!isTrustedAppUrl(navigationUrl)) event.preventDefault();
  });

  mainWindow.once('ready-to-show', () => mainWindow.show());
  mainWindow.on('closed', () => { mainWindow = null; });
  mainWindow.loadURL(APP_URL);
}

app.whenReady().then(async () => {
  try {
    await registerAppProtocol();
    await startBackend();
    registerIpcHandlers();

    session.defaultSession.setPermissionRequestHandler((_webContents, permission, callback) => {
      callback(permission === 'notifications');
    });

    createMainWindow();
    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) createMainWindow();
    });
  } catch (error) {
    dialog.showErrorBox('Sonic Downloader could not start', error.message || 'An unexpected startup error occurred.');
    app.quit();
  }
});

app.on('before-quit', () => {
  if (apiServer && apiServer.listening) {
    apiServer.close();
    if (typeof apiServer.closeAllConnections === 'function') apiServer.closeAllConnections();
  }
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});
