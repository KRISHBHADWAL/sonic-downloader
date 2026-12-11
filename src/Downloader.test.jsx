import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import axios from 'axios';
import Downloader from './Downloader.jsx';

vi.mock('axios', () => ({
  default: { post: vi.fn() }
}));

function eventStreamResponse(events) {
  const payload = events.join('\n\n') + '\n\n';
  const bytes = new TextEncoder().encode(payload);
  let sent = false;
  const reader = {
    read: vi.fn().mockImplementation(async () => {
      if (sent) return { done: true, value: undefined };
      sent = true;
      return { done: false, value: bytes };
    }),
    cancel: vi.fn().mockResolvedValue(undefined),
    releaseLock: vi.fn()
  };

  return {
    ok: true,
    body: {
      getReader: () => reader
    }
  };
}

function captureBrowserDownloads() {
  const openedUrls = [];
  const clickSpy = vi.spyOn(HTMLAnchorElement.prototype, 'click')
    .mockImplementation(function () {
      openedUrls.push(this.href);
    });
  return { openedUrls, clickSpy };
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.clearAllMocks();
  localStorage.clear();
  delete window.sonicDesktop;
});

describe('source request lifecycle', () => {

  it('aborts stale metadata analysis when the source URL changes', async () => {
    let firstSignal;
    axios.post
      .mockImplementationOnce((_endpoint, _payload, config) => new Promise((_resolve, reject) => {
        firstSignal = config.signal;
        config.signal.addEventListener('abort', () => {
          reject(Object.assign(new Error('Request cancelled'), { name: 'CanceledError' }));
        }, { once: true });
      }))
      .mockResolvedValueOnce({
        data: { title: 'Fresh source result', formats: [{ height: 720 }] }
      });

    render(<Downloader />);
    const input = screen.getByLabelText('VIDEO SOURCE URL');
    fireEvent.change(input, { target: { value: 'https://www.youtube.com/watch?v=old123' } });
    fireEvent.click(screen.getByRole('button', { name: /analyse link/i }));
    await waitFor(() => expect(firstSignal).toBeDefined());

    fireEvent.change(input, { target: { value: 'https://www.youtube.com/watch?v=new123' } });
    expect(firstSignal.aborted).toBe(true);
    await waitFor(() => expect(screen.getByRole('button', { name: /analyse link/i })).toBeEnabled());

    fireEvent.click(screen.getByRole('button', { name: /analyse link/i }));
    expect(await screen.findByText('Fresh source result')).toBeInTheDocument();
    expect(screen.queryByText('old source result')).not.toBeInTheDocument();
  });

});

describe('video download journey', () => {
  it('loads video formats, streams progress, and opens the completed browser download', async () => {
    const { openedUrls } = captureBrowserDownloads();
    axios.post.mockResolvedValueOnce({
      data: {
        title: 'Demo video',
        formats: [
          { format_id: '720', height: 720, fps: 30, vcodec: 'avc1' },
          { format_id: '1080', height: 1080, fps: 60, vcodec: 'avc1' }
        ]
      }
    });
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(eventStreamResponse([
      'event: progress\ndata: {"percent":42,"stage":"Downloading video"}',
      'event: complete\ndata: {"downloadUrl":"/download/one-time-ticket","filename":"demo.mp4","expiresInSeconds":600}'
    ])));

    render(<Downloader />);
    fireEvent.change(screen.getByLabelText('VIDEO SOURCE URL'), {
      target: { value: 'https://www.youtube.com/watch?v=demo123' }
    });
    fireEvent.click(screen.getByRole('button', { name: /analyse link/i }));

    expect(await screen.findByText('Demo video')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /download video/i }));

    expect(await screen.findByText(/your file is ready/i)).toBeInTheDocument();
    expect(global.fetch).toHaveBeenCalledWith(
      'http://127.0.0.1:4000/download',
      expect.objectContaining({
        method: 'POST',
        headers: expect.objectContaining({ Accept: 'text/event-stream' }),
        body: JSON.stringify({ url: 'https://www.youtube.com/watch?v=demo123', resolution: '1080', fps: null })
      })
    );
    await waitFor(() => expect(openedUrls).toEqual([
      'http://127.0.0.1:4000/download/one-time-ticket'
    ]));
    expect(screen.getByText(/file ready — browser download started/i)).toBeInTheDocument();
  });
});

