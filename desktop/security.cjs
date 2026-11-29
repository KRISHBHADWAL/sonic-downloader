'use strict';

const path = require('node:path');
const fs = require('node:fs/promises');

const DOWNLOAD_TICKET_PATH = /^\/download\/[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const ALLOWED_EXTERNAL_HOSTS = new Set([
  'youtube.com', 'www.youtube.com', 'm.youtube.com', 'music.youtube.com', 'youtu.be',
  'instagram.com', 'www.instagram.com', 'm.instagram.com',
  'snapchat.com', 'www.snapchat.com', 'story.snapchat.com',
  'soundcloud.com', 'www.soundcloud.com', 'm.soundcloud.com',
  'github.com', 'www.github.com'
]);

function sanitizeDownloadFilename(value) {
  const raw = typeof value === 'string' ? value : '';
  const leaf = raw.replace(/\\/g, '/').split('/').pop() || '';
  let filename = leaf
    .replace(/[<>:"/\\|?*\u0000-\u001f\u007f]/g, '_')
    .replace(/[. ]+$/g, '')
    .trim()
    .slice(0, 180);

  if (!filename || filename === '.' || filename === '..') filename = 'sonic-download';
  if (/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\..*)?$/i.test(filename)) filename = '_' + filename;
  return filename;
}

function isAllowedRendererProtocolMethod(method) {
  return method === 'GET';
}

function isTrustedAppUrl(value, scheme = 'sonic', host = 'app') {
  let parsed;
  try {
    parsed = new URL(value);
  } catch {
    return false;
  }
  return parsed.protocol === scheme + ':' &&
    parsed.hostname === host &&
    !parsed.username &&
    !parsed.password &&
    !parsed.port;
}

function resolveRendererAssetPath(rootDirectory, pathname) {
  if (typeof rootDirectory !== 'string' || typeof pathname !== 'string') return null;
  const root = path.resolve(rootDirectory);
  const relativePath = pathname.replace(/^\/+/, '') || 'index.html';
  const filePath = path.resolve(root, relativePath);
  const relative = path.relative(root, filePath);

  if (!relative ||
      relative === '.' ||
      relative === '..' ||
      relative.startsWith('..' + path.sep) ||
      path.isAbsolute(relative)) {
    return null;
  }
  return filePath;
}


async function resolveTrustedRendererAssetPath(rootDirectory, pathname) {
  const candidate = resolveRendererAssetPath(rootDirectory, pathname);
  if (!candidate) return null;

  try {
    const [realRoot, realCandidate] = await Promise.all([
      fs.realpath(rootDirectory),
      fs.realpath(candidate)
    ]);
    const relative = path.relative(realRoot, realCandidate);
    if (!relative ||
        relative === '.' ||
        relative === '..' ||
        relative.startsWith('..' + path.sep) ||
        path.isAbsolute(relative)) {
      return null;
    }

    const stats = await fs.stat(realCandidate);
    return stats.isFile() ? realCandidate : null;
  } catch {
    return null;
  }
}

function validateNativeDownloadRequest(request, apiBaseUrl) {
  if (!request || typeof request !== 'object' || Array.isArray(request)) {
    throw new Error('Invalid desktop download request.');
  }

  let base;
  let target;
  try {
    base = new URL(apiBaseUrl);
    target = new URL(request.url);
  } catch {
    throw new Error('Invalid local download address.');
  }

  if (base.protocol !== 'http:' ||
      base.hostname !== '127.0.0.1' ||
      !base.port ||
      base.username ||
      base.password ||
      base.pathname !== '/' ||
      base.search ||
      base.hash) {
    throw new Error('The desktop API address is not trusted.');
  }

  if (target.origin !== base.origin ||
      target.protocol !== 'http:' ||
      target.hostname !== '127.0.0.1' ||
      target.username ||
      target.password ||
      target.search ||
      target.hash ||
      !DOWNLOAD_TICKET_PATH.test(target.pathname)) {
    throw new Error('The desktop download link is not a valid local one-time ticket.');
  }

  return {
    url: target.toString(),
    filename: sanitizeDownloadFilename(request.filename)
  };
}

function validateExternalUrl(value) {
  let url;
  try {
    url = new URL(value);
  } catch {
    return null;
  }

  const hostname = url.hostname.toLowerCase().replace(/\.$/, '');
  if (url.protocol !== 'https:' ||
      !ALLOWED_EXTERNAL_HOSTS.has(hostname) ||
      url.username ||
      url.password ||
      url.port) {
    return null;
  }
  return url.toString();
}

module.exports = {
  DOWNLOAD_TICKET_PATH,
  isTrustedAppUrl,
  isAllowedRendererProtocolMethod,
  resolveRendererAssetPath,
  resolveTrustedRendererAssetPath,
  sanitizeDownloadFilename,
  validateNativeDownloadRequest,
  validateExternalUrl
};
