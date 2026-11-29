'use strict';

const { execFile } = require('node:child_process');
const { promisify } = require('node:util');

const execFileAsync = promisify(execFile);

function executeFile(command, args, options = {}) {
  if (typeof command !== 'string' || !command.trim()) {
    return Promise.reject(new TypeError('A command is required.'));
  }
  if (!Array.isArray(args) || args.some(argument => typeof argument !== 'string')) {
    return Promise.reject(new TypeError('Command arguments must be an array of strings.'));
  }

  return execFileAsync(command, args, {
    ...options,
    shell: false,
    windowsHide: true
  });
}

module.exports = { executeFile };