describe('SoundCloud music journey', () => {
  it('shows original-download availability and opens the browser download after completion', async () => {
    const { openedUrls } = captureBrowserDownloads();
    axios.post.mockResolvedValueOnce({
      data: {
        title: 'Demo track',
        artist: 'Demo artist',
        duration: 185,
        permalink: 'https://soundcloud.com/demo/demo-track',
        downloadAvailable: true,
        originalFormat: { ext: 'mp3', filesize: 1024 }
      }
    });
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(eventStreamResponse([
      'event: progress\ndata: {"percent":100,"stage":"Preparing original audio"}',
      'event: complete\ndata: {"downloadUrl":"/download/audio-ticket","filename":"demo.mp3","expiresInSeconds":600}'
    ])));

    render(<Downloader />);
    fireEvent.click(screen.getByRole('tab', { name: /music/i }));
    fireEvent.change(screen.getByLabelText('SOUNDCLOUD TRACK OR SET URL'), {
      target: { value: 'https://soundcloud.com/demo/demo-track' }
    });
    fireEvent.click(screen.getByRole('button', { name: /scan track/i }));

    expect(await screen.findByText('Demo track')).toBeInTheDocument();
    expect(screen.getByText(/original file ready/i)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /download original/i }));

    expect(await screen.findByText(/your file is ready/i)).toBeInTheDocument();
    expect(global.fetch).toHaveBeenCalledWith(
      'http://127.0.0.1:4000/music-download',
      expect.objectContaining({
        method: 'POST',
        headers: expect.objectContaining({ Accept: 'text/event-stream' }),
        body: JSON.stringify({ url: 'https://soundcloud.com/demo/demo-track', source: 'original', audioFormat: 'mp3' })
      })
    );
    await waitFor(() => expect(openedUrls).toEqual([
      'http://127.0.0.1:4000/download/audio-ticket'
    ]));
  });

  it('saves available public SoundCloud audio when the original file is not offered', async () => {
    const { openedUrls } = captureBrowserDownloads();
    axios.post.mockResolvedValueOnce({
      data: {
        title: 'Public stream track',
        artist: 'Demo artist',
        downloadAvailable: false,
        streamDownloadAvailable: true,
        premiumOnly: false,
        originalFormat: null
      }
    });
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(eventStreamResponse([
      'event: progress\ndata: {"percent":100,"stage":"Converting SoundCloud audio"}',
      'event: complete\ndata: {"downloadUrl":"/download/stream-ticket","filename":"public-track.mp3","expiresInSeconds":600}'
    ])));

    render(<Downloader />);
    fireEvent.click(screen.getByRole('tab', { name: /music/i }));
    fireEvent.change(screen.getByLabelText('SOUNDCLOUD TRACK OR SET URL'), {
      target: { value: 'https://soundcloud.com/demo/public-stream-track' }
    });
    fireEvent.click(screen.getByRole('button', { name: /scan track/i }));

    expect(await screen.findByText('Public stream track')).toBeInTheDocument();
    const downloadButton = screen.getByRole('button', { name: /download public audio/i });
    expect(downloadButton).toBeEnabled();
    fireEvent.click(downloadButton);

    expect(await screen.findByText(/your file is ready/i)).toBeInTheDocument();
    expect(global.fetch).toHaveBeenCalledWith(
      'http://127.0.0.1:4000/music-download',
      expect.objectContaining({
        method: 'POST',
        body: JSON.stringify({
          url: 'https://soundcloud.com/demo/public-stream-track',
          source: 'stream',
          audioFormat: 'mp3'
        })
      })
    );
    await waitFor(() => expect(openedUrls).toEqual(['http://127.0.0.1:4000/download/stream-ticket']));
  });

  it('keeps premium and restricted SoundCloud tracks unavailable', async () => {
    axios.post.mockResolvedValueOnce({
      data: {
        title: 'Premium-only track',
        artist: 'Demo artist',
        downloadAvailable: false,
        streamDownloadAvailable: false,
        premiumOnly: true,
        originalFormat: null
      }
    });
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);

    render(<Downloader />);
    fireEvent.click(screen.getByRole('tab', { name: /music/i }));
    fireEvent.change(screen.getByLabelText('SOUNDCLOUD TRACK OR SET URL'), {
      target: { value: 'https://soundcloud.com/demo/premium-only-track' }
    });
    fireEvent.click(screen.getByRole('button', { name: /scan track/i }));

    expect(await screen.findByText('Premium-only track')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /download public audio/i })).toBeDisabled();
    expect(screen.getAllByText(/premium, private, or restricted/i).length).toBeGreaterThan(0);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('shows server stream failures without opening a download link', async () => {
    const { openedUrls } = captureBrowserDownloads();
    axios.post.mockResolvedValueOnce({
      data: {
        title: 'Downloadable track',
        artist: 'Demo artist',
        downloadAvailable: true,
        originalFormat: { ext: 'mp3', filesize: 1024 }
      }
    });
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(eventStreamResponse([
      'event: failure\ndata: {"error":"SoundCloud did not provide an original downloadable file."}'
    ])));

    render(<Downloader />);
    fireEvent.click(screen.getByRole('tab', { name: /music/i }));
    fireEvent.change(screen.getByLabelText('SOUNDCLOUD TRACK OR SET URL'), {
      target: { value: 'https://soundcloud.com/demo/downloadable-track' }
    });
    fireEvent.click(screen.getByRole('button', { name: /scan track/i }));
    expect(await screen.findByText('Downloadable track')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /download original/i }));

    expect(await screen.findByText(/soundcloud did not provide an original downloadable file/i)).toBeInTheDocument();
    expect(openedUrls).toHaveLength(0);
  });
});

