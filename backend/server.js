const express = require('express');
const { spawn, spawnSync } = require('child_process');
const https = require('https');
const { randomUUID, timingSafeEqual } = require('crypto');
const cors = require('cors');
const fs = require('fs');
const path = require('path');

const app = express();
function getConfiguredPort(value) {
  if (value === undefined || value === null || String(value).trim() === '') return 4000;
  const parsed = Number(value);
  return Number.isInteger(parsed) && parsed >= 0 && parsed <= 65535 ? parsed : 4000;
}

const PORT = getConfiguredPort(process.env.PORT);
const HOST = process.env.HOST || '127.0.0.1';
const PYTHON = process.env.PYTHON_COMMAND || (process.platform === 'win32' ? 'py' : 'python3');
const DOWNLOAD_DIR = path.resolve(process.env.DOWNLOAD_DIR || path.join(__dirname, 'downloads'));
const MAX_URL_LENGTH = 2048;
const MAX_OUTPUT = 2 * 1024 * 1024;
const MAX_PLAYLIST_OUTPUT = 16 * 1024 * 1024;
const MAX_PROGRESS_LINE_LENGTH = 64 * 1024;
const YTDLP_OUTPUT_PATH_MARKER = 'SONIC_OUTPUT:';
function getConfiguredTimeout(value) {
  if (value === undefined || value === null || String(value).trim() === '') return 600000;
  const parsed = Number(value);
  return Number.isInteger(parsed) && parsed >= 10000 && parsed <= 3600000 ? parsed : 600000;
}
const TIMEOUT_MS = getConfiguredTimeout(process.env.YTDLP_TIMEOUT_MS);
const DOWNLOAD_TICKET_TTL_MS = 10 * 60 * 1000;
const downloadTickets = new Map();
const activeDownloadFiles = new Map();
let ffmpegAvailable;
const DEFAULT_DOWNLOAD_RETENTION_HOURS = 168;
const configuredRetentionHours = process.env.DOWNLOAD_RETENTION_HOURS === undefined
  ? DEFAULT_DOWNLOAD_RETENTION_HOURS
  : Number(process.env.DOWNLOAD_RETENTION_HOURS);
const DOWNLOAD_RETENTION_MS = configuredRetentionHours === 0
  ? 0
  : Number.isFinite(configuredRetentionHours) && configuredRetentionHours > 0
    ? Math.max(1, configuredRetentionHours) * 60 * 60 * 1000
    : DEFAULT_DOWNLOAD_RETENTION_HOURS * 60 * 60 * 1000;
const DOWNLOAD_CLEANUP_INTERVAL_MS = 60 * 60 * 1000;
const ALLOWED_HOSTS = (process.env.ALLOWED_VIDEO_HOSTS ||
  'youtube.com,www.youtube.com,youtu.be,m.youtube.com,music.youtube.com,instagram.com,www.instagram.com,m.instagram.com,snapchat.com,www.snapchat.com,story.snapchat.com,tiktok.com,www.tiktok.com,m.tiktok.com,vm.tiktok.com,vt.tiktok.com,x.com,www.x.com,mobile.x.com,twitter.com,www.twitter.com,mobile.twitter.com,t.co,pinterest.com,www.pinterest.com,m.pinterest.com,pin.it')
  .split(',').map(host => host.trim().toLowerCase()).filter(Boolean);
const SOUNDCLOUD_HOSTS = new Set(['soundcloud.com', 'www.soundcloud.com', 'm.soundcloud.com']);
const SOUNDCLOUD_SHORT_HOST = 'on.soundcloud.com';
const YOUTUBE_HOSTS = new Set(['youtube.com', 'www.youtube.com', 'm.youtube.com', 'music.youtube.com', 'youtu.be']);
const API_TOKEN = process.env.SONIC_API_TOKEN || '';

function detectYtDlpJsRuntime() {
  for (const [command, minimum, name] of [
    ['deno', [2, 3], 'deno'],
    ['node', [22, 0], 'node']
  ]) {
    const result = spawnSync(command, ['--version'], { encoding: 'utf8', windowsHide: true });
    if (result.error || result.status !== 0) continue;
    const match = String(result.stdout || '').match(/(\d+)\.(\d+)(?:\.(\d+))?/);
    if (!match) continue;
    const version = [Number(match[1]), Number(match[2])];
    if (version[0] > minimum[0] || (version[0] === minimum[0] && version[1] >= minimum[1])) return name;
  }
  return '';
}

let detectedYtDlpJsRuntime;
function getYtDlpJsRuntimeArgs(runtime = process.env.SONIC_YTDLP_JS_RUNTIME) {
  if (runtime === 'deno' || runtime === 'node') return ['--js-runtimes', runtime];
  if (runtime) return [];
  if (detectedYtDlpJsRuntime === undefined) detectedYtDlpJsRuntime = detectYtDlpJsRuntime();
  return detectedYtDlpJsRuntime ? ['--js-runtimes', detectedYtDlpJsRuntime] : [];
}

