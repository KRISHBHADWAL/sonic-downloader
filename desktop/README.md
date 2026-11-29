# Sonic Downloader Desktop

The desktop app is an Electron shell around the existing Vite renderer and Express/yt-dlp backend. It does not fork or reimplement the media workflows.

## Requirements

- Node.js 22.12 or newer
- Python 3.9 or newer
- yt-dlp installed in the Python environment used by the backend
- FFmpeg for audio conversion, container remuxing, and subtitle embedding
- A supported desktop OS: Windows, macOS, or Linux

The desktop wrapper uses Electron 45.5.0 and electron-builder 26.18.0. The Electron runtime is pinned to the current stable release used by this project; update it regularly to receive Chromium and security fixes.

## Run locally

Install the root web dependencies and backend dependencies first:

```bash
# Repository root
npm ci

# Backend dependencies
cd backend
npm ci
cd ..

# Desktop shell dependencies
cd desktop
npm install
npm start
```

The desktop start command builds the Vite renderer into `desktop-dist/`, ensures backend dependencies are present, starts the local Express API on a dynamically assigned loopback port, and opens the Electron window.

The desktop API port is selected at runtime and is exposed to the renderer through the isolated preload bridge. No fixed local API port is required.

## Build installers

From the `desktop/` directory:

```bash
npm run pack:dir
npm run dist
```

- Windows: NSIS installer and portable executable
- macOS: DMG
- Linux: AppImage and Debian package

Builds should be made on the target operating system. Code signing and macOS notarisation are not configured; unsigned packages may display operating-system warnings until signed with your own certificates.

## Native behavior

- Downloads open a native Save dialog and stream the single-use localhost ticket directly to the selected path.
- Files are first written to a temporary sibling file. An existing destination is replaced only after the new transfer completes, preventing failed transfers from destroying an older file.
- The **Open downloads folder** action opens the default `Downloads/Sonic Downloader` directory.
- The renderer can read clipboard text through a narrow preload method; it cannot access Node.js, arbitrary filesystem paths, or shell commands.
- The backend's temporary media cache is stored under Electron's per-user application-data directory and follows the existing seven-day retention policy.

## Local credentials

The optional `SOUNDCLOUD_COOKIES_FILE` must be configured as an environment variable pointing to your own Netscape-format cookie file. Use an absolute path for a packaged desktop build. Do not put cookies in renderer storage or commit them to the repository.

## Security boundary

The shell follows Electron's security recommendations:

- `contextIsolation: true`
- `sandbox: true`
- `nodeIntegration: false`
- a secure, standard custom `sonic://app` protocol instead of loading the UI through `file://`
- a restrictive Content Security Policy
- external navigation is limited to HTTPS URLs opened by the operating system
- IPC handlers verify that the caller is the trusted application origin
- the native download handler only accepts same-origin localhost single-use ticket URLs; it does not provide arbitrary URL fetching or filesystem access

The local API remains a single-user local service. Do not expose it to the network.
