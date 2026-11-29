import { afterEach, describe, expect, it, vi } from 'vitest';
import { deliverDownload } from './download.js';

afterEach(() => {
  vi.restoreAllMocks();
  delete window.sonicDesktop;
});

describe('download delivery adapter', () => {
  it('uses a browser attachment link by default', async () => {
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
    await expect(deliverDownload('/download/123e4567-e89b-12d3-a456-426614174000', 'clip.mp4', 'http://127.0.0.1:4000'))
      .resolves.toEqual({ deliveryMode: 'browser' });
    expect(click).toHaveBeenCalledOnce();
  });

  it('uses the desktop native save bridge when the host provides one', async () => {
    const desktopDownload = vi.fn().mockResolvedValue({
      deliveryMode: 'desktop',
      savedPath: '/home/user/Downloads/clip.mp4'
    });
    window.sonicDesktop = { download: desktopDownload };
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
    await expect(deliverDownload('/download/123e4567-e89b-12d3-a456-426614174000', 'clip.mp4', 'http://127.0.0.1:4000'))
      .resolves.toEqual({ deliveryMode: 'desktop', savedPath: '/home/user/Downloads/clip.mp4' });
    expect(desktopDownload).toHaveBeenCalledWith({
      url: 'http://127.0.0.1:4000/download/123e4567-e89b-12d3-a456-426614174000',
      filename: 'clip.mp4'
    });
    expect(click).not.toHaveBeenCalled();
  });

  it('reports a cancelled desktop save as an abort', async () => {
    window.sonicDesktop = { download: vi.fn().mockResolvedValue({ cancelled: true }) };
    await expect(deliverDownload('/download/123e4567-e89b-12d3-a456-426614174000', 'clip.mp4', 'http://127.0.0.1:4000'))
      .rejects.toMatchObject({ name: 'AbortError' });
  });

  it('rejects external origins, unrelated same-origin paths, and modified tickets', async () => {
    await expect(deliverDownload('https://example.com/file', 'file.mp4', 'http://127.0.0.1:4000'))
      .rejects.toThrow(/invalid download location/i);
    await expect(deliverDownload('/admin', 'file.mp4', 'http://127.0.0.1:4000'))
      .rejects.toThrow(/invalid download location/i);
    await expect(deliverDownload('/download/123e4567-e89b-12d3-a456-426614174000?next=https://example.com', 'file.mp4', 'http://127.0.0.1:4000'))
      .rejects.toThrow(/invalid download location/i);
  });
});
