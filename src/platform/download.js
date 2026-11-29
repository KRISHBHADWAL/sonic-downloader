const DOWNLOAD_TICKET_PATH = /^\/download\/[0-9a-f-]{36}$/i;

export async function deliverDownload(downloadUrl, filename, apiBaseUrl) {
  const base = new URL(apiBaseUrl);
  const target = new URL(downloadUrl, base);

  if (target.origin !== base.origin ||
      !DOWNLOAD_TICKET_PATH.test(target.pathname) ||
      target.search ||
      target.hash) {
    throw new Error('The API returned an invalid download location.');
  }

  const safeFilename = typeof filename === 'string' && filename.trim()
    ? filename.trim().slice(0, 255)
    : 'sonic-download';

  // The desktop preload exposes only an explicit save-dialog operation.
  if (typeof window !== 'undefined' &&
      window.sonicDesktop &&
      typeof window.sonicDesktop.download === 'function') {
    const result = await window.sonicDesktop.download({
      url: target.toString(),
      filename: safeFilename
    });
    if (result && result.cancelled) {
      const error = new Error('Save cancelled.');
      error.name = 'AbortError';
      throw error;
    }
    return result || { deliveryMode: 'desktop' };
  }

  if (typeof document === 'undefined') {
    throw new Error('Browser download delivery is unavailable in this environment.');
  }

  const anchor = document.createElement('a');
  anchor.href = target.toString();
  anchor.rel = 'noopener';
  anchor.style.display = 'none';
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  return { deliveryMode: 'browser' };
}
