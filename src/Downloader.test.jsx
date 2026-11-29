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
  const reader = {
    read: vi.fn().mockResolvedValue({ done: false, value: bytes }),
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
    fireEvent.change(screen.getByLabelText('SOUNDCLOUD TRACK URL'), {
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
        body: JSON.stringify({ url: 'https://soundcloud.com/demo/demo-track' })
      })
    );
    await waitFor(() => expect(openedUrls).toEqual([
      'http://127.0.0.1:4000/download/audio-ticket'
    ]));
  });

  it('does not enable downloads when the uploader has not made the original file available', async () => {
    axios.post.mockResolvedValueOnce({
      data: {
        title: 'Stream-only track',
        artist: 'Demo artist',
        downloadAvailable: false,
        originalFormat: null
      }
    });
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);

    render(<Downloader />);
    fireEvent.click(screen.getByRole('tab', { name: /music/i }));
    fireEvent.change(screen.getByLabelText('SOUNDCLOUD TRACK URL'), {
      target: { value: 'https://soundcloud.com/demo/stream-only-track' }
    });
    fireEvent.click(screen.getByRole('button', { name: /scan track/i }));

    expect(await screen.findByText('Stream-only track')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /download original/i })).toBeDisabled();
    expect(screen.getByText(/stream-only/i)).toBeInTheDocument();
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
    fireEvent.change(screen.getByLabelText('SOUNDCLOUD TRACK URL'), {
      target: { value: 'https://soundcloud.com/demo/downloadable-track' }
    });
    fireEvent.click(screen.getByRole('button', { name: /scan track/i }));
    expect(await screen.findByText('Downloadable track')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /download original/i }));

    expect(await screen.findByText(/soundcloud did not provide an original downloadable file/i)).toBeInTheDocument();
    expect(openedUrls).toHaveLength(0);
  });
});