function createApiTokenMiddleware(token) {
  const expected = Buffer.from(typeof token === 'string' ? token : '');
  if (!expected.length) return (_req, _res, next) => next();

  return (req, res, next) => {
    const suppliedValue = req.get('x-sonic-api-token');
    const supplied = Buffer.from(typeof suppliedValue === 'string' ? suppliedValue : '');
    if (supplied.length !== expected.length || !timingSafeEqual(supplied, expected)) {
      return res.status(401).json({ error: 'This local API request is not authorised.' });
    }
    return next();
  };
}

app.disable('x-powered-by');
app.use(cors({ origin: process.env.CORS_ORIGIN || 'http://127.0.0.1:5173' }));
const requireApiToken = createApiTokenMiddleware(API_TOKEN);
app.use((req, res, next) => {
  // The download ticket is a random, single-use capability so native browser
  // attachment downloads do not need a custom header.
  if (req.method === 'GET' && /^\/download\/[0-9a-f-]+$/i.test(req.path)) return next();
  return requireApiToken(req, res, next);
});
app.use(express.json({ limit: '16kb' }));
app.use(express.urlencoded({ extended: false, limit: '16kb' }));

function validateVideoUrl(value) {
  if (typeof value !== 'string' || value.length > MAX_URL_LENGTH) return { error: 'Enter a valid video URL.' };
  let parsed;
  try { parsed = new URL(value); } catch { return { error: 'Enter a valid video URL.' }; }
  if (!['http:', 'https:'].includes(parsed.protocol)) return { error: 'Only HTTP and HTTPS URLs are supported.' };
  if (parsed.username || parsed.password || parsed.port) return { error: 'URL credentials and custom ports are not allowed.' };

  const hostname = parsed.hostname.toLowerCase().replace(/\.$/, '');
  if (!ALLOWED_HOSTS.includes(hostname)) {
    return { error: 'Unsupported platform URL. Use YouTube, Instagram, Snapchat, TikTok, X/Twitter, or Pinterest.' };
  }
  return { url: parsed.toString() };
}

function validateSoundCloudUrl(value) {
  if (typeof value !== 'string' || value.length > MAX_URL_LENGTH) return { error: 'Enter a valid SoundCloud track URL.' };
  let parsed;
  try { parsed = new URL(value); } catch { return { error: 'Enter a valid SoundCloud track URL.' }; }
  if (!['http:', 'https:'].includes(parsed.protocol)) return { error: 'Only HTTP and HTTPS URLs are supported.' };
  if (parsed.username || parsed.password || parsed.port) return { error: 'URL credentials and custom ports are not allowed.' };

  const hostname = parsed.hostname.toLowerCase().replace(/\.$/, '');
  const segments = parsed.pathname.split('/').filter(Boolean);
  const reservedRootPaths = new Set(['sets', 'albums', 'likes', 'reposts', 'tracks', 'stations', 'search', 'discover']);
  const reservedUserPaths = new Set(['sets', 'albums', 'likes', 'reposts', 'tracks', 'stations', 'followers', 'following']);
  const firstSegment = (segments[0] || '').toLowerCase();
  const secondSegment = (segments[1] || '').toLowerCase();

  if (!SOUNDCLOUD_HOSTS.has(hostname) ||
      segments.length < 2 ||
      segments.length > 3 ||
      reservedRootPaths.has(firstSegment) ||
      reservedUserPaths.has(secondSegment)) {
    return { error: 'Use an individual SoundCloud track URL. Playlists and profile pages are not supported.' };
  }
  return { url: parsed.toString() };
}

function validateSoundCloudShortLink(value) {
  if (typeof value !== 'string' || value.length > MAX_URL_LENGTH) return { error: 'Enter a valid SoundCloud share link.' };
  let parsed;
  try { parsed = new URL(value); } catch { return { error: 'Enter a valid SoundCloud share link.' }; }
  if (parsed.protocol !== 'https:' || parsed.hostname.toLowerCase() !== SOUNDCLOUD_SHORT_HOST ||
      parsed.username || parsed.password || parsed.port ||
      !/^\/[A-Za-z0-9_-]{6,128}\/?$/.test(parsed.pathname)) {
    return { error: 'Enter a valid SoundCloud share link.' };
  }
  return { url: parsed.toString() };
}

async function resolveSoundCloudShortLink(value) {
  let parsed;
  try { parsed = new URL(value); } catch { return { url: value }; }
  if (parsed.hostname.toLowerCase() !== SOUNDCLOUD_SHORT_HOST) return { url: value };

  const shortLink = validateSoundCloudShortLink(value);
  if (shortLink.error) return shortLink;
  try {
    const redirect = await new Promise((resolve, reject) => {
      const request = https.request(shortLink.url, {
        method: 'HEAD',
        headers: { 'User-Agent': 'Mozilla/5.0 SONIC Downloader' },
        timeout: 10000
      }, response => {
        response.resume();
        resolve({ status: response.statusCode || 0, location: response.headers.location });
      });
      request.once('timeout', () => request.destroy(new Error('SoundCloud share link timed out.')));
      request.once('error', reject);
      request.end();
    });
    if (![301, 302, 303, 307, 308].includes(redirect.status) || typeof redirect.location !== 'string') {
      return { error: 'SoundCloud did not return a track link for this share URL.' };
    }
    const destination = new URL(redirect.location, shortLink.url);
    if (destination.protocol !== 'https:' || !SOUNDCLOUD_HOSTS.has(destination.hostname.toLowerCase()) ||
        destination.username || destination.password || destination.port) {
      return { error: 'This SoundCloud share link did not redirect to a supported SoundCloud page.' };
    }
    return { url: destination.toString() };
  } catch {
    return { error: 'Could not open this SoundCloud share link. Check your connection or paste the full track URL.' };
  }
}


