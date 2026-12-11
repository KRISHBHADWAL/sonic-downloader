# SONIC — The Ultimate Manager desktop app

The repository now includes a working Electron host for the same React interface used by the web app. The desktop app starts the existing Express API inside Electron, binds it to a random port on `127.0.0.1`, and stores working downloads under Electron's application data directory.

## Requirements

- Node.js 22.22.2 or newer
- Python 3.11 or newer
- yt-dlp installed in the Python environment used by SONIC — The Ultimate Manager
- Deno 2.3 or newer (recommended) or Node.js 22 or newer on PATH for full YouTube JavaScript challenge support
- FFmpeg (optional; required for audio conversion, video remuxing, and subtitle embedding)

Install dependencies from the repository root:

```bash
npm ci
npm ci --prefix backend
python3 -m pip install --upgrade "yt-dlp[default]"
```

On Windows, use `py -m pip install --upgrade "yt-dlp[default]"`. Install [Deno 2.3 or newer](https://docs.deno.com/runtime/getting_started/installation/) (recommended) or ensure Node.js 22+ is on PATH. The desktop runtime automatically checks `python3` on macOS/Linux or `py` on Windows. To use another Python executable, set `PYTHON_COMMAND` in the environment before starting the app.

## Run the desktop app

```bash
npm run desktop
```

This builds the Vite frontend with relative asset paths and launches Electron. The first launch downloads the pinned Electron runtime through `npx`. If Python 3.11+ or yt-dlp is unavailable, the interface displays a setup warning and a **Check again** action. If `yt-dlp-ejs` or a supported JavaScript runtime is missing, the app remains usable for other extractors but explicitly warns that full YouTube support may be limited.

## Build an installer or unpacked app

Run these commands after installing both dependency sets. The unpacked build command also verifies that the packaged Express and CORS dependencies are present:

```bash
npm run desktop:pack
npm run desktop:pack:dir
npm run desktop:check
```

The packaging command builds for the current host OS: Windows NSIS installer, macOS DMG, or Linux AppImage. The unpacked build is written to `release/`. The GitHub Actions workflow packages Linux and Windows unpacked builds and creates the Windows NSIS setup executable. Download the Windows installer artifact from the workflow run to install and smoke-test the app on Windows. Electron 45.5.0 and electron-builder 26.18.1 are pinned in the scripts/configuration so the desktop runtime is reproducible. Unsigned builds may show the normal operating-system trust warnings; production distribution should add platform signing and notarisation.

## Desktop features

- Native **Save As** dialog for every completed file transfer.
- Native completion notifications when enabled in Settings.
- **Saved on this computer** library showing files saved through this app, their size, and save time. The Show in Folder action opens the containing folder.
- The existing sequential queue, playlist importer, format controls, local history, and SoundCloud original-download-only rules are shared with the web interface.
- Download files and the small library index are stored locally. Files saved elsewhere by other applications are not scanned.

## Desktop security boundary

- The app loads only the locally packaged Vite build through the privileged `sonic://app` origin. It does not load a remote website in the privileged window.
- The renderer uses `contextIsolation: true`, `sandbox: true`, `nodeIntegration: false`, and `webSecurity: true`.
- The preload exposes only the API base URL, native save, local-library, notification, and runtime-check operations. It does not expose arbitrary filesystem, shell, process, or Node APIs.
- The API binds to `127.0.0.1` on a random port and accepts CORS requests only from `sonic://app`.
- The native save handler checks the invoking window, the loopback API origin, and the backend's one-use UUID ticket path before fetching a file. It rejects redirects and writes through a temporary file before replacing a user-selected destination.
- Links to known supported media sites open in the system browser. Other external protocols and hostnames are blocked.

## SoundCloud cookies

For a signed-in SoundCloud session, put your own Netscape-format cookie file at:

```
<your application data folder>/soundcloud-cookies.txt
```

On launch, the desktop host detects this file and configures the existing backend to use it. Keep it private; do not commit or share it.

## Validation

The standard CI test command runs the web component tests, native-download security tests, and runtime-detection tests. The frontend CI job also runs `npm run desktop:check` after the production build to verify that all desktop packaging inputs exist and that asset URLs are relative. Separate Linux and Windows CI jobs build and validate unpacked desktop applications; Windows also creates and uploads the NSIS setup executable. The workflow publishes all resulting artifacts for 14 days.
