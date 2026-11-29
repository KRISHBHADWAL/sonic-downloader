const path = require('node:path');

const DOWNLOAD_TICKET_PATH = /^\/download\/[0-9a-f-]{36}$/i;
const APP_ORIGIN = 'sonic://app';

function sanitizeFilename(value) {
  const raw = typeof value === 'string' && value.trim() ? value.trim() : 'sonic-download';
  const leaf = path.basename(raw.replace(/\\/g, '/'));
  const safe = leaf
    .replace(/[\u0000-\u001f<>:"/\\|?*]/g, '_')
    .replace(/^\.+/, '')
    .replace(/[. ]+$/, '')
    .slice(0, 180);
  return safe || 'sonic-download';
}

function isAllowedDownloadUrl(value, apiBaseUrl) {
  try {
    const base = new URL(apiBaseUrl);
    const target = new URL(value);
    return target.origin === base.origin &&
      target.protocol === 'http:' &&
      target.hostname === '127.0.0.1' &&
      DOWNLOAD_TICKET_PATH.test(target.pathname) &&
      !target.search &&
      !target.hash;
  } catch {
    return false;
  }
}

function isTrustedAppUrl(value) {
  try {
    const target = new URL(value);
    return target.protocol === 'sonic:' &&
      target.hostname === 'app' &&
      !target.username &&
      !target.password &&
      !target.port;
  } catch {
    return false;
  }
}

function isPathInside(root, candidate) {
  const resolvedRoot = path.resolve(root);
  const resolvedCandidate = path.resolve(candidate);
  const relative = path.relative(resolvedRoot, resolvedCandidate);
  return relative === '' || (!relative.startsWith('..' + path.sep) && relative !== '..' && !path.isAbsolute(relative));
}

module.exports = {
  APP_ORIGIN,
  DOWNLOAD_TICKET_PATH,
  sanitizeFilename,
  isAllowedDownloadUrl,
  isTrustedAppUrl,
  isPathInside
};