function validateSoundCloudPlaylistUrl(value) {
  if (typeof value !== 'string' || value.length > MAX_URL_LENGTH) return { error: 'Enter a valid SoundCloud set URL.' };
  let parsed;
  try { parsed = new URL(value); } catch { return { error: 'Enter a valid SoundCloud set URL.' }; }
  if (!['http:', 'https:'].includes(parsed.protocol)) return { error: 'Only HTTP and HTTPS URLs are supported.' };
  if (parsed.username || parsed.password || parsed.port) return { error: 'URL credentials and custom ports are not allowed.' };

  const hostname = parsed.hostname.toLowerCase().replace(/\.$/, '');
  const segments = parsed.pathname.split('/').filter(Boolean);
  if (!SOUNDCLOUD_HOSTS.has(hostname) ||
      segments.length !== 3 ||
      !segments[0] ||
      segments[1].toLowerCase() !== 'sets' ||
      !segments[2]) {
    return { error: 'Use a SoundCloud set URL in the form soundcloud.com/artist/sets/name.' };
  }
  return { url: parsed.toString() };
}

function validatePlaylistUrl(mode, value) {
  if (mode === 'music') return validateSoundCloudPlaylistUrl(value);
  if (mode !== 'video') return { error: 'Choose either video or music playlist mode.' };

  const checked = validateVideoUrl(value);
  if (checked.error) return checked;
  const parsed = new URL(checked.url);
  if (!YOUTUBE_HOSTS.has(parsed.hostname.toLowerCase().replace(/\.$/, '')) ||
      !parsed.searchParams.get('list')) {
    return { error: 'Use a YouTube playlist URL containing a playlist ID.' };
  }
  return { url: parsed.toString() };
}

/**
 * Convert yt-dlp flat-playlist entries into individual, allowlisted media URLs.
 * Playlist URLs are never passed to the download endpoints: each selected
 * entry is checked again by the existing single-item validators.
 */
