import { afterEach, describe, expect, it, vi } from 'vitest';
import { deliverDownload } from './download.js';

afterEach(() => { vi.restoreAllMocks(); delete window.sonicDesktop; });

describe('download delivery adapter', () => {
  it('uses a browser attachment link by default', async () => {
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
    await deliverDownload('/download/ticket', 'clip.mp4', 'http://127.0.0.1:4000');
    expect(click).toHaveBeenCalledOnce();
  });
  it('uses the optional desktop bridge when the host provides one', async () => {
    const desktopDownload = vi.fn().mockResolvedValue(undefined);
    window.sonicDesktop = { download: desktopDownload };
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
    await deliverDownload('/download/ticket', 'clip.mp4', 'http://127.0.0.1:4000');
    expect(desktopDownload).toHaveBeenCalledWith({ url: 'http://127.0.0.1:4000/download/ticket', filename: 'clip.mp4' });
    expect(click).not.toHaveBeenCalled();
  });
  it('reports a native save-dialog cancellation without treating it as a completed hand-off', async () => {
    window.sonicDesktop = { download: vi.fn().mockResolvedValue({ cancelled: true }) };
    await expect(deliverDownload('/download/ticket', 'clip.mp4', 'http://127.0.0.1:4000'))
      .rejects.toMatchObject({ code: 'DOWNLOAD_CANCELLED' });
  });

  it('rejects download links outside the configured API origin', async () => {
    await expect(deliverDownload('https://example.com/file', 'file.mp4', 'http://127.0.0.1:4000')).rejects.toThrow(/invalid download location/i);
  });
});
