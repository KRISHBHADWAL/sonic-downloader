export const STORAGE_KEYS = {
  queue: 'sonic.downloadQueue.v1',
  history: 'sonic.downloadHistory.v1',
  preferences: 'sonic.preferences.v1'
};

export const MAX_QUEUE_ITEMS = 500;

export const DEFAULT_PREFERENCES = {
  defaultResolution: '1080',
  notifications: false,
  outputType: 'video',
  audioFormat: 'mp3',
  containerFormat: 'auto',
  includeSubtitles: false,
  subtitleLanguage: 'en'
};

export function normalizePreferences(value) {
  const input = value && typeof value === 'object' && !Array.isArray(value) ? value : {};
  const allowedResolutions = new Set(['480', '720', '1080', '1440', '2160']);
  const allowedAudioFormats = new Set(['mp3', 'm4a', 'opus']);
  const allowedContainers = new Set(['auto', 'mp4', 'mkv', 'webm']);
  const language = typeof input.subtitleLanguage === 'string' ? input.subtitleLanguage : 'en';

  return {
    defaultResolution: allowedResolutions.has(String(input.defaultResolution))
      ? String(input.defaultResolution)
      : DEFAULT_PREFERENCES.defaultResolution,
    notifications: input.notifications === true,
    outputType: input.outputType === 'audio' ? 'audio' : 'video',
    audioFormat: allowedAudioFormats.has(input.audioFormat) ? input.audioFormat : 'mp3',
    containerFormat: allowedContainers.has(input.containerFormat) ? input.containerFormat : 'auto',
    includeSubtitles: input.includeSubtitles === true,
    subtitleLanguage: language === 'all' || /^[A-Za-z]{2,3}(?:-[A-Za-z0-9]{2,8})?$/.test(language)
      ? language
      : 'en'
  };
}

export function readStorage(key, fallback) {
  try {
    if (typeof localStorage === 'undefined') return fallback;
    const value = localStorage.getItem(key);
    return value === null ? fallback : JSON.parse(value);
  } catch {
    return fallback;
  }
}

export function writeStorage(key, value) {
  try {
    if (typeof localStorage === 'undefined') return false;
    localStorage.setItem(key, JSON.stringify(value));
    return true;
  } catch {
    return false;
  }
}

export function parseUrlList(input) {
  const urls = [];
  const invalid = [];
  const seen = new Set();

  // One URL per line avoids corrupting query strings containing commas or semicolons.
  for (const candidate of String(input || '').split(/\r?\n/)) {
    const raw = candidate.trim();
    if (!raw) continue;

    let parsed;
    try {
      parsed = new URL(raw);
    } catch {
      invalid.push(raw);
      continue;
    }

    if (!['http:', 'https:'].includes(parsed.protocol) ||
        !parsed.hostname ||
        raw.length > 2048 ||
        parsed.username ||
        parsed.password ||
        parsed.port) {
      invalid.push(raw);
      continue;
    }

    parsed.hash = '';
    const normalized = parsed.toString();
    if (seen.has(normalized)) continue;

    seen.add(normalized);
    urls.push(normalized);
  }

  return { urls, invalid };
}

export function createQueueItems(urls, mode, existing = [], now = Date.now()) {
  if (!['video', 'music'].includes(mode)) {
    return {
      items: [],
      duplicates: 0,
      invalid: Array.isArray(urls) ? urls.length : 0,
      limitReached: 0
    };
  }

  const existingActive = new Set(existing
    .filter(item => item && ['queued', 'downloading'].includes(item.status))
    .map(item => item.url));
  const seen = new Set();
  const items = [];
  let duplicates = 0;
  let invalid = 0;
  let limitReached = 0;
  let totalCount = existing.length;

  for (const candidate of Array.isArray(urls) ? urls : []) {
    const parsed = parseUrlList(candidate);
    if (parsed.urls.length !== 1) {
      invalid += 1;
      continue;
    }

    const url = parsed.urls[0];
    if (existingActive.has(url) || seen.has(url)) {
      duplicates += 1;
      continue;
    }

    if (totalCount >= MAX_QUEUE_ITEMS) {
      limitReached += 1;
      continue;
    }

    seen.add(url);
    totalCount += 1;
    const randomPart = Math.random().toString(36).slice(2, 9);
    items.push({
      id: String(now) + '-' + items.length + '-' + randomPart,
      url,
      mode,
      status: 'queued',
      addedAt: new Date(now).toISOString(),
      attempts: 0,
      error: ''
    });
  }

  return { items, duplicates, invalid, limitReached };
}

export function chooseVideoFormat(formats, preferredResolution = '1080') {
  const heights = [...new Set((Array.isArray(formats) ? formats : [])
    .map(item => Number(item && item.height))
    .filter(height => Number.isInteger(height) && height > 0 && height <= 4320))]
    .sort((a, b) => b - a);

  if (!heights.length) return null;

  const preferred = Number(preferredResolution);
  const eligible = Number.isFinite(preferred) && preferred > 0
    ? heights.filter(height => height <= preferred)
    : [];
  const height = eligible.length ? eligible[0] : heights[0];

  return { resolution: String(height), fps: null };
}