function normalizePlaylistEntries(info, mode) {
  if (!info || !Array.isArray(info.entries)) return [];
  const entries = [];
  const seen = new Set();

  for (const entry of info.entries.slice(0, 200)) {
    if (!entry || typeof entry !== 'object') continue;
    const candidates = [entry.webpage_url, entry.original_url, entry.url]
      .filter(candidate => typeof candidate === 'string' && /^https?:\/\//i.test(candidate));
    if (mode === 'video' && !candidates.length &&
        typeof entry.id === 'string' && /^[A-Za-z0-9_-]{6,20}$/.test(entry.id)) {
      candidates.push('https://www.youtube.com/watch?v=' + entry.id);
    }

    let mediaUrl = null;
    for (const candidate of candidates) {
      const checked = mode === 'music'
        ? validateSoundCloudUrl(candidate)
        : mode === 'video'
          ? validateVideoUrl(candidate)
          : { error: 'Unsupported playlist mode.' };
      if (!checked.error) {
        const hostname = new URL(checked.url).hostname.toLowerCase().replace(/\.$/, '');
        const sourceMatchesMode = mode === 'music'
          ? SOUNDCLOUD_HOSTS.has(hostname)
          : mode === 'video'
            ? YOUTUBE_HOSTS.has(hostname)
            : false;
        if (!sourceMatchesMode) continue;
        mediaUrl = checked.url;
        break;
      }
    }
    if (!mediaUrl || seen.has(mediaUrl)) continue;
    seen.add(mediaUrl);

    const thumbnail = typeof entry.thumbnail === 'string'
      ? entry.thumbnail
      : Array.isArray(entry.thumbnails) && entry.thumbnails[0] && typeof entry.thumbnails[0].url === 'string'
        ? entry.thumbnails[0].url
        : null;
    entries.push({
      url: mediaUrl,
      id: typeof entry.id === 'string' ? entry.id : null,
      title: typeof entry.title === 'string' && entry.title.trim() ? entry.title.trim() : 'Untitled item',
      thumbnail,
      duration: Number.isFinite(Number(entry.duration)) ? Number(entry.duration) : null
    });
  }

  return entries;
}

function isSoundCloudOriginalDownloadAvailable(info) {
  return Boolean(info && Array.isArray(info.formats) && info.formats.some(format =>
    format && format.format_id === 'download'
  ));
}

function isSoundCloudPremium(info) {
  if (!info) return false;
  const availability = String(info.availability || '').toLowerCase();
  const description = String(info.description || '');
  const title = String(info.title || '');
  return info.policy === 'BLOCK'
    || ['premium_only', 'subscriber_only', 'needs_auth', 'private'].includes(availability)
    || /\bgo\+(?:\s|$)|\b(?:premium\s+only|subscribers?\s+only|subscription\s+required)\b/i.test(title + ' ' + description);
}

function isSoundCloudStreamAvailable(info) {
  if (!info || isSoundCloudPremium(info) || !Array.isArray(info.formats)) return false;
  return info.formats.some(format => format && typeof format.acodec === 'string' && format.acodec !== 'none');
}

function getSoundCloudCookieArgs() {
  const configuredPath = process.env.SOUNDCLOUD_COOKIES_FILE;
  if (!configuredPath || !configuredPath.trim()) return [];
  let cookiePath;
  try {
    cookiePath = fs.realpathSync(path.resolve(__dirname, configuredPath));
    if (!fs.statSync(cookiePath).isFile()) throw new Error('not a file');
  } catch {
    throw new Error('The configured SoundCloud cookie file is unavailable. Check SOUNDCLOUD_COOKIES_FILE.');
  }
  return ['--cookies', cookiePath];
}

function buildFormat(resolution, fpsInput, mergeAudioVideo = true) {
  const height = '[height<=' + resolution + ']';
  const fps = fpsInput ? '[fps<=' + fpsInput.replace(/fps$/i, '') + ']' : '';
  if (!mergeAudioVideo) return 'best' + height + fps;
  return 'bestvideo' + height + fps + '+bestaudio/best' + height + fps;
}

function hasFfmpeg() {
  if (ffmpegAvailable === undefined) {
    const result = spawnSync('ffmpeg', ['-version'], { stdio: 'ignore', windowsHide: true });
    ffmpegAvailable = !result.error && result.status === 0;
  }
  return ffmpegAvailable;
}


function validateVideoDownloadOptions(body) {
  const request = body && typeof body === 'object' ? body : {};
  const mediaType = String(request.mediaType || 'video').toLowerCase();
  const resolution = String(request.resolution || '');
  const fps = request.fps && request.fps !== 'Any'
    ? String(request.fps).replace(/fps$/i, '')
    : null;
  const heightValue = Number(resolution);
  const fpsValue = fps === null ? null : Number(fps);
  const containerFormat = String(request.containerFormat || 'auto').toLowerCase();
  const audioFormat = String(request.audioFormat || 'mp3').toLowerCase();
  const includeSubtitles = request.includeSubtitles === true;
  const subtitleLanguage = String(request.subtitleLanguage || 'en').trim();

  if (!['video', 'audio'].includes(mediaType)) return { error: 'Choose video or audio output.' };
  if (mediaType === 'video' && (!/^\d+$/.test(resolution) || !Number.isFinite(heightValue) || heightValue < 1 || heightValue > 4320)) {
    return { error: 'Choose a valid resolution between 1p and 4320p.' };
  }
  if (!['mp3', 'm4a', 'opus'].includes(audioFormat)) return { error: 'Choose a supported audio format.' };
  if (mediaType === 'audio' && includeSubtitles) return { error: 'Subtitles are available for video output only.' };
  if (fps !== null && (!Number.isFinite(fpsValue) || fpsValue < 1 || fpsValue > 240)) {
    return { error: 'Choose a valid frame rate.' };
  }
  if (!['auto', 'mp4', 'mkv', 'webm'].includes(containerFormat)) {
    return { error: 'Choose a supported output container.' };
  }
  if (includeSubtitles && !/^(?:all|[A-Za-z]{2,3}(?:-[A-Za-z0-9]{2,8})?)$/.test(subtitleLanguage)) {
    return { error: 'Choose a valid subtitle language code.' };
  }

  return { mediaType, resolution, fps, containerFormat, audioFormat, includeSubtitles, subtitleLanguage };
}

function splitProgressLines(previous, chunk) {
  const combined = String(previous || '') + String(chunk || '');
  const lines = combined.split(/\r\n|\n|\r/);
  const pending = lines.pop() || '';
  return {
    lines: lines.filter(line => line.length <= MAX_PROGRESS_LINE_LENGTH),
    pending: pending.length <= MAX_PROGRESS_LINE_LENGTH ? pending : ''
  };
}

function parseYtDlpProgress(line) {
  const match = String(line).match(/\[download\]\s+(\d{1,3}(?:\.\d+)?)%/i);
  if (!match) return null;
  const percent = Number(match[1]);
  if (!Number.isFinite(percent) || percent < 0 || percent > 100) return null;
  return percent;
}

function parseYtDlpOutputPath(stdout) {
  const marker = YTDLP_OUTPUT_PATH_MARKER;
  const reportedLine = String(stdout || '').split(/\r?\n/)
    .map(line => line.trim())
    .findLast(line => line.startsWith(marker));
  if (!reportedLine) throw new Error('yt-dlp did not emit its output path marker.');

  const filePath = reportedLine.slice(marker.length).trim();
  if (!filePath) throw new Error('yt-dlp emitted an empty output path.');
  return filePath;
}

function sendSseEvent(res, eventName, payload) {
  if (res.destroyed || res.writableEnded) return;
  res.write('event: ' + eventName + '\ndata: ' + JSON.stringify(payload) + '\n\n');
}

/**
 * Resolve yt-dlp's reported output path and reject anything outside the
 * configured download directory, including symlinks that escape that directory.
 */
function resolveDownloadFile(baseDir, reportedPath) {
  if (typeof reportedPath !== 'string' || !reportedPath.trim()) {
    throw new Error('The media tool did not report an output file.');
  }

  const realBase = fs.realpathSync(baseDir);
  const candidate = path.resolve(realBase, reportedPath.trim());
  const realCandidate = fs.realpathSync(candidate);
  const relative = path.relative(realBase, realCandidate);

  if (!relative || relative === '..' || relative.startsWith('..' + path.sep) || path.isAbsolute(relative)) {
    throw new Error('The output file is outside the download directory.');
  }
  if (!fs.statSync(realCandidate).isFile()) {
    throw new Error('The reported output path is not a regular file.');
  }
  return realCandidate;
}

function pruneDownloadTickets() {
  const now = Date.now();
  for (const [ticket, item] of downloadTickets.entries()) {
    if (item.expiresAt <= now) downloadTickets.delete(ticket);
  }
}

function createDownloadTicket(filePath) {
  pruneDownloadTickets();
  const ticket = randomUUID();
  const downloadName = path.basename(filePath);
  downloadTickets.set(ticket, {
    filePath,
    downloadName,
    expiresAt: Date.now() + DOWNLOAD_TICKET_TTL_MS
  });
  return ticket;
}

function beginDownloadTransfer(filePath) {
  const resolvedPath = path.resolve(filePath);
  activeDownloadFiles.set(resolvedPath, (activeDownloadFiles.get(resolvedPath) || 0) + 1);

  let finished = false;
  return () => {
    if (finished) return;
    finished = true;

    const activeCount = activeDownloadFiles.get(resolvedPath) || 0;
    if (activeCount <= 1) activeDownloadFiles.delete(resolvedPath);
    else activeDownloadFiles.set(resolvedPath, activeCount - 1);
  };
}

/**
 * Remove only old, regular files directly inside the download directory.
 * Directories, symlinks, and files held by an unexpired download ticket are
 * deliberately left alone.
 */
function cleanupExpiredDownloads(baseDir = DOWNLOAD_DIR, maxAgeMs = DOWNLOAD_RETENTION_MS) {
  if (!Number.isFinite(maxAgeMs) || maxAgeMs <= 0) return 0;

  pruneDownloadTickets();

  let entries;
  try {
    entries = fs.readdirSync(baseDir, { withFileTypes: true });
  } catch (error) {
    if (error.code === 'ENOENT') return 0;
    console.error('Could not scan download directory:', error.code || 'filesystem error');
    return 0;
  }

  const cutoff = Date.now() - maxAgeMs;
  const activeFiles = new Set([
    ...Array.from(downloadTickets.values(), ticket => path.resolve(ticket.filePath)),
    ...activeDownloadFiles.keys()
  ]);
  let removed = 0;

  for (const entry of entries) {
    if (!entry.isFile()) continue;

    const filePath = path.resolve(baseDir, entry.name);
    if (activeFiles.has(filePath)) continue;

    try {
      const fileStats = fs.lstatSync(filePath);
      if (!fileStats.isFile() || fileStats.mtimeMs > cutoff) continue;
      fs.unlinkSync(filePath);
      removed += 1;
    } catch (error) {
      if (error.code !== 'ENOENT') {
        console.error('Could not remove expired download:', error.code || 'filesystem error');
      }
    }
  }

  return removed;
}

function startDownloadCleanup() {
  cleanupExpiredDownloads();
  const timer = setInterval(cleanupExpiredDownloads, DOWNLOAD_CLEANUP_INTERVAL_MS);
  timer.unref();
  return timer;
}

function runYtDlp(args, res, onSuccess, options = {}) {
  fs.mkdirSync(DOWNLOAD_DIR, { recursive: true });
  const jsRuntimeArgs = getYtDlpJsRuntimeArgs();
  const child = spawn(PYTHON, ['-m', 'yt_dlp', ...jsRuntimeArgs, ...args], {
    cwd: DOWNLOAD_DIR,
    shell: false,
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'pipe']
  });

  let stdout = '';
  let stderr = '';
  let stdoutBytes = 0;
  let settled = false;
  const maxOutputBytes = Number.isSafeInteger(options.maxOutputBytes) && options.maxOutputBytes > 0
    ? Math.min(options.maxOutputBytes, MAX_PLAYLIST_OUTPUT)
    : MAX_OUTPUT;
  const progressBuffers = { stdout: '', stderr: '' };
  const streamEvents = options.streamEvents === true;
  const timeout = setTimeout(() => {
    child.kill('SIGKILL');
    finish(504, { error: 'The media operation timed out.' });
  }, TIMEOUT_MS);

  function finish(status, body) {
    if (settled) return;
    settled = true;
    clearTimeout(timeout);

    if (streamEvents) {
      if (status >= 400) {
        sendSseEvent(res, 'failure', body);
      } else {
        sendSseEvent(res, 'complete', body);
      }
      if (!res.destroyed && !res.writableEnded) res.end();
      return;
    }

    if (!res.headersSent && !res.destroyed) res.status(status).json(body);
  }

  function inspectProgress(streamName, chunk) {
    const parsed = splitProgressLines(progressBuffers[streamName], chunk.toString());
    progressBuffers[streamName] = parsed.pending;

    for (const line of parsed.lines) {
      const percent = parseYtDlpProgress(line);
      if (percent !== null && typeof options.onProgress === 'function') {
        options.onProgress({ percent, stage: options.progressStage || 'Downloading media' });
      }
    }
  }

  child.stdout.on('data', chunk => {
    stdoutBytes += chunk.length;
    if (stdoutBytes > maxOutputBytes) {
      child.kill('SIGKILL');
      finish(502, { error: 'The media tool returned too much output.' });
      return;
    }
    stdout += chunk.toString();
    inspectProgress('stdout', chunk);
  });

  child.stderr.on('data', chunk => {
    stderr += chunk.toString();
    if (stderr.length > MAX_OUTPUT) stderr = stderr.slice(-MAX_OUTPUT);
    inspectProgress('stderr', chunk);
  });

  child.on('error', error => {
    console.error('Could not start yt-dlp:', error.code || 'spawn error');
    finish(500, { error: 'Unable to start yt-dlp. Check the Python and yt-dlp installation.' });
  });

  child.on('close', code => {
    if (settled) return;

    for (const streamName of ['stdout', 'stderr']) {
      const pendingLine = progressBuffers[streamName];
      if (pendingLine) {
        const percent = parseYtDlpProgress(pendingLine);
        if (percent !== null && typeof options.onProgress === 'function') {
          options.onProgress({ percent, stage: options.progressStage || 'Downloading media' });
        }
      }
    }

    if (code !== 0) {
      const diagnostic = stderr.trim().split(/\r?\n/).map(line => line.trim()).filter(Boolean).slice(-3).join(' ');
      console.error('yt-dlp exited with code:', code, diagnostic.slice(-1200));
      let error = options.failureMessage || 'The media service could not process this URL. Check that it is public and supported.';
      if (!options.failureMessage && /requested format is not available/i.test(stderr)) {
        error = 'This source has no compatible single-file video stream. Install FFmpeg for separate video and audio formats, then restart SONIC.';
      } else if (!options.failureMessage && /no supported javascript runtime|javascript challenge|sign in to confirm/i.test(stderr)) {
        error = 'The source requires a JavaScript challenge runtime or signed-in session. Install Deno 2.3+ or Node.js 22+ and restart SONIC.';
      }
      finish(502, { error });
      return;
    }

    try {
      const result = onSuccess ? onSuccess(stdout, stderr) : { message: 'Operation completed successfully.' };
      if (result && result.downloadPath) {
        const filePath = resolveDownloadFile(DOWNLOAD_DIR, result.downloadPath);
        const ticket = createDownloadTicket(filePath);
        finish(200, {
          downloadUrl: '/download/' + ticket,
          filename: path.basename(filePath),
          expiresInSeconds: Math.floor(DOWNLOAD_TICKET_TTL_MS / 1000)
        });
      } else {
        finish(200, result);
      }
    } catch (error) {
      console.error('Could not process yt-dlp output:', error.code || error.message || 'unknown error');
      finish(502, { error: 'Could not process the output returned by yt-dlp.' });
    }
  });

  res.on('close', () => {
    if (!res.writableEnded && !settled) child.kill();
  });
}
app.post('/video-info', (req, res) => {
  const checked = validateVideoUrl(req.body && req.body.url);
  if (checked.error) return res.status(400).json({ error: checked.error });

  runYtDlp(
    ['--dump-single-json', '--skip-download', '--no-warnings', '--no-playlist', checked.url],
    res,
    stdout => {
      const info = JSON.parse(stdout);
      const formats = (info.formats || [])
        .filter(format => format.height && format.vcodec && format.vcodec !== 'none')
        .map(format => ({
          format_id: format.format_id,
          ext: format.ext,
          height: format.height,
          fps: format.fps || null,
          filesize: format.filesize || format.filesize_approx || null,
          format_note: format.format_note || null
        }));
      return {
        title: info.title || 'Untitled video',
        duration: info.duration || null,
        thumbnail: info.thumbnail || null,
        formats,
        subtitleLanguages: [...new Set([
          ...Object.keys(info.subtitles || {}),
          ...Object.keys(info.automatic_captions || {})
        ])].filter(language => typeof language === 'string').sort().slice(0, 50)
      };
    }
  );
});

