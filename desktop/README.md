# Desktop application direction

Sonic Downloader remains a local-first web application. The frontend is kept independent of browser-only download mechanics so a desktop host can be added without forking the downloader UI.

## Proposed packaging

A future Electron shell can:

1. Start the existing Express backend as a child process bound to `127.0.0.1`.
2. Load the built Vite frontend from a local origin.
3. Use `contextIsolation: true`, `nodeIntegration: false`, and a restrictive Content Security Policy.
4. Expose only a small preload bridge named `window.sonicDesktop`; the frontend recognises an optional `download({ url, filename })` method.
5. Own file-save dialogs and native notifications in the desktop main process. It must validate the API origin and never expose arbitrary filesystem or shell APIs to the renderer.

The bridge is optional. In a normal browser the app continues to use a standard same-origin checked download link.

## Portability boundaries

- Keep media orchestration in the Express backend.
- Keep queue, playlist selection, local history, and preferences in the React frontend.
- Keep host-specific download delivery behind `src/platform/download.js`.
- Do not place SoundCloud cookies in renderer storage. The backend reads the optional cookie file locally.
- A desktop package should ship with an explicit Python/yt-dlp setup or a separately managed runtime; it must not assume the user's system Python is configured.