describe('download workspace', () => {

  it('disables queue cancellation while the native Save As dialog is open', async () => {
    let finishNativeSave;
    const desktopDownload = vi.fn().mockImplementation(() => new Promise(resolve => {
      finishNativeSave = resolve;
    }));
    window.sonicDesktop = {
      isDesktop: true,
      apiBaseUrl: 'http://127.0.0.1:4000',
      runtime: { ready: true, version: '2026.10.26', youtubeReady: true },
      getApiConfig: vi.fn().mockResolvedValue({ apiToken: 'queue-token' }),
      download: desktopDownload,
      listSavedDownloads: vi.fn().mockResolvedValue([]),
      notify: vi.fn().mockResolvedValue(true)
    };
    axios.post.mockResolvedValueOnce({
      data: { title: 'Native queued item', formats: [{ height: 720 }] }
    });
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(eventStreamResponse([
      'event: complete\ndata: {"downloadUrl":"/download/123e4567-e89b-12d3-a456-426614174009","filename":"native-queue.mp4","expiresInSeconds":600}'
    ])));

    render(<Downloader />);
    await waitFor(() => expect(window.sonicDesktop.getApiConfig).toHaveBeenCalledOnce());
    fireEvent.change(screen.getByLabelText(/paste multiple url/i), {
      target: { value: 'https://www.youtube.com/watch?v=nativequeue123' }
    });
    fireEvent.click(screen.getByRole('button', { name: /add to queue/i }));
    await waitFor(() => expect(screen.getByRole('button', { name: /start queue/i })).toBeEnabled());
    fireEvent.click(screen.getByRole('button', { name: /start queue/i }));

    await waitFor(() => expect(desktopDownload).toHaveBeenCalledOnce());
    expect(screen.getByRole('button', { name: /native save in progress/i })).toBeDisabled();
    expect(screen.getByText(/sonic is saving the prepared file/i)).toBeInTheDocument();

    finishNativeSave({
      cancelled: true
    });
    expect(await screen.findByText('CANCELLED')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /start queue/i })).toBeDisabled();
  });


  it('adds a deduplicated batch of URLs to the queue', async () => {
    render(<Downloader />);
    fireEvent.change(screen.getByLabelText(/paste multiple url/i), {
      target: { value: 'https://www.youtube.com/watch?v=first123\nhttps://www.youtube.com/watch?v=second123\nhttps://www.youtube.com/watch?v=first123' }
    });
    fireEvent.click(screen.getByRole('button', { name: /add to queue/i }));
    expect(await screen.findByText('2 item(s) added.')).toBeInTheDocument();
    expect(document.querySelectorAll('.queue-item')).toHaveLength(2);
  });

  it('imports a playlist and queues only the selected entries', async () => {
    axios.post.mockResolvedValueOnce({
      data: {
        mode: 'video',
        title: 'Weekend playlist',
        truncated: false,
        entries: [
          { url: 'https://www.youtube.com/watch?v=first123', title: 'First video', duration: 90 },
          { url: 'https://www.youtube.com/watch?v=second123', title: 'Second video', duration: 120 }
        ]
      }
    });
    render(<Downloader />);
    fireEvent.change(screen.getByLabelText('VIDEO SOURCE URL'), {
      target: { value: 'https://www.youtube.com/playlist?list=PL123456' }
    });
    fireEvent.click(screen.getByRole('button', { name: /scan youtube playlist/i }));
    expect(await screen.findByText('Weekend playlist')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('checkbox', { name: /first video/i }));
    fireEvent.click(screen.getByRole('button', { name: /add selected to queue/i }));
    expect(await screen.findByText('1 item(s) added.')).toBeInTheDocument();
    expect(document.querySelectorAll('.queue-item')).toHaveLength(1);
    expect(screen.getAllByText('https://www.youtube.com/watch?v=second123').length).toBeGreaterThan(0);
  });



  it('does not render non-HTTPS or credential-bearing video thumbnails', async () => {
    axios.post.mockResolvedValueOnce({
      data: {
        title: 'Video without a safe thumbnail',
        thumbnail: 'javascript:alert(1)',
        formats: [{ height: 720 }]
      }
    });

    render(<Downloader />);
    fireEvent.change(screen.getByLabelText('VIDEO SOURCE URL'), {
      target: { value: 'https://www.youtube.com/watch?v=safe123' }
    });
    fireEvent.click(screen.getByRole('button', { name: /analyse link/i }));

    expect(await screen.findByText('Video without a safe thumbnail')).toBeInTheDocument();
    expect(document.querySelector('.video-preview-thumbnail')).toBeNull();
  });

  it('sends a browser notification after a direct download only when notifications are enabled', async () => {
    const { openedUrls } = captureBrowserDownloads();
    const notification = vi.fn();
    class MockNotification {
      static permission = 'granted';
      constructor(title, options) {
        notification({ title, ...options });
      }
    }
    vi.stubGlobal('Notification', MockNotification);
    localStorage.setItem('sonic.preferences.v1', JSON.stringify({
      notifications: true,
      defaultResolution: '1080',
      outputType: 'video',
      audioFormat: 'mp3',
      containerFormat: 'auto',
      includeSubtitles: false,
      subtitleLanguage: 'en'
    }));
    axios.post.mockResolvedValueOnce({
      data: { title: 'Notification demo', formats: [{ height: 720 }] }
    });
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(eventStreamResponse([
      'event: complete\ndata: {"downloadUrl":"/download/notify-ticket","filename":"notify-demo.mp4","expiresInSeconds":600}'
    ])));

    render(<Downloader />);
    fireEvent.change(screen.getByLabelText('VIDEO SOURCE URL'), {
      target: { value: 'https://www.youtube.com/watch?v=notify123' }
    });
    fireEvent.click(screen.getByRole('button', { name: /analyse link/i }));
    expect(await screen.findByText('Notification demo')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /download video/i }));

    expect(await screen.findByText(/your file is ready/i)).toBeInTheDocument();
    await waitFor(() => expect(notification).toHaveBeenCalledWith({
      title: 'SONIC — The Ultimate Manager',
      body: 'Your download is ready: notify-demo.mp4'
    }));
    expect(openedUrls).toEqual(['http://127.0.0.1:4000/download/notify-ticket']);
  });

  it('supports direct audio-only downloads using the selected audio format', async () => {
    const { openedUrls } = captureBrowserDownloads();
    axios.post.mockResolvedValueOnce({
      data: { title: 'Audio source', formats: [], subtitleLanguages: [] }
    });
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(eventStreamResponse([
      'event: complete\ndata: {"downloadUrl":"/download/audio-only-ticket","filename":"audio-source.m4a","expiresInSeconds":600}'
    ])));

    render(<Downloader />);
    fireEvent.click(screen.getByText(/settings & desktop options/i));
    fireEvent.change(screen.getByLabelText('VIDEO SOURCE OUTPUT'), { target: { value: 'audio' } });
    fireEvent.change(screen.getByLabelText('VIDEO SOURCE URL'), {
      target: { value: 'https://www.youtube.com/watch?v=audio123' }
    });
    fireEvent.click(screen.getByRole('button', { name: /analyse link/i }));
    expect(await screen.findByText(/audio-only extraction is ready/i)).toBeInTheDocument();


    fireEvent.change(screen.getByLabelText('AUDIO EXTRACTION FORMAT'), { target: { value: 'm4a' } });
    fireEvent.click(screen.getByRole('button', { name: /download audio/i }));

    expect(await screen.findByText(/your file is ready/i)).toBeInTheDocument();
    expect(global.fetch).toHaveBeenCalledWith(
      'http://127.0.0.1:4000/download',
      expect.objectContaining({
        body: JSON.stringify({ url: 'https://www.youtube.com/watch?v=audio123', mediaType: 'audio', audioFormat: 'm4a' })
      })
    );
    await waitFor(() => expect(openedUrls).toEqual(['http://127.0.0.1:4000/download/audio-only-ticket']));
  });

  it('adds subtitle and container preferences only when explicitly enabled', async () => {
    const { openedUrls } = captureBrowserDownloads();
    axios.post.mockResolvedValueOnce({
      data: {
        title: 'Captioned video',
        formats: [{ height: 720, fps: 30 }],
        subtitleLanguages: ['en', 'fr']
      }
    });
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(eventStreamResponse([
      'event: complete\ndata: {"downloadUrl":"/download/subtitle-ticket","filename":"captioned.mkv","expiresInSeconds":600}'
    ])));

    render(<Downloader />);
    fireEvent.click(screen.getByText(/settings & desktop options/i));
    fireEvent.change(screen.getByLabelText('VIDEO SOURCE URL'), {
      target: { value: 'https://www.youtube.com/watch?v=captions123' }
    });
    fireEvent.click(screen.getByRole('button', { name: /analyse link/i }));
    expect(await screen.findByText('Captioned video')).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText('VIDEO CONTAINER'), { target: { value: 'mkv' } });
    fireEvent.click(screen.getByLabelText(/embed available subtitles/i));
    fireEvent.change(screen.getByLabelText('SUBTITLE LANGUAGE'), { target: { value: 'fr' } });
    fireEvent.click(screen.getByRole('button', { name: /download video/i }));

    expect(await screen.findByText(/your file is ready/i)).toBeInTheDocument();
    expect(global.fetch).toHaveBeenCalledWith(
      'http://127.0.0.1:4000/download',
      expect.objectContaining({
        body: JSON.stringify({
          url: 'https://www.youtube.com/watch?v=captions123',
          resolution: '720',
          fps: null,
          containerFormat: 'mkv',
          includeSubtitles: true,
          subtitleLanguage: 'fr'
        })
      })
    );
    await waitFor(() => expect(openedUrls).toEqual(['http://127.0.0.1:4000/download/subtitle-ticket']));
  });


  it('uses the native clipboard bridge for desktop paste actions', async () => {
    const readClipboard = vi.fn().mockResolvedValue('https://www.youtube.com/watch?v=clipboard123');
    const getApiConfig = vi.fn().mockResolvedValue({
      apiBaseUrl: 'http://127.0.0.1:4000',
      apiToken: 'test-desktop-token'
    });
    window.sonicDesktop = {
      isDesktop: true,
      apiBaseUrl: 'http://127.0.0.1:4000',
      getApiConfig,
      readClipboard,
      runtime: { ready: true, version: '2026.11.1', pythonVersion: '3.12.1', youtubeReady: true },
      listSavedDownloads: vi.fn().mockResolvedValue([])
    };

    render(<Downloader />);
    await waitFor(() => expect(getApiConfig).toHaveBeenCalledOnce());
    fireEvent.click(screen.getByRole('button', { name: /paste clipboard/i }));
    await waitFor(() => expect(screen.getByLabelText(/paste multiple url/i))
      .toHaveValue('https://www.youtube.com/watch?v=clipboard123'));
    expect(readClipboard).toHaveBeenCalledOnce();
  });

  it('uses the native desktop save dialog and shows the saved file in the local library', async () => {
    const clickSpy = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
    const savedDownload = {
      id: 'saved-native-1',
      filename: 'desktop-demo.mp4',
      savedAt: '2026-11-29T00:00:00.000Z',
      size: 1048576,
      exists: true
    };
    const desktopDownload = vi.fn().mockResolvedValue({ cancelled: false, savedDownload });
    const showSavedDownload = vi.fn().mockResolvedValue(true);
    const getApiConfig = vi.fn().mockResolvedValue({
      apiBaseUrl: 'http://127.0.0.1:4000',
      apiToken: 'test-desktop-token'
    });
    window.sonicDesktop = {
      isDesktop: true,
      apiBaseUrl: 'http://127.0.0.1:4000',
      getApiConfig,
      runtime: { ready: true, version: '2026.11.1', message: '' },
      download: desktopDownload,
      listSavedDownloads: vi.fn().mockResolvedValue([]),
      showSavedDownload,
      notify: vi.fn().mockResolvedValue(true)
    };

    axios.post.mockResolvedValueOnce({
      data: { title: 'Desktop demo', formats: [{ height: 1080, fps: 30 }] }
    });
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(eventStreamResponse([
      'event: complete\ndata: {"downloadUrl":"/download/native-ticket","filename":"desktop-demo.mp4","expiresInSeconds":600}'
    ])));

    render(<Downloader />);
    await waitFor(() => expect(getApiConfig).toHaveBeenCalledOnce());
    fireEvent.change(screen.getByLabelText('VIDEO SOURCE URL'), {
      target: { value: 'https://www.youtube.com/watch?v=desktop123' }
    });
    fireEvent.click(screen.getByRole('button', { name: /analyse link/i }));
    expect(await screen.findByText('Desktop demo')).toBeInTheDocument();
    await waitFor(() => expect(getApiConfig).toHaveBeenCalledOnce());
    fireEvent.click(screen.getByRole('button', { name: /download video/i }));

    expect(await screen.findByText(/file was saved to the location you selected/i)).toBeInTheDocument();
    expect(desktopDownload).toHaveBeenCalledWith({
      url: 'http://127.0.0.1:4000/download/native-ticket',
      filename: 'desktop-demo.mp4'
    });
    expect(axios.post).toHaveBeenCalledWith(
      'http://127.0.0.1:4000/video-info',
      { url: 'https://www.youtube.com/watch?v=desktop123' },
      expect.objectContaining({
        headers: expect.objectContaining({ 'X-Sonic-API-Token': 'test-desktop-token' })
      })
    );
    expect(clickSpy).not.toHaveBeenCalled();
    expect(window.sonicDesktop.notify).not.toHaveBeenCalled();
    expect(await screen.findByText('Saved on this computer')).toBeInTheDocument();
    expect(screen.getAllByText('desktop-demo.mp4').length).toBeGreaterThan(0);

    fireEvent.click(screen.getByRole('button', { name: /show in folder/i }));
    await waitFor(() => expect(showSavedDownload).toHaveBeenCalledWith('saved-native-1'));
  });

  it('warns when YouTube EJS or a supported JavaScript runtime is unavailable', async () => {
    window.sonicDesktop = {
      isDesktop: true,
      apiBaseUrl: 'http://127.0.0.1:4000',
      getApiConfig: vi.fn().mockResolvedValue({
        apiBaseUrl: 'http://127.0.0.1:4000',
        apiToken: 'test-desktop-token'
      }),
      runtime: {
        ready: true,
        version: '2026.10.26',
        pythonVersion: '3.12.1',
        youtubeReady: false,
        youtubeMessage: 'Install Deno 2.3 or newer for full YouTube support.'
      },
      listSavedDownloads: vi.fn().mockResolvedValue([])
    };

    render(<Downloader />);
    expect(await screen.findByText(/youtube support may be limited/i)).toBeInTheDocument();
    expect(screen.getByText(/install deno 2.3 or newer/i)).toBeInTheDocument();
    expect(screen.getByText(/python 3.12.1/i)).toBeInTheDocument();
  });

  it('shows desktop setup guidance and lets the user re-check the media runtime', async () => {
    const checkRuntime = vi.fn().mockResolvedValue({
      ready: true,
      version: '2026.11.1',
      pythonVersion: '3.12.1',
      youtubeReady: true,
      youtubeMessage: ''
    });
    const getApiConfig = vi.fn().mockResolvedValue({
      apiBaseUrl: 'http://127.0.0.1:4000',
      apiToken: 'test-desktop-token'
    });
    window.sonicDesktop = {
      isDesktop: true,
      apiBaseUrl: 'http://127.0.0.1:4000',
      getApiConfig,
      runtime: { ready: false, message: 'Install Python and yt-dlp.' },
      listSavedDownloads: vi.fn().mockResolvedValue([]),
      checkRuntime
    };

    render(<Downloader />);
    await waitFor(() => expect(getApiConfig).toHaveBeenCalledOnce());
    expect(screen.getByText(/desktop media engine not ready/i)).toBeInTheDocument();
    expect(screen.getByText(/install python and yt-dlp/i)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /analyse link/i })).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: /check again/i }));

    expect(await screen.findByText(/desktop media engine ready/i)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /analyse link/i })).toBeEnabled();
    expect(checkRuntime).toHaveBeenCalledOnce();
  });


  it('pauses after the current item and resumes the remaining queue', async () => {
    const { openedUrls } = captureBrowserDownloads();
    axios.post
      .mockResolvedValueOnce({ data: { title: 'First queued item', formats: [{ height: 720 }] } })
      .mockResolvedValueOnce({ data: { title: 'Second queued item', formats: [{ height: 1080 }] } });

    let finishFirstFetch;
    const fetchMock = vi.fn()
      .mockImplementationOnce(() => new Promise(resolve => { finishFirstFetch = resolve; }))
      .mockResolvedValueOnce(eventStreamResponse([
        'event: complete\ndata: {"downloadUrl":"/download/second-queue-ticket","filename":"second.mp4","expiresInSeconds":600}'
      ]));
    vi.stubGlobal('fetch', fetchMock);

    render(<Downloader />);
    fireEvent.change(screen.getByLabelText(/paste multiple url/i), {
      target: {
        value: 'https://www.youtube.com/watch?v=firstqueued\nhttps://www.youtube.com/watch?v=secondqueued'
      }
    });
    fireEvent.click(screen.getByRole('button', { name: /add to queue/i }));
    fireEvent.click(screen.getByRole('button', { name: /start queue/i }));

    await waitFor(() => expect(fetchMock).toHaveBeenCalledOnce());
    fireEvent.click(screen.getByRole('button', { name: /pause after current/i }));
    finishFirstFetch(eventStreamResponse([
      'event: complete\ndata: {"downloadUrl":"/download/first-queue-ticket","filename":"first.mp4","expiresInSeconds":600}'
    ]));

    await waitFor(() => expect(screen.getAllByText('COMPLETED')).toHaveLength(1));
    expect(screen.getByRole('button', { name: /resume queue/i })).toBeEnabled();
    expect(screen.getAllByText('QUEUED')).toHaveLength(1);
    expect(fetchMock).toHaveBeenCalledOnce();

    fireEvent.click(screen.getByRole('button', { name: /resume queue/i }));
    await waitFor(() => expect(screen.getAllByText('COMPLETED')).toHaveLength(2));
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(openedUrls).toHaveLength(2);
  });

  it('processes queued video items with the saved default quality and records history', async () => {
    const { openedUrls } = captureBrowserDownloads();
    axios.post.mockResolvedValueOnce({
      data: { title: 'Queued demo', formats: [{ height: 720 }, { height: 1080 }] }
    });
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(eventStreamResponse([
      'event: complete\ndata: {"downloadUrl":"/download/queue-ticket","filename":"queued-demo.mp4","expiresInSeconds":600}'
    ])));
    render(<Downloader />);
    fireEvent.change(screen.getByLabelText(/paste multiple url/i), {
      target: { value: 'https://www.youtube.com/watch?v=queued123' }
    });
    fireEvent.click(screen.getByRole('button', { name: /add to queue/i }));
    fireEvent.click(screen.getByRole('button', { name: /start queue/i }));

    expect(await screen.findByText('COMPLETED')).toBeInTheDocument();
    expect(axios.post).toHaveBeenCalledWith(
      'http://127.0.0.1:4000/video-info',
      { url: 'https://www.youtube.com/watch?v=queued123' },
      expect.objectContaining({ timeout: 120000, signal: expect.anything() })
    );
    expect(global.fetch).toHaveBeenCalledWith(
      'http://127.0.0.1:4000/download',
      expect.objectContaining({
        body: JSON.stringify({ url: 'https://www.youtube.com/watch?v=queued123', resolution: '1080', fps: null })
      })
    );
    await waitFor(() => expect(openedUrls).toEqual(['http://127.0.0.1:4000/download/queue-ticket']));
    expect((await screen.findAllByText('Queued demo')).length).toBeGreaterThan(0);
    expect(screen.getAllByText(/queued-demo[.]mp4/).length).toBeGreaterThan(0);
  });
});