app.post('/music-info', async (req, res) => {
  const resolved = await resolveSoundCloudShortLink(req.body && req.body.url);
  if (resolved.error) return res.status(400).json({ error: resolved.error });
  const checked = validateSoundCloudUrl(resolved.url);
  if (checked.error) return res.status(400).json({ error: checked.error });

  let cookieArgs;
  try { cookieArgs = getSoundCloudCookieArgs(); }
  catch (error) { return res.status(500).json({ error: error.message }); }

  runYtDlp(
    [...cookieArgs, '--dump-single-json', '--skip-download', '--no-warnings', '--no-playlist', checked.url],
    res,
    stdout => {
      const info = JSON.parse(stdout);
      if (info._type === 'playlist' || Array.isArray(info.entries)) {
        throw new Error('SoundCloud playlists are not supported. Paste an individual track URL.');
      }
      const originalFormat = (info.formats || []).find(format => format && format.format_id === 'download');
      return {
        title: info.title || 'Untitled track',
        artist: info.artist || info.uploader || 'Unknown artist',
        duration: info.duration || null,
        thumbnail: info.thumbnail || null,
        permalink: info.webpage_url || checked.url,
        downloadAvailable: isSoundCloudOriginalDownloadAvailable(info),
        streamDownloadAvailable: isSoundCloudStreamAvailable(info),
        premiumOnly: isSoundCloudPremium(info),
        originalFormat: originalFormat
          ? { ext: originalFormat.ext || null, filesize: originalFormat.filesize || null }
          : null
      };
    }
  );
});

