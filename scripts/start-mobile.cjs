'use strict';

const { spawn } = require('node:child_process');
const { randomBytes } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '..');
const tlsDirectory = path.join(root, '.local-tls');
const lanIpFile = path.join(tlsDirectory, 'sonic-mobile-ip.txt');
const keyFile = path.join(tlsDirectory, 'sonic-mobile-server.key.pem');
const certificateFile = path.join(tlsDirectory, 'sonic-mobile-server.crt');
const caFile = path.join(tlsDirectory, 'sonic-mobile-ca.cer');

for (const file of [lanIpFile, keyFile, certificateFile, caFile]) {
  if (!fs.existsSync(file)) {
    console.error('Mobile HTTPS files are missing. Run `npm run mobile:setup` first.');
    process.exit(1);
  }
}

const lanIp = fs.readFileSync(lanIpFile, 'utf8').trim();
if (!/^\d{1,3}(?:\.\d{1,3}){3}$/.test(lanIp)) {
  console.error('The saved Wi-Fi address is invalid. Run `npm run mobile:setup` again.');
  process.exit(1);
}

const pairingCode = randomBytes(24).toString('base64url');
const commonEnv = {
  ...process.env,
  HOST: '0.0.0.0',
  PORT: '4000',
  CORS_ORIGIN: 'https://' + lanIp + ':5173',
  SONIC_API_TOKEN: pairingCode,
  SONIC_TLS_KEY_FILE: keyFile,
  SONIC_TLS_CERT_FILE: certificateFile
};
const children = [];
let stopping = false;

function stop(code = 0) {
  if (stopping) return;
  stopping = true;
  for (const child of children) {
    if (child.exitCode === null && !child.killed) child.kill('SIGTERM');
  }
  setTimeout(() => process.exit(code), 300).unref();
}

function start(label, args, env = commonEnv) {
  const child = spawn(process.execPath, args, {
    cwd: root,
    env,
    stdio: 'inherit',
    windowsHide: true
  });
  children.push(child);
  child.on('error', error => {
    console.error(`[${label}] Could not start: ${error.message}`);
    stop(1);
  });
  child.on('exit', (code, signal) => {
    if (!stopping) {
      console.error(`[${label}] stopped${signal ? ` (${signal})` : ` with exit code ${code}`}.`);
      stop(code || 1);
    }
  });
}

process.on('SIGINT', () => stop(0));
process.on('SIGTERM', () => stop(0));

start('frontend', [
  path.join(root, 'node_modules', 'vite', 'bin', 'vite.js'),
  'preview', '--host', '0.0.0.0', '--port', '5173', '--strictPort'
]);
start('backend', [
  '--env-file=backend/.env',
  'backend/server.js'
]);

console.log('\nSONIC mobile mode is starting.');
console.log('On your phone, open https://' + lanIp + ':5173');
console.log('Phone API pairing code: ' + pairingCode);
console.log('Enter the code in SETTINGS & DESKTOP OPTIONS on the phone.');
console.log('Install and trust the CA certificate on the phone before opening the HTTPS address:');
console.log(caFile);
console.log('Stop both services with Ctrl+C.\n');
