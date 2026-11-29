export async function deliverDownload(downloadUrl, filename, apiBaseUrl) {
  const base = new URL(apiBaseUrl);
  const target = new URL(downloadUrl, base);
  if (target.origin !== base.origin) throw new Error('The API returned an invalid download location.');

  // A desktop host may expose this narrow preload bridge without exposing Node.js to the renderer.
  if (typeof window !== 'undefined' && window.sonicDesktop && typeof window.sonicDesktop.download === 'function') {
    await window.sonicDesktop.download({ url: target.toString(), filename });
    return;
  }
  if (typeof document === 'undefined') throw new Error('Browser download delivery is unavailable in this environment.');
  const anchor = document.createElement('a');
  anchor.href = target.toString();
  anchor.rel = 'noopener';
  anchor.style.display = 'none';
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
}
