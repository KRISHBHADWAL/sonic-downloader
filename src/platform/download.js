export async function deliverDownload(downloadUrl, filename, apiBaseUrl) {
  const base = new URL(apiBaseUrl);
  const target = new URL(downloadUrl, base);
  if (target.origin !== base.origin) throw new Error('The API returned an invalid download location.');

  // The desktop preload exposes only a native save operation, never Node.js or filesystem access.
  if (typeof window !== 'undefined' && window.sonicDesktop && typeof window.sonicDesktop.download === 'function') {
    const result = await window.sonicDesktop.download({ url: target.toString(), filename });
    if (result && result.cancelled) {
      const error = new Error('Save cancelled.');
      error.code = 'DOWNLOAD_CANCELLED';
      throw error;
    }
    return result || { delivery: 'desktop' };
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
  return { delivery: 'browser' };
}
