'use strict';

const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '..');
const platformDirectory = process.platform === 'darwin'
  ? 'mac'
  : process.platform === 'win32'
    ? 'win-unpacked'
    : process.platform + '-unpacked';
const appDirectory = path.join(root, 'release', platformDirectory);
const resourcesDirectory = process.platform === 'darwin'
  ? path.join(appDirectory, 'SONIC The Ultimate Manager.app', 'Contents', 'Resources')
  : path.join(appDirectory, 'resources');

const requiredFiles = [
  'app.asar',
  'backend/server.js',
  'backend/node_modules/express/package.json',
  'backend/node_modules/cors/package.json'
];

function fail(message) {
  process.stderr.write('Packaged desktop check failed: ' + message + '\n');
  process.exitCode = 1;
}

for (const relative of requiredFiles) {
  const resolved = path.join(resourcesDirectory, relative);
  if (!fs.existsSync(resolved)) fail('Missing packaged runtime file: ' + relative);
}

const executablePath = process.platform === 'linux'
  ? path.join(appDirectory, 'sonic-downloader')
  : process.platform === 'win32'
    ? path.join(appDirectory, 'SONIC The Ultimate Manager.exe')
    : path.join(appDirectory, 'SONIC The Ultimate Manager.app', 'Contents', 'MacOS', 'SONIC The Ultimate Manager');

if (!fs.existsSync(executablePath)) {
  fail('Packaged desktop executable is missing: ' + path.relative(root, executablePath));
}

if (!process.exitCode) {
  process.stdout.write('Unpacked desktop app contains the Electron executable, ASAR frontend, backend entrypoint, Express and CORS runtime dependencies.\n');
}
