'use strict';

const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '..');
const dist = path.join(root, 'dist');
const indexPath = path.join(dist, 'index.html');
const packageJson = require(path.join(root, 'package.json'));

function fail(message) {
  process.stderr.write('Desktop build check failed: ' + message + '\n');
  process.exitCode = 1;
}

if (!fs.existsSync(indexPath)) {
  fail('dist/index.html is missing. Run npm run build first.');
} else {
  const html = fs.readFileSync(indexPath, 'utf8');
  if (!/src="\.\/assets\/[^"]+\.js"/.test(html)) {
    fail('The built HTML does not reference a relative JavaScript bundle.');
  }
  if (!/href="\.\/assets\/[^"]+\.css"/.test(html)) {
    fail('The built HTML does not reference a relative CSS bundle.');
  }
  for (const match of html.matchAll(/(?:src|href)="\.\/assets\/([^"]+)"/g)) {
    const assetPath = path.join(dist, 'assets', match[1]);
    if (!fs.existsSync(assetPath)) fail('Missing generated asset: ' + match[1]);
  }
}

for (const requiredPath of [
  'desktop/main.cjs',
  'desktop/preload.cjs',
  'desktop/security.cjs',
  'desktop/runtime.cjs',
  'desktop/check-package.cjs',
  'desktop/runtime.test.cjs',
  'desktop/security.test.cjs',
  'desktop/electron-builder.yml',
  'backend/server.js',
  'backend/package-lock.json'
]) {
  if (!fs.existsSync(path.join(root, requiredPath))) fail('Required desktop packaging file is missing: ' + requiredPath);
}

if (packageJson.main !== 'desktop/main.cjs') {
  fail('package.json main must point to desktop/main.cjs.');
}

const desktopPackScript = String(packageJson.scripts && packageJson.scripts['desktop:pack'] || '');
if (!desktopPackScript.includes('--publish never')) {
  fail('desktop:pack must use --publish never so local and CI builds never publish a GitHub release implicitly.');
}

if (process.exitCode) process.exit(1);
process.stdout.write('Desktop packaging inputs are present and the Vite build uses relative assets.\n');
