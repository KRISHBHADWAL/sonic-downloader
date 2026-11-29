import { afterEach, describe, expect, it } from 'vitest';
import {
  MAX_QUEUE_ITEMS,
  chooseVideoFormat,
  createQueueItems,
  parseUrlList,
  readStorage,
  normalizePreferences,
  STORAGE_KEYS,
  writeStorage
} from './workspace.js';

afterEach(() => localStorage.clear());

describe('URL batch parsing', () => {
  it('accepts one HTTP(S) URL per line and preserves punctuation in query strings', () => {
    expect(parseUrlList('https://youtube.com/watch?v=one&tags=a,b;c\nhttps://soundcloud.com/a/b').urls)
      .toEqual([
        'https://youtube.com/watch?v=one&tags=a,b;c',
        'https://soundcloud.com/a/b'
      ]);
  });

  it('rejects non-web, malformed, credential-bearing, custom-port, and oversized entries', () => {
    const result = parseUrlList(
      'file:///etc/passwd\nnot-a-url\nhttps://user:pass@youtube.com/watch?v=x\nhttps://youtube.com:8443/watch?v=x\n' +
      'https://youtube.com/' + 'x'.repeat(2050) + '\nhttps://youtube.com/watch?v=one#section'
    );
    expect(result.invalid).toHaveLength(5);
    expect(result.urls).toEqual(['https://youtube.com/watch?v=one']);
  });

  it('removes duplicate URLs within a pasted batch', () => {
    expect(parseUrlList('https://youtube.com/watch?v=one\nhttps://youtube.com/watch?v=one').urls)
      .toHaveLength(1);
  });
});

describe('queue items', () => {
  it('creates queued items with mode and retry metadata', () => {
    const result = createQueueItems(['https://youtube.com/watch?v=one'], 'video', [], 1000);
    expect(result.items).toHaveLength(1);
    expect(result.items[0]).toMatchObject({
      url: 'https://youtube.com/watch?v=one',
      mode: 'video',
      status: 'queued',
      addedAt: new Date(1000).toISOString(),
      attempts: 0,
      error: ''
    });
  });

  it('does not add URLs already queued but permits completed URLs to be queued again', () => {
    const result = createQueueItems([
      'https://youtube.com/watch?v=one',
      'https://youtube.com/watch?v=two',
      'https://youtube.com/watch?v=three'
    ], 'video', [
      { url: 'https://youtube.com/watch?v=one', status: 'queued' },
      { url: 'https://youtube.com/watch?v=two', status: 'completed' }
    ]);
    expect(result.items.map(item => item.url)).toEqual([
      'https://youtube.com/watch?v=two',
      'https://youtube.com/watch?v=three'
    ]);
    expect(result.duplicates).toBe(1);
  });

  it('caps total queue storage and rejects unsupported modes', () => {
    const existing = Array.from({ length: MAX_QUEUE_ITEMS }, (_, i) => ({
      url: 'https://youtube.com/watch?v=' + i,
      status: 'completed'
    }));
    const result = createQueueItems(['https://youtube.com/watch?v=extra'], 'video', existing);
    expect(result.items).toHaveLength(0);
    expect(result.limitReached).toBe(1);
    expect(createQueueItems(['https://youtube.com/watch?v=one'], 'other').invalid).toBe(1);
  });

  it('rejects URL entries with credentials or non-HTTP protocols', () => {
    const result = createQueueItems([
      'file:///etc/passwd',
      'https://user:pass@youtube.com/watch?v=one'
    ], 'video');
    expect(result.items).toHaveLength(0);
    expect(result.invalid).toBe(2);
  });
});

describe('preferred video quality', () => {
  it('selects the best available height at or below the preference', () => {
    expect(chooseVideoFormat([{ height: 720 }, { height: 2160 }, { height: 1080 }], '1080'))
      .toEqual({ resolution: '1080', fps: null });
  });

  it('falls back to the best available quality when all formats exceed the preference', () => {
    expect(chooseVideoFormat([{ height: 1440 }, { height: 2160 }], '720'))
      .toEqual({ resolution: '2160', fps: null });
  });

  it('ignores invalid format heights', () => {
    expect(chooseVideoFormat([{ height: 0 }, { height: 'bad' }, {}], '1080')).toBeNull();
  });
});


  it('normalizes stored preferences and ignores unsupported values', () => {
    expect(normalizePreferences({
      defaultResolution: '99999',
      notifications: 'yes',
      outputType: 'shell',
      audioFormat: 'wav',
      containerFormat: 'exe',
      includeSubtitles: 1,
      subtitleLanguage: '--exec'
    })).toEqual({
      defaultResolution: '1080',
      notifications: false,
      outputType: 'video',
      audioFormat: 'mp3',
      containerFormat: 'auto',
      includeSubtitles: false,
      subtitleLanguage: 'en'
    });
  });
\ndescribe('local persistence', () => {
  it('round-trips user preferences and safely falls back for malformed values', () => {
    expect(writeStorage(STORAGE_KEYS.preferences, { defaultResolution: '720' })).toBe(true);
    expect(readStorage(STORAGE_KEYS.preferences, {})).toEqual({ defaultResolution: '720' });
    localStorage.setItem(STORAGE_KEYS.queue, '{invalid');
    expect(readStorage(STORAGE_KEYS.queue, [])).toEqual([]);
  });
});
