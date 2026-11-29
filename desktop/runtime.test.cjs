'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { detectMediaRuntime, isAtLeast, parseVersion } = require('./runtime.cjs');

function createExecutor(responses) {
  const calls = [];
  const execute = async (command, args) => {
    calls.push({ command, args });
    const key = command + ' ' + args.join(' ');
    const value = responses[key];
    if (value instanceof Error) throw value;
    if (value === undefined) throw new Error('Command not configured: ' + key);
    return { stdout: value };
  };
  execute.calls = calls;
  return execute;
}

test('parses Deno, Node, and Python version formats', () => {
  assert.deepEqual(parseVersion('deno 2.5.6 (stable, release, x86_64)'), {
    major: 2, minor: 5, patch: 6
  });
  assert.deepEqual(parseVersion('v24.22.3'), {
    major: 24, minor: 22, patch: 3
  });
  assert.deepEqual(parseVersion('3.11.9'), {
    major: 3, minor: 11, patch: 9
  });
  assert.equal(parseVersion('not a version'), null);
});

test('compares versions without confusing minor and patch numbers', () => {
  assert.equal(isAtLeast(parseVersion('2.3.0'), { major: 2, minor: 3, patch: 0 }), true);
  assert.equal(isAtLeast(parseVersion('2.2.99'), { major: 2, minor: 3, patch: 0 }), false);
  assert.equal(isAtLeast(parseVersion('3.11.0'), { major: 3, minor: 11, patch: 0 }), true);
  assert.equal(isAtLeast(parseVersion('3.10.12'), { major: 3, minor: 11, patch: 0 }), false);
  assert.equal(isAtLeast(null, { major: 1, minor: 0, patch: 0 }), false);
});

test('rejects Python versions older than the current yt-dlp minimum', async () => {
  const execute = createExecutor({
    'python3 -c import sys; print(".".join(str(value) for value in sys.version_info[:3]))': '3.10.14'
  });
  const result = await detectMediaRuntime({ pythonCommand: 'python3', execute });
  assert.equal(result.ready, false);
  assert.equal(result.pythonVersion, '3.10.14');
  assert.match(result.message, /Python 3\.11 or newer/);
  assert.equal(execute.calls.length, 1);
});

test('reports missing Python or yt-dlp with an actionable install command', async () => {
  const missingPython = createExecutor({});
  const missingPythonResult = await detectMediaRuntime({ pythonCommand: 'python3', execute: missingPython });
  assert.equal(missingPythonResult.ready, false);
  assert.match(missingPythonResult.message, /yt-dlp\[default\]/);

  const missingYtDlp = createExecutor({
    'python3 -c import sys; print(".".join(str(value) for value in sys.version_info[:3]))': '3.12.1',
    'python3 -m yt_dlp --version': new Error('Module not found')
  });
  const missingYtDlpResult = await detectMediaRuntime({ pythonCommand: 'python3', execute: missingYtDlp });
  assert.equal(missingYtDlpResult.ready, false);
  assert.match(missingYtDlpResult.message, /yt-dlp is not installed/);
});

test('marks YouTube ready with the default EJS scripts and supported Deno runtime', async () => {
  const execute = createExecutor({
    'python3 -c import sys; print(".".join(str(value) for value in sys.version_info[:3]))': '3.12.2',
    'python3 -m yt_dlp --version': '2026.10.26',
    'python3 -m pip show yt-dlp-ejs': 'Name: yt-dlp-ejs\nVersion: 0.4.0',
    'deno --version': 'deno 2.5.6 (stable, release, x86_64)'
  });
  const result = await detectMediaRuntime({ pythonCommand: 'python3', execute });
  assert.deepEqual(result, {
    ready: true,
    version: '2026.10.26',
    pythonVersion: '3.12.2',
    message: '',
    youtubeReady: true,
    youtubeMessage: 'YouTube JavaScript challenge support is configured.',
    jsRuntime: 'deno'
  });
});

test('selects Node.js with an explicit runtime flag when suitable Deno is unavailable', async () => {
  const execute = createExecutor({
    'python3 -c import sys; print(".".join(str(value) for value in sys.version_info[:3]))': '3.11.9',
    'python3 -m yt_dlp --version': '2026.10.26',
    'python3 -m pip show yt-dlp-ejs': 'Name: yt-dlp-ejs\nVersion: 0.4.0',
    'deno --version': new Error('Deno not found'),
    'node --version': 'v24.22.3'
  });
  const result = await detectMediaRuntime({ pythonCommand: 'python3', execute });
  assert.equal(result.ready, true);
  assert.equal(result.youtubeReady, true);
  assert.equal(result.jsRuntime, 'node');
});

test('keeps non-YouTube extractors available but warns when EJS or JS runtime is missing', async () => {
  const noEjs = createExecutor({
    'python3 -c import sys; print(".".join(str(value) for value in sys.version_info[:3]))': '3.12.1',
    'python3 -m yt_dlp --version': '2026.10.26',
    'python3 -m pip show yt-dlp-ejs': new Error('Not installed'),
    'deno --version': new Error('Not installed'),
    'node --version': 'v20.18.0'
  });
  const result = await detectMediaRuntime({ pythonCommand: 'python3', execute: noEjs });
  assert.equal(result.ready, true);
  assert.equal(result.youtubeReady, false);
  assert.match(result.youtubeMessage, /yt-dlp-ejs/);
  assert.match(result.youtubeMessage, /Deno 2.3/);
});
