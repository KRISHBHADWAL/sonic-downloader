const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { app, getConfiguredPort, getConfiguredTimeout, getYtDlpJsRuntimeArgs, createApiTokenMiddleware, splitProgressLines, validateVideoUrl, validateSoundCloudUrl, validateSoundCloudPlaylistUrl, validatePlaylistUrl, normalizePlaylistEntries, validateVideoDownloadOptions, isSoundCloudOriginalDownloadAvailable, isSoundCloudStreamAvailable, isSoundCloudPremium, buildFormat, parseYtDlpProgress, parseYtDlpOutputPath, resolveDownloadFile, createDownloadTicket, cleanupExpiredDownloads, beginDownloadTransfer } = require('./server');

test('uses bounded media-operation timeouts for environment configuration', () => {
  assert.equal(getConfiguredTimeout(undefined), 600000);
  assert.equal(getConfiguredTimeout('120000'), 120000);
  assert.equal(getConfiguredTimeout('10000'), 10000);
  assert.equal(getConfiguredTimeout('3600000'), 3600000);
  assert.equal(getConfiguredTimeout('9999'), 600000);
  assert.equal(getConfiguredTimeout('-1'), 600000);
  assert.equal(getConfiguredTimeout('Infinity'), 600000);
  assert.equal(getConfiguredTimeout('not-a-number'), 600000);
});

test('only enables the explicitly supported yt-dlp JavaScript runtimes', () => {
  assert.deepEqual(getYtDlpJsRuntimeArgs('deno'), ['--js-runtimes', 'deno']);
  assert.deepEqual(getYtDlpJsRuntimeArgs('node'), ['--js-runtimes', 'node']);
  assert.deepEqual(getYtDlpJsRuntimeArgs(''), ['--js-runtimes', 'node']);
  assert.deepEqual(getYtDlpJsRuntimeArgs('node --exec'), []);
});

test('creates an optional constant-time API token gate for the embedded desktop server', () => {
  let allowed = false;
  const next = () => { allowed = true; };
  const responses = [];
  const response = {
    status(code) { this.statusCode = code; return this; },
    json(payload) { responses.push({ status: this.statusCode, payload }); return this; }
  };

  createApiTokenMiddleware('desktop-secret')({
    get: header => header === 'x-sonic-api-token' ? 'desktop-secret' : undefined
  }, response, next);
  assert.equal(allowed, true);

  allowed = false;
  createApiTokenMiddleware('desktop-secret')({
    get: () => 'wrong-secret'
  }, response, next);
  assert.equal(allowed, false);
  assert.equal(responses[0].status, 401);

  createApiTokenMiddleware('')({ get: () => undefined }, response, next);
  assert.equal(allowed, true);
});

test('accepts ephemeral port 0 for embedded desktop servers and validates configured ports', () => {
  assert.equal(getConfiguredPort(undefined), 4000);
  assert.equal(getConfiguredPort(''), 4000);
  assert.equal(getConfiguredPort('4001'), 4001);
  assert.equal(getConfiguredPort('0'), 0);
  assert.equal(getConfiguredPort('-1'), 4000);
  assert.equal(getConfiguredPort('65536'), 4000);
  assert.equal(getConfiguredPort('not-a-port'), 4000);
});

