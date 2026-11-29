'use strict';

const INSTALL_COMMAND = '"yt-dlp[default]"';

function parseVersion(value) {
  const match = String(value || '').match(/(?:v|deno\s+)?(\d+)\.(\d+)(?:\.(\d+))?/i);
  if (!match) return null;
  return {
    major: Number(match[1]),
    minor: Number(match[2]),
    patch: Number(match[3] || 0)
  };
}

function isAtLeast(version, minimum) {
  if (!version) return false;
  if (version.major !== minimum.major) return version.major > minimum.major;
  if (version.minor !== minimum.minor) return version.minor > minimum.minor;
  return version.patch >= minimum.patch;
}

function failureStatus(python, pythonVersion, message) {
  return {
    ready: false,
    version: '',
    pythonVersion: pythonVersion || '',
    message,
    youtubeReady: false,
    youtubeMessage: '',
    jsRuntime: ''
  };
}

async function detectMediaRuntime(options = {}) {
  const python = options.pythonCommand || (process.platform === 'win32' ? 'py' : 'python3');
  const execute = options.execute;
  if (typeof execute !== 'function') {
    throw new TypeError('detectMediaRuntime requires an execute(command, args) function.');
  }

  const installCommand = python + ' -m pip install --upgrade ' + INSTALL_COMMAND;
  let pythonVersion = '';

  try {
    const result = await execute(python, [
      '-c',
      'import sys; print(".".join(str(value) for value in sys.version_info[:3]))'
    ]);
    pythonVersion = String(result.stdout || '').trim();
  } catch {
    return failureStatus(
      python,
      '',
      'Install Python 3.11 or newer, then run "' + installCommand + '".'
    );
  }

  if (!isAtLeast(parseVersion(pythonVersion), { major: 3, minor: 11, patch: 0 })) {
    return failureStatus(
      python,
      pythonVersion,
      'Current yt-dlp requires Python 3.11 or newer. Install Python 3.11+ and then run "' + installCommand + '".'
    );
  }

  let ytdlpVersion = '';
  try {
    const result = await execute(python, ['-m', 'yt_dlp', '--version']);
    ytdlpVersion = String(result.stdout || '').trim().split(/\r?\n/)[0] || 'available';
  } catch {
    return failureStatus(
      python,
      pythonVersion,
      'yt-dlp is not installed in the selected Python environment. Run "' + installCommand + '".'
    );
  }

  let ejsInstalled = true;
  try {
    await execute(python, ['-m', 'pip', 'show', 'yt-dlp-ejs']);
  } catch {
    ejsInstalled = false;
  }

  let jsRuntime = '';
  try {
    const denoResult = await execute('deno', ['--version']);
    const denoVersion = parseVersion(denoResult.stdout);
    if (isAtLeast(denoVersion, { major: 2, minor: 3, patch: 0 })) jsRuntime = 'deno';
  } catch {
    // Fall back to Node.js when Deno is not installed or is too old.
  }

  if (!jsRuntime) {
    try {
      const nodeResult = await execute('node', ['--version']);
      const nodeVersion = parseVersion(nodeResult.stdout);
      if (isAtLeast(nodeVersion, { major: 22, minor: 0, patch: 0 })) jsRuntime = 'node';
    } catch {
      // A missing JS runtime limits YouTube challenge support but does not block other extractors.
    }
  }

  const youtubeReady = ejsInstalled && Boolean(jsRuntime);
  const missing = [];
  if (!ejsInstalled) {
    missing.push('Install the matching YouTube challenge scripts with "' + installCommand + '".');
  }
  if (!jsRuntime) {
    missing.push('Install Deno 2.3 or newer (recommended), or Node.js 22 or newer, and make sure it is on PATH.');
  }

  return {
    ready: true,
    version: ytdlpVersion,
    pythonVersion,
    message: '',
    youtubeReady,
    youtubeMessage: youtubeReady
      ? 'YouTube JavaScript challenge support is configured.'
      : 'YouTube full support may be limited. ' + missing.join(' '),
    jsRuntime
  };
}

module.exports = { parseVersion, isAtLeast, detectMediaRuntime };