describe('native desktop file library', () => {
  function installDesktopBridge(deleteSavedDownload, items = [{
    id: 'saved-file-1',
    filename: 'video.mp4',
    savedAt: '2026-11-29T00:00:00.000Z',
    size: 1024,
    exists: true
  }]) {
    const bridge = {
      isDesktop: true,
      runtime: { ready: true, version: '2026.10.26', youtubeReady: true },
      apiBaseUrl: 'http://127.0.0.1:40000',
      getApiConfig: vi.fn().mockResolvedValue({ apiToken: 'test-token' }),
      listSavedDownloads: vi.fn().mockResolvedValue(items),
      showSavedDownload: vi.fn().mockResolvedValue(true),
      deleteSavedDownload
    };
    window.sonicDesktop = bridge;
    return bridge;
  }


  it('searches and sorts the local file library', async () => {
    installDesktopBridge(vi.fn(), [
      {
        id: 'saved-z',
        filename: 'zebra.mp4',
        savedAt: '2026-11-29T00:00:00.000Z',
        size: 100,
        exists: true
      },
      {
        id: 'saved-a',
        filename: 'alpha.mp4',
        savedAt: '2026-11-25T00:00:00.000Z',
        size: 300,
        exists: true
      }
    ]);

    render(<Downloader />);
    await screen.findByText('zebra.mp4');
    const names = () => Array.from(
      document.querySelectorAll('.desktop-library .history-item strong')
    ).map(node => node.textContent);

    expect(names()).toEqual(['zebra.mp4', 'alpha.mp4']);
    fireEvent.change(screen.getByLabelText('Sort saved files'), { target: { value: 'size' } });
    await waitFor(() => expect(names()).toEqual(['alpha.mp4', 'zebra.mp4']));

    fireEvent.change(screen.getByLabelText('Search saved files'), { target: { value: 'zebra' } });
    await waitFor(() => expect(names()).toEqual(['zebra.mp4']));
    expect(screen.queryByText('alpha.mp4')).toBeNull();
  });

  it('removes a saved file from the desktop library after confirmed native deletion', async () => {
    const bridge = installDesktopBridge(vi.fn().mockResolvedValue({
      removed: true,
      fileMissing: false
    }));
    render(<Downloader />);

    expect(await screen.findByText('video.mp4')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /delete file/i }));

    expect(await screen.findByText(/deleted the saved file/i)).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByText('video.mp4')).toBeNull());
    expect(bridge.deleteSavedDownload).toHaveBeenCalledWith('saved-file-1');
  });

  it('keeps the library entry when the native deletion dialog is cancelled', async () => {
    const bridge = installDesktopBridge(vi.fn().mockResolvedValue({ cancelled: true }));
    render(<Downloader />);

    expect(await screen.findByText('video.mp4')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /delete file/i }));

    await waitFor(() => expect(bridge.deleteSavedDownload).toHaveBeenCalledWith('saved-file-1'));
    expect(screen.getByText('video.mp4')).toBeInTheDocument();
  });
});
