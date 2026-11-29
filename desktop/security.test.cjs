const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const {
  APP_ORIGIN,
  sanitizeFilename,
  isAllowedDownloadUrl,
  isTrustedAppUrl,
  isPathInside
} = require('./security.cjs');

test('sanitizes filenames and removes path components/control characters', () => {
  assert.equal(sanitizeFilename('../../My:video?.mp4'), 'My_video_.mp4');
  assert.equal(sanitizeFilename('\\\\server\\share\\clip.mp4'), 'clip.mp4');
  assert.equal(sanitizeFilename(''), 'sonic-download');
});

test('only accepts same-origin localhost single-use download ticket paths', () => {
  const api = 'http://127.0.0.1:43123';
  assert.equal(isAllowedDownloadUrl(api + '/download/123e4567-e89b-12d3-a456-426614174000', api), true);
  assert.equal(isAllowedDownloadUrl('http://localhost:43123/download/123e4567-e89b-12d3-a456-426614174000', api), false);
  assert.equal(isAllowedDownloadUrl('https://127.0.0.1:43123/download/123e4567-e89b-12d3-a456-426614174000', api), false);
  assert.equal(isAllowedDownloadUrl(api + '/admin', api), false);
  assert.equal(isAllowedDownloadUrl(api + '/download/123e4567-e89b-12d3-a456-426614174000?redirect=https://example.com', api), false);
  assert.equal(isAllowedDownloadUrl('https://example.com/download/123e4567-e89b-12d3-a456-426614174000', api), false);
});

test('recognises only the trusted custom application origin', () => {
  assert.equal(isTrustedAppUrl(APP_ORIGIN + '/'), true);
  assert.equal(isTrustedAppUrl('sonic://app.evil/'), false);
  assert.equal(isTrustedAppUrl('https://example.com'), false);
  assert.equal(isTrustedAppUrl('sonic://evil/'), false);
});

test('checks resolved file paths stay inside their allowed root', () => {
  const root = path.resolve('/tmp/sonic-downloads');
  assert.equal(isPathInside(root, path.join(root, 'clip.mp4')), true);
  assert.equal(isPathInside(root, path.join(root, '..', 'private.txt')), false);
});
