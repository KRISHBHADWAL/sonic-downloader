'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const os = require('node:os');
const {
  DOWNLOAD_TICKET_PATH,
  isTrustedAppUrl,
  isAllowedRendererProtocolMethod,
  resolveRendererAssetPath,
  resolveTrustedRendererAssetPath,
  sanitizeDownloadFilename,
  validateNativeDownloadRequest,
  validateExternalUrl
} = require('./security.cjs');

const API_BASE = 'http://127.0.0.1:41234';
const TICKET_URL = API_BASE + '/download/123e4567-e89b-42d3-a456-426614174000';

test('allows only read-only renderer asset requests', () => {
  assert.equal(isAllowedRendererProtocolMethod('GET'), true);
  assert.equal(isAllowedRendererProtocolMethod('HEAD'), false);
  assert.equal(isAllowedRendererProtocolMethod('POST'), false);
  assert.equal(isAllowedRendererProtocolMethod('PUT'), false);
  assert.equal(isAllowedRendererProtocolMethod('DELETE'), false);
});

test('trusts only the local app custom scheme and host', () => {
  assert.equal(isTrustedAppUrl('sonic://app/index.html'), true);
  assert.equal(isTrustedAppUrl('sonic://app/settings'), true);
  assert.equal(isTrustedAppUrl('https://app/index.html'), false);
  assert.equal(isTrustedAppUrl('sonic://app.evil.test/index.html'), false);
  assert.equal(isTrustedAppUrl('sonic://user@app/index.html'), false);
  assert.equal(isTrustedAppUrl('sonic://app:1234/index.html'), false);
  assert.equal(isTrustedAppUrl('not a url'), false);
});

test('resolves renderer assets only within the packaged application directory', () => {
  const root = path.resolve('/Applications/SONIC The Ultimate Manager/resources/app.asar/dist');
  assert.equal(resolveRendererAssetPath(root, '/index.html'), path.join(root, 'index.html'));
  assert.equal(resolveRendererAssetPath(root, '/assets/app.js'), path.join(root, 'assets', 'app.js'));
  assert.equal(resolveRendererAssetPath(root, '/../secret.txt'), null);
  assert.equal(resolveRendererAssetPath(root, '/..'), null);
  assert.equal(resolveRendererAssetPath(root, '/assets/../../secret.txt'), null);
  assert.equal(resolveRendererAssetPath(root, null), null);
});


test('rejects renderer assets whose symlink resolves outside the app directory', async () => {
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), 'sonic-renderer-assets-'));
  const root = path.join(parent, 'dist');
  const outside = path.join(parent, 'outside');
  try {
    fs.mkdirSync(root);
    fs.mkdirSync(outside);
    fs.writeFileSync(path.join(root, 'index.html'), '<html>ok</html>');
    fs.writeFileSync(path.join(outside, 'secret.js'), 'secret');
    fs.symlinkSync(
      path.join(outside, 'secret.js'),
      path.join(root, 'linked.js'),
      'file'
    );

    assert.equal(
      await resolveTrustedRendererAssetPath(root, '/index.html'),
      await fs.promises.realpath(path.join(root, 'index.html'))
    );
    assert.equal(await resolveTrustedRendererAssetPath(root, '/linked.js'), null);
    assert.equal(await resolveTrustedRendererAssetPath(root, '/../outside/secret.js'), null);
    assert.equal(await resolveTrustedRendererAssetPath(root, '/missing.js'), null);
  } finally {
    fs.rmSync(parent, { recursive: true, force: true });
  }
});

test('accepts only one-time download tickets on the embedded loopback API', () => {
  const result = validateNativeDownloadRequest({
    url: TICKET_URL,
    filename: 'clip.mp4'
  }, API_BASE);

  assert.deepEqual(result, { url: TICKET_URL, filename: 'clip.mp4' });
  assert.equal(DOWNLOAD_TICKET_PATH.test('/download/123e4567-e89b-42d3-a456-426614174000'), true);
});

test('rejects remote, malformed, non-ticket, and query-bearing download URLs', () => {
  const invalid = [
    'https://example.com/download/123e4567-e89b-42d3-a456-426614174000',
    'http://127.0.0.1:41235/download/123e4567-e89b-42d3-a456-426614174000',
    API_BASE + '/download/../health',
    API_BASE + '/health',
    TICKET_URL + '?redirect=https://example.com',
    TICKET_URL + '#fragment',
    'file:///etc/passwd'
  ];

  for (const url of invalid) {
    assert.throws(() => validateNativeDownloadRequest({ url, filename: 'clip.mp4' }, API_BASE));
  }
});

test('rejects untrusted API bases, including public hosts and missing ports', () => {
  assert.throws(() => validateNativeDownloadRequest({ url: TICKET_URL }, 'https://127.0.0.1:41234'));
  assert.throws(() => validateNativeDownloadRequest({ url: TICKET_URL }, 'http://localhost:41234'));
  assert.throws(() => validateNativeDownloadRequest({ url: TICKET_URL }, 'http://127.0.0.1'));
});

test('sanitizes filenames before they reach the native save dialog', () => {
  assert.equal(sanitizeDownloadFilename('../../clip.mp4'), 'clip.mp4');
  assert.equal(sanitizeDownloadFilename('..\\..\\movie?.mp4'), 'movie_.mp4');
  assert.equal(sanitizeDownloadFilename('CON.txt'), '_CON.txt');
  assert.equal(sanitizeDownloadFilename(''), 'sonic-download');
  assert.ok(sanitizeDownloadFilename('a'.repeat(250) + '.mp4').length <= 180);
});

test('allows only HTTPS links on known media hosts to open externally', () => {
  assert.equal(validateExternalUrl('https://www.youtube.com/watch?v=abc'), 'https://www.youtube.com/watch?v=abc');
  assert.equal(validateExternalUrl('https://soundcloud.com/artist/track'), 'https://soundcloud.com/artist/track');
  assert.equal(validateExternalUrl('https://github.com/KRISHBHADWAL/sonic-downloader'), 'https://github.com/KRISHBHADWAL/sonic-downloader');
  assert.equal(validateExternalUrl('http://youtube.com/watch?v=abc'), null);
  assert.equal(validateExternalUrl('https://youtube.com.evil.test/'), null);
  assert.equal(validateExternalUrl('https://user:pass@youtube.com/'), null);
  assert.equal(validateExternalUrl('javascript:alert(1)'), null);
});
