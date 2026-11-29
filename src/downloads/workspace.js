export const STORAGE_KEYS = { queue: 'sonic.downloadQueue.v1', history: 'sonic.downloadHistory.v1', preferences: 'sonic.preferences.v1' };
export const DEFAULT_PREFERENCES = { defaultResolution: '1080', notifications: false, outputType: 'video', audioFormat: 'mp3', containerFormat: 'auto', includeSubtitles: false, subtitleLanguage: 'en' };
export function readStorage(key, fallback) {
  try { if (typeof localStorage === 'undefined') return fallback; const value = localStorage.getItem(key); return value === null ? fallback : JSON.parse(value); }
  catch { return fallback; }
}
export function writeStorage(key, value) {
  try { if (typeof localStorage === 'undefined') return false; localStorage.setItem(key, JSON.stringify(value)); return true; }
  catch { return false; }
}
export function parseUrlList(input) {
  const urls = []; const invalid = []; const seen = new Set();
  for (const candidate of String(input || '').split(/[\r\n,;]+/)) {
    const raw = candidate.trim(); if (!raw) continue;
    let parsed; try { parsed = new URL(raw); } catch { invalid.push(raw); continue; }
    if (!['http:', 'https:'].includes(parsed.protocol) ||
        !parsed.hostname ||
        raw.length > 2048 ||
        parsed.username ||
        parsed.password ||
        parsed.port) { invalid.push(raw); continue; }
    parsed.hash = ''; const normalized = parsed.toString();
    if (seen.has(normalized)) continue; seen.add(normalized); urls.push(normalized);
  }
  return { urls, invalid };
}
export function createQueueItems(urls, mode, existing = [], now = Date.now()) {
  const existingUrls = new Set(existing
    .filter(item => item && ['queued', 'downloading'].includes(item.status))
    .map(item => item.url));
  const seen = new Set(); const items = []; let duplicates = 0;
  for (const url of urls) {
    if (existingUrls.has(url) || seen.has(url)) { duplicates += 1; continue; }
    seen.add(url);
    const randomPart = Math.random().toString(36).slice(2, 9);
    items.push({ id: String(now) + '-' + items.length + '-' + randomPart, url, mode, status: 'queued', addedAt: new Date(now).toISOString(), attempts: 0, error: '' });
  }
  return { items, duplicates };
}
export function chooseVideoFormat(formats, preferredResolution = '1080') {
  const heights = [...new Set((Array.isArray(formats) ? formats : []).map(item => Number(item && item.height)).filter(height => Number.isInteger(height) && height > 0 && height <= 4320))].sort((a, b) => b - a);
  if (!heights.length) return null;
  const preferred = Number(preferredResolution);
  const eligible = Number.isFinite(preferred) && preferred > 0 ? heights.filter(height => height <= preferred) : [];
  const height = eligible.length ? eligible[0] : heights[0];
  return { resolution: String(height), fps: null };
}