test('accepts supported HTTPS video URLs', () => {
  const result = validateVideoUrl('https://www.youtube.com/watch?v=abc123');
  assert.equal(result.error, undefined);
  assert.match(result.url, /^https:\/\//);
});

test('rejects untrusted hosts and unsupported protocols', () => {
  assert.ok(validateVideoUrl('https://youtube.com.example.org/watch?v=x').error);
  assert.ok(validateVideoUrl('file:///etc/passwd').error);
  assert.ok(validateVideoUrl('https://example.com/video').error);
});

test('rejects embedded credentials and custom ports', () => {
  assert.ok(validateVideoUrl('https://user:pass@youtube.com/watch?v=x').error);
  assert.ok(validateVideoUrl('https://youtube.com:8443/watch?v=x').error);
});

test('rejects malformed and oversized URLs', () => {
  assert.ok(validateVideoUrl('not a URL').error);
  assert.ok(validateVideoUrl('https://youtube.com/' + 'a'.repeat(2050)).error);
});


test('validates optional video container and subtitle settings', () => {
  assert.deepEqual(validateVideoDownloadOptions({
    resolution: '1080',
    fps: '29.97fps',
    containerFormat: 'mp4',
    includeSubtitles: true,
    subtitleLanguage: 'en-US'
  }), {
    mediaType: 'video',
    resolution: '1080',
    fps: '29.97',
    containerFormat: 'mp4',
    audioFormat: 'mp3',
    includeSubtitles: true,
    subtitleLanguage: 'en-US'
  });
  assert.deepEqual(validateVideoDownloadOptions({ resolution: '720', fps: null }), {
    mediaType: 'video',
    resolution: '720',
    fps: null,
    containerFormat: 'auto',
    audioFormat: 'mp3',
    includeSubtitles: false,
    subtitleLanguage: 'en'
  });
  assert.ok(validateVideoDownloadOptions({ resolution: '1080', containerFormat: 'exe' }).error);
  assert.ok(validateVideoDownloadOptions({ resolution: '1080', includeSubtitles: true, subtitleLanguage: 'en; --exec' }).error);
  assert.ok(validateVideoDownloadOptions({ resolution: '0' }).error);
});


test('supports audio-only extraction in allowed output formats', () => {
  assert.deepEqual(validateVideoDownloadOptions({ mediaType: 'audio', audioFormat: 'opus' }), {
    mediaType: 'audio',
    resolution: '',
    fps: null,
    containerFormat: 'auto',
    audioFormat: 'opus',
    includeSubtitles: false,
    subtitleLanguage: 'en'
  });
  assert.ok(validateVideoDownloadOptions({ mediaType: 'audio', audioFormat: 'wav' }).error);
  assert.ok(validateVideoDownloadOptions({ mediaType: 'audio', includeSubtitles: true }).error);
});

test('builds expected format selectors, including decimal FPS', () => {
  assert.equal(buildFormat('720', '29.97fps'),
    'bestvideo[height<=720][fps<=29.97]+bestaudio/best[height<=720][fps<=29.97]');
  assert.equal(buildFormat('1080', null),
    'bestvideo[height<=1080]+bestaudio/best[height<=1080]');
});

test('selects a single audio/video format when FFmpeg is unavailable', () => {
  assert.equal(buildFormat('720', '29.97fps', false), 'best[height<=720][fps<=29.97]');
});

test('resolves a regular output file inside the download directory', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sonic-downloads-'));
  try {
    const file = path.join(root, 'clip.mp4');
    fs.writeFileSync(file, 'video');
    assert.equal(resolveDownloadFile(root, 'clip.mp4'), fs.realpathSync(file));
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('rejects output files outside the download directory', () => {
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), 'sonic-download-test-'));
  const root = path.join(parent, 'downloads');
  fs.mkdirSync(root);
  fs.writeFileSync(path.join(parent, 'private.txt'), 'private');
  try {
    assert.throws(() => resolveDownloadFile(root, '../private.txt'));
  } finally {
    fs.rmSync(parent, { recursive: true, force: true });
  }
});

test('creates unguessable download tickets', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sonic-ticket-'));
  try {
    const file = path.join(root, 'clip.mp4');
    fs.writeFileSync(file, 'video');
    const first = createDownloadTicket(file);
    const second = createDownloadTicket(file);
    assert.match(first, /^[0-9a-f-]{36}$/i);
    assert.notEqual(first, second);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});


test('bounds unterminated yt-dlp progress lines without losing valid progress events', () => {
  const parsed = splitProgressLines('', '[download] 35.5% of 10MiB\r\n' + 'x'.repeat(70 * 1024));
  assert.deepEqual(parsed.lines, ['[download] 35.5% of 10MiB']);
  assert.equal(parsed.pending, '');

  const normal = splitProgressLines('[download] 10', '%\r\n[download] 20.0%\n');
  assert.deepEqual(normal.lines, ['[download] 10%', '[download] 20.0%']);
  assert.equal(normal.pending, '');
});

test('parses yt-dlp download progress lines', () => {
  assert.equal(parseYtDlpProgress('[download]  43.2% of 10.0MiB at 2.0MiB/s'), 43.2);
  assert.equal(parseYtDlpProgress('[download] 100% of 10.0MiB'), 100);
});

test('reads only the marked final output path from yt-dlp output', () => {
  assert.equal(
    parseYtDlpOutputPath('diagnostic output\nSONIC_OUTPUT:C:\\downloads\\clip.mp4\n'),
    'C:\\downloads\\clip.mp4'
  );
  assert.throws(() => parseYtDlpOutputPath('unexpected output'), /output path marker/);
  assert.throws(() => parseYtDlpOutputPath('SONIC_OUTPUT:'), /empty output path/);
});

test('ignores non-progress output and malformed percentages', () => {
  assert.equal(parseYtDlpProgress('Destination: clip.mp4'), null);
  assert.equal(parseYtDlpProgress('[download] 140% complete'), null);
});