app.post('/music-download', async (req, res) => {
  const resolved = await resolveSoundCloudShortLink(req.body && req.body.url);
  if (resolved.error) return res.status(400).json({ error: resolved.error });
  const checked = validateSoundCloudUrl(resolved.url);
  if (checked.error) return res.status(400).json({ error: checked.error });

  let cookieArgs;
  try { cookieArgs = getSoundCloudCookieArgs(); }
  catch (error) { return res.status(500).json({ error: error.message }); }

  const source = req.body && req.body.source === 'stream' ? 'stream' : 'original';
  const audioFormat = String((req.body && req.body.audioFormat) || 'mp3').toLowerCase();
  if (!['mp3', 'm4a', 'opus'].includes(audioFormat)) return res.status(400).json({ error: 'Choose a supported audio format.' });

  res.status(200).set({
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-cache, no-transform',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no'
  });
  if (typeof res.flushHeaders === 'function') res.flushHeaders();
  sendSseEvent(res, 'progress', { percent: 0, stage: source === 'stream' ? 'Preparing available SoundCloud audio' : 'Checking SoundCloud download permission' });

  const downloadArgs = [
    ...cookieArgs,
    '--no-playlist',
    '--no-warnings',
    '--newline'
  ];
  if (source === 'stream') {
    downloadArgs.push('--extract-audio', '--audio-format', audioFormat, '--audio-quality', '0', '--embed-metadata', '--embed-thumbnail', '--format', 'bestaudio/best');
  } else {
    downloadArgs.push('--format', 'download');
  }
  downloadArgs.push(
    '--output', '%(title).150B [%(id)s].%(ext)s',
    '--print', 'after_move:SONIC_OUTPUT:%(filepath)s',
    checked.url
  );

  runYtDlp(downloadArgs, res, stdout => {
    return { downloadPath: parseYtDlpOutputPath(stdout) };
  }, {
    streamEvents: true,
    progressStage: source === 'stream' ? 'Downloading and converting SoundCloud audio' : 'Downloading original audio',
    failureMessage: source === 'stream'
      ? 'SoundCloud did not provide downloadable audio for this public track. Premium, private, or restricted tracks are not supported.'
      : 'SoundCloud did not provide an original downloadable file for this track. The uploader must enable downloads, and you may need to configure your own signed-in SoundCloud session.',
    onProgress: progress => {
      sendSseEvent(res, 'progress', { percent: progress.percent, stage: progress.stage });
    }
  });
});


