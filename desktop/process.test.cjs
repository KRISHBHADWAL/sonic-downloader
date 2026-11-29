'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { executeFile } = require('./process.cjs');

test('executes a command using an argument array without a shell', async () => {
  const result = await executeFile(process.execPath, ['--version'], {
    timeout: 5000,
    maxBuffer: 1024 * 1024
  });
  assert.match(String(result.stdout).trim(), /^v\d+\.\d+\.\d+/);
});

test('rejects malformed command input before spawning a process', async () => {
  await assert.rejects(executeFile('', []), TypeError);
  await assert.rejects(executeFile(process.execPath, ['ok', 7]), TypeError);
});