test('accepts individual SoundCloud track URLs only', () => {
  assert.equal(validateSoundCloudUrl('https://soundcloud.com/artist/track').error, undefined);
  assert.equal(validateSoundCloudUrl('https://www.soundcloud.com/artist/track/s-abc123').error, undefined);
  assert.ok(validateSoundCloudUrl('https://soundcloud.com/sets/my-playlist').error);
  assert.ok(validateSoundCloudUrl('https://soundcloud.com/artist/sets/my-playlist').error);
  assert.ok(validateSoundCloudUrl('https://soundcloud.com/artist/albums/my-album').error);
  assert.ok(validateSoundCloudUrl('https://soundcloud.com/artist/likes').error);
  assert.ok(validateSoundCloudUrl('https://soundcloud.com/artist/reposts').error);
  assert.ok(validateSoundCloudUrl('https://soundcloud.com/artist/tracks').error);
  assert.ok(validateSoundCloudUrl('https://soundcloud.com/artist/followers').error);
  assert.ok(validateSoundCloudUrl('https://soundcloud.com.evil.test/artist/track').error);
  assert.ok(validateSoundCloudUrl('https://user:pass@soundcloud.com/artist/track').error);
  assert.ok(validateSoundCloudUrl('https://soundcloud.com:8443/artist/track').error);
});


test('accepts SoundCloud set URLs but not track or profile URLs as playlists', () => {
  assert.equal(validateSoundCloudPlaylistUrl('https://soundcloud.com/artist/sets/favorites').error, undefined);
  assert.ok(validateSoundCloudPlaylistUrl('https://soundcloud.com/artist/track').error);
  assert.ok(validateSoundCloudPlaylistUrl('https://soundcloud.com/artist/sets').error);
  assert.ok(validateSoundCloudPlaylistUrl('https://soundcloud.com.evil.test/artist/sets/favorites').error);
  assert.ok(validateSoundCloudPlaylistUrl('https://user:pass@soundcloud.com/artist/sets/favorites').error);
});

test('accepts only supported YouTube playlist URLs for video playlist imports', () => {
  assert.equal(validatePlaylistUrl('video', 'https://www.youtube.com/playlist?list=PL123456').error, undefined);
  assert.ok(validatePlaylistUrl('video', 'https://www.youtube.com/watch?v=abc123').error);
  assert.ok(validatePlaylistUrl('video', 'https://example.com/playlist?list=PL123456').error);
  assert.equal(validatePlaylistUrl('music', 'https://soundcloud.com/artist/sets/favorites').error, undefined);
  assert.ok(validatePlaylistUrl('other', 'https://soundcloud.com/artist/sets/favorites').error);
});

test('normalizes playlist entries to unique, allowlisted individual URLs', () => {
  const entries = normalizePlaylistEntries({
    entries: [
      { id: 'abc12345', title: 'First', webpage_url: 'https://www.youtube.com/watch?v=abc12345', duration: 30 },
      { id: 'abc12345', title: 'Duplicate', url: 'https://www.youtube.com/watch?v=abc12345' },
      { id: 'evil12345', title: 'External', webpage_url: 'https://example.com/watch?v=evil12345' },
      { id: 'second99', title: 'Second' }
    ]
  }, 'video');
  assert.equal(entries.length, 2);
  assert.equal(entries[0].title, 'First');
  assert.equal(entries[1].url, 'https://www.youtube.com/watch?v=second99');
});

test('keeps YouTube playlist entries on YouTube rather than any allowed video host', () => {
  const entries = normalizePlaylistEntries({
    entries: [
      { title: 'YouTube', webpage_url: 'https://www.youtube.com/watch?v=abc12345' },
      { title: 'Instagram', webpage_url: 'https://www.instagram.com/reel/abc12345/' },
      { title: 'Snapchat', webpage_url: 'https://www.snapchat.com/spotlight/abc12345' }
    ]
  }, 'video');
  assert.deepEqual(entries.map(entry => entry.title), ['YouTube']);
});

test('normalizes SoundCloud playlist entries only when they are individual track URLs', () => {
  const entries = normalizePlaylistEntries({
    entries: [
      { title: 'Track', webpage_url: 'https://soundcloud.com/artist/track' },
      { title: 'Set', webpage_url: 'https://soundcloud.com/artist/sets/favorites' },
      { title: 'Other site', webpage_url: 'https://example.com/artist/track' }
    ]
  }, 'music');
  assert.equal(entries.length, 1);
  assert.equal(entries[0].url, 'https://soundcloud.com/artist/track');
});