app.post('/playlist-info', async (req, res) => {
  const mode = req.body && req.body.mode;
  const resolved = mode === 'music'
    ? await resolveSoundCloudShortLink(req.body && req.body.url)
    : { url: req.body && req.body.url };
  if (resolved.error) return res.status(400).json({ error: resolved.error });
  const checked = validatePlaylistUrl(mode, resolved.url);
  if (checked.error) return res.status(400).json({ error: checked.error });

  let cookieArgs = [];
  if (mode === 'music') {
    try { cookieArgs = getSoundCloudCookieArgs(); }
    catch (error) { return res.status(500).json({ error: error.message }); }
  }

  runYtDlp([
    ...cookieArgs,
    '--flat-playlist',
    '--playlist-end', '200',
    '--dump-single-json',
    '--skip-download',
    '--no-warnings',
    checked.url
  ], res, stdout => {
    const info = JSON.parse(stdout);
    const entries = normalizePlaylistEntries(info, mode);
    if (!entries.length) {
      throw new Error('No supported individual media items were found in this playlist.');
    }
    return {
      mode,
      title: info.title || 'Untitled playlist',
      entries,
      totalEntries: Number.isFinite(Number(info.playlist_count))
        ? Number(info.playlist_count)
        : entries.length,
      truncated: Number(info.playlist_count) > entries.length || entries.length >= 200
    };
  }, { maxOutputBytes: MAX_PLAYLIST_OUTPUT });
});