test('recognises only SoundCloud original-download formats as downloadable', () => {
  assert.equal(isSoundCloudOriginalDownloadAvailable({
    formats: [{ format_id: 'download', vcodec: 'none' }]
  }), true);
  assert.equal(isSoundCloudOriginalDownloadAvailable({
    formats: [{ format_id: 'http_mp3_128', vcodec: 'none' }, { format_id: 'hls_aac_160', vcodec: 'none' }]
  }), false);
  assert.equal(isSoundCloudOriginalDownloadAvailable({ formats: [] }), false);
  assert.equal(isSoundCloudOriginalDownloadAvailable(null), false);
});

test('allows public SoundCloud audio streams but excludes premium and restricted tracks', () => {
  assert.equal(isSoundCloudStreamAvailable({ formats: [{ format_id: 'hls_aac_160', acodec: 'aac' }] }), true);
  assert.equal(isSoundCloudStreamAvailable({ formats: [{ format_id: 'video', acodec: 'none' }] }), false);
  assert.equal(isSoundCloudStreamAvailable({ policy: 'BLOCK', formats: [{ acodec: 'aac' }] }), false);
  assert.equal(isSoundCloudStreamAvailable({ availability: 'premium_only', formats: [{ acodec: 'aac' }] }), false);
  assert.equal(isSoundCloudStreamAvailable({ title: 'Go+ only track', formats: [{ acodec: 'aac' }] }), false);
  assert.equal(isSoundCloudPremium({ availability: 'private' }), true);
  assert.equal(isSoundCloudPremium({ title: 'Free public track' }), false);
});


test('cleans only expired regular files and preserves tickets, directories, and symlinks', () => {
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), 'sonic-cleanup-'));
  const root = path.join(parent, 'downloads');
  fs.mkdirSync(root);
  const expiredFile = path.join(root, 'expired.mp4');
  const recentFile = path.join(root, 'recent.mp4');
  const ticketFile = path.join(root, 'ticket.mp4');
  const nestedDir = path.join(root, 'nested');
  const nestedFile = path.join(nestedDir, 'nested-old.mp4');
  const externalFile = path.join(parent, 'outside.mp4');
  const linkPath = path.join(root, 'linked.mp4');

  try {
    fs.mkdirSync(nestedDir);
    for (const file of [expiredFile, recentFile, ticketFile, nestedFile, externalFile]) {
      fs.writeFileSync(file, 'media');
    }
    const oldTime = new Date(Date.now() - 5 * 60 * 1000);
    fs.utimesSync(expiredFile, oldTime, oldTime);
    fs.utimesSync(nestedFile, oldTime, oldTime);
    fs.utimesSync(ticketFile, oldTime, oldTime);
    fs.symlinkSync(externalFile, linkPath);
    createDownloadTicket(ticketFile);

    assert.equal(cleanupExpiredDownloads(root, 60 * 1000), 1);
    assert.equal(fs.existsSync(expiredFile), false);
    assert.equal(fs.existsSync(recentFile), true);
    assert.equal(fs.existsSync(ticketFile), true);
    assert.equal(fs.existsSync(nestedFile), true);
    assert.equal(fs.lstatSync(linkPath).isSymbolicLink(), true);
    assert.equal(fs.existsSync(externalFile), true);
  } finally {
    fs.rmSync(parent, { recursive: true, force: true });
  }
});

test('does not remove files when retention cleanup is disabled', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sonic-cleanup-disabled-'));
  const file = path.join(root, 'old.mp4');
  try {
    fs.writeFileSync(file, 'media');
    const oldTime = new Date(Date.now() - 60 * 60 * 1000);
    fs.utimesSync(file, oldTime, oldTime);
    assert.equal(cleanupExpiredDownloads(root, 0), 0);
    assert.equal(fs.existsSync(file), true);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});


test('retention cleanup preserves files while a browser transfer is active', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sonic-active-transfer-'));
  const file = path.join(root, 'in-flight.mp4');
  try {
    fs.writeFileSync(file, 'media');
    const oldTime = new Date(Date.now() - 60 * 60 * 1000);
    fs.utimesSync(file, oldTime, oldTime);

    const finishFirstTransfer = beginDownloadTransfer(file);
    const finishSecondTransfer = beginDownloadTransfer(file);
    try {
      finishFirstTransfer();
      assert.equal(cleanupExpiredDownloads(root, 30 * 60 * 1000), 0);
      assert.equal(fs.existsSync(file), true);
    } finally {
      finishSecondTransfer();
      finishSecondTransfer();
    }

    assert.equal(cleanupExpiredDownloads(root, 30 * 60 * 1000), 1);
    assert.equal(fs.existsSync(file), false);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