app.post('/download', (req, res) => {
  const checked = validateVideoUrl(req.body && req.body.url);
  if (checked.error) return res.status(400).json({ error: checked.error });

  const options = validateVideoDownloadOptions(req.body);
  if (options.error) return res.status(400).json({ error: options.error });
  const { mediaType, resolution, fps, containerFormat, audioFormat, includeSubtitles, subtitleLanguage } = options;
  const ffmpegReady = hasFfmpeg();
  if (!ffmpegReady && (mediaType === 'audio' || containerFormat !== 'auto' || includeSubtitles)) {
    return res.status(503).json({
      error: 'This output option requires FFmpeg. Install FFmpeg and restart SONIC, or use automatic video format without embedded subtitles.'
    });
  }

  res.status(200).set({
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-cache, no-transform',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no'
  });
  if (typeof res.flushHeaders === 'function') res.flushHeaders();
  sendSseEvent(res, 'progress', { percent: 0, stage: 'Connecting to platform' });

  const downloadArgs = [
    '--no-playlist',
    '--no-warnings',
    '--newline'
  ];
  if (mediaType === 'audio') {
    downloadArgs.push('--extract-audio', '--audio-format', audioFormat, '--format', 'bestaudio/best');
  } else {
    if (containerFormat !== 'auto') downloadArgs.push('--remux-video', containerFormat);
    if (includeSubtitles) {
      downloadArgs.push('--write-subs', '--write-auto-subs', '--embed-subs', '--sub-langs', subtitleLanguage, '--sub-format', 'srt/best');
    }
    // Without FFmpeg, request one combined audio/video stream so yt-dlp never
    // reports a merged output file that it could not create.
    const progressiveFormat = 'best[height<=' + resolution + ']' + (fps ? '[fps<=' + fps + ']' : '') +
      '/best[height<=' + resolution + ']/best';
    downloadArgs.push('--format', ffmpegReady ? buildFormat(resolution, fps) : progressiveFormat);
  }
  downloadArgs.push('--output', '%(title).150B [%(id)s].%(ext)s',
    '--print', 'after_move:SONIC_OUTPUT:%(filepath)s',
    checked.url
  );

  runYtDlp(downloadArgs, res, stdout => {
  return { downloadPath: parseYtDlpOutputPath(stdout) };
  }, {
    streamEvents: true,
    onProgress: progress => {
      sendSseEvent(res, 'progress', {
        percent: progress.percent,
        stage: progress.stage
      });
    }
  });
});
// Short-lived, single-use capability URL. It does not expose a filesystem path.
app.get('/download/:ticket', (req, res) => {
  pruneDownloadTickets();
  const ticket = downloadTickets.get(req.params.ticket);
  if (!ticket) return res.status(404).json({ error: 'This download link is invalid or has expired.' });

  // Consume the ticket before opening the file so it cannot be reused concurrently.
  downloadTickets.delete(req.params.ticket);

  let filePath;
  try {
    filePath = resolveDownloadFile(DOWNLOAD_DIR, ticket.filePath);
  } catch {
    return res.status(404).json({ error: 'The downloaded file is no longer available.' });
  }

  res.set('Cache-Control', 'no-store, private');
  const finishTransfer = beginDownloadTransfer(filePath);
  res.download(filePath, ticket.downloadName, error => {
    finishTransfer();
    if (!error) return;
    console.error('Unable to deliver completed download:', error.code || 'stream error');
    if (!res.headersSent && !res.destroyed) {
      res.status(500).json({ error: 'The download could not be delivered to the browser.' });
    } else if (!res.destroyed) {
      res.destroy(error);
    }
  });
});

app.get('/health', (_req, res) => res.json({ status: 'ok' }));

app.use((err, _req, res, _next) => {
  if (err instanceof SyntaxError && err.status === 400 && 'body' in err) {
    return res.status(400).json({ error: 'Request body must be valid JSON.' });
  }
  console.error('Unhandled API error:', err.code || err.message);
  return res.status(500).json({ error: 'An unexpected server error occurred.' });
});

if (require.main === module) {
  const keyFile = process.env.SONIC_TLS_KEY_FILE;
  const certificateFile = process.env.SONIC_TLS_CERT_FILE;
  const server = keyFile && certificateFile
    ? https.createServer({ key: fs.readFileSync(keyFile), cert: fs.readFileSync(certificateFile) }, app)
    : app;
  server.listen(PORT, HOST, () => {
    const protocol = keyFile && certificateFile ? 'https' : 'http';
    console.log('Sonic Downloader API listening on ' + protocol + '://' + HOST + ':' + PORT);
    startDownloadCleanup();
  });
}

module.exports = { app, getConfiguredPort, getConfiguredTimeout, startDownloadCleanup, getYtDlpJsRuntimeArgs, createApiTokenMiddleware, splitProgressLines, validateVideoUrl, validateSoundCloudUrl, validateSoundCloudPlaylistUrl, validatePlaylistUrl, normalizePlaylistEntries, validateVideoDownloadOptions, isSoundCloudOriginalDownloadAvailable, isSoundCloudStreamAvailable, isSoundCloudPremium, buildFormat, parseYtDlpProgress, parseYtDlpOutputPath, resolveDownloadFile, createDownloadTicket, cleanupExpiredDownloads, beginDownloadTransfer };
