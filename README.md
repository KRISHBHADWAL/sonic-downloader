<!--
  SONIC — The Ultimate Manager · main project README
  Cyberpunk brand banner maintained locally in assets/sonic-manager-banner.svg.
-->

<p align="center">
  <a href="https://github.com/KRISHBHADWAL/sonic-downloader">
    <img src="./assets/sonic-manager-banner.svg" alt="SONIC — The Ultimate Manager, cyberpunk neon command deck" width="900" />
  </a>
</p>

<p align="center">
  <strong>Your cyberpunk command deck for video, music, browser-captured files, torrents, playback and queue control.</strong>
  <br />
  SONIC — The Ultimate Manager. Built for your phone and desktop.
</p>

<p align="center">
  <a href="https://github.com/KRISHBHADWAL/sonic-downloader/actions/workflows/ci.yml">
    <img src="https://github.com/KRISHBHADWAL/sonic-downloader/actions/workflows/ci.yml/badge.svg?branch=master" alt="CI status" />
  </a>
  <a href="https://github.com/KRISHBHADWAL/sonic-downloader/releases/latest">Android release</a> ·
  <a href="https://github.com/KRISHBHADWAL">Creator profile</a>
  <img src="https://img.shields.io/badge/Node.js-22.22.2%2B-43853D?logo=node.js&logoColor=white" alt="Node.js 22.22.2 or newer" />
  <img src="https://img.shields.io/badge/React-19-20232A?logo=react&logoColor=61DAFB" alt="React 19" />
  <img src="https://img.shields.io/badge/Vite-8.4-646CFF?logo=vite&logoColor=white" alt="Vite 8.4" />
  <img src="https://img.shields.io/badge/Powered_by-yt--dlp-9B59B6" alt="Powered by yt-dlp" />
</p>

<p align="center">
  <a href="#-what-is-sonic">Overview</a> ·
  <a href="#-modes--features">Modes & features</a> ·
  <a href="#-quick-start">Quick start</a> ·
  <a href="#-using-sonic-downloader">How to use</a> ·
  <a href="#-configuration">Configuration</a> ·
  <a href="#-api-reference">API</a> ·
  <a href="#-security--permissions">Security</a>
</p>

---

## ⚡ What is SONIC?

**SONIC — The Ultimate Manager** is a local-first download workspace built around one command deck:

- **VIDEO** — inspect available formats, choose a resolution and frame rate, and download supported videos.
- **MUSIC** — inspect individual SoundCloud tracks; save the uploader-enabled original file or convert available public audio when no original file is offered.
- **DOWNLOAD MANAGER** — manage direct links, in-app browser capture, batch transfers, scheduling, retries, and file categories on Android.
- **TORRENT MANAGER** — add magnet links or torrent URLs to a dedicated peer-to-peer queue with pause, resume, retry, and cancel controls.
- **PLAYBACK** — listen to supported audio and watch supported video in the Android app.
- **APP UPDATER** — check GitHub for the latest Android build, verify its checksum and signing key, then install through Android's system installer.

The React interface runs in a browser or Electron desktop shell. The standalone Android app includes the same media workspace plus on-device file and torrent managers, an in-app browser, native playback, and a verified in-app updater.

## 🎛️ Modes & features

| Mode | Sources | What you can do |
|:--|:--|:--|
| **VIDEO** | YouTube, Instagram, Snapchat, TikTok, X/Twitter, Pinterest | Analyse a public link, inspect available video formats, choose resolution and FPS, and download the result when the platform exposes the media. |
| **MUSIC** | Individual SoundCloud tracks and SoundCloud set imports | View track metadata, save uploader-enabled original files, or convert the best available public audio to MP3, M4A, or Opus. Premium, private, and restricted tracks remain unavailable. |

### Shared features

| Feature | Details |
|---|---|
| **Two-mode switch** | Switch between VIDEO and MUSIC without leaving the page. Each mode presents the controls relevant to that media type. |
| **Format discovery** | Retrieves media metadata before starting a download, including available subtitle languages. |
| **Video/audio output** | Download a selected video container or extract audio as MP3, M4A, or Opus. Audio extraction requires FFmpeg. |
| **Subtitle embedding** | Select available manual or automatic caption languages and embed them into video output with FFmpeg. |
| **Live progress** | Streams yt-dlp preparation progress to the animated progress bar using Server-Sent Events. |
| **Browser and desktop delivery** | The web app hands files to the browser. The Electron app provides a native Save As dialog, native notifications, and a local library of files saved through the app. |
| **Queue and batch input** | Add multiple URLs, process them one at a time, cancel the current item, retry failures, and remove completed items. |
| **Playlist import** | Import YouTube playlists and SoundCloud sets (up to 200 items), select individual entries, and queue them for separate validation and download. |
| **Local history** | Keep the last 100 direct and queued download hand-offs in browser storage and queue a previous URL again. Desktop saves are also listed in a native local library. |
| **Preferences and notifications** | Persist a default queue video quality and opt in to browser notifications or native desktop notifications in Electron. |
| **Cyberpunk UI** | Dark interface, neon cyan and violet accents, pink SoundCloud mode, animated status details, and responsive layouts. |
| **Two interfaces** | Run the same React experience in a browser or as an Electron desktop app for Windows, macOS, and Linux. |
| **Local-first execution** | The React interface and Express API run on your machine. |

### SoundCloud audio options

- Sonic prefers the uploader-enabled original file when SoundCloud exposes its `download` format.
- If no original file is offered, Sonic can convert the best available public audio stream to the selected audio format. Only save audio you have permission to keep.
- Premium, private, and restricted tracks are not offered for stream conversion. SoundCloud's original-download flow still requires a signed-in listener and downloads enabled by the uploader.
- SoundCloud sets expand into individual track URLs; each track is checked independently before it enters the queue.

See [SoundCloud's download guidance](https://help.soundcloud.com/hc/en-us/articles/115003448787-Downloading-tracks).

> [!IMPORTANT]
> Only download media you own or are authorised to save. The app does not unlock tracks whose creators have disabled downloads.

## 🧭 How it works

```mermaid
flowchart TD
    A["Choose a mode"] --> B["React + Vite interface"]
    B --> C{"Video or SoundCloud?"}
    C -->|Video| D["POST /video-info"]
    D --> E["Choose resolution and FPS"]
    E --> F["POST /download"]
    C -->|Music| G["POST /music-info"]
    G --> H["Check original download availability"]
    H --> I["POST /music-download — original or public audio"]
    F --> J["Validate output file and create one-use ticket"]
    I --> J
    J --> K{"Browser or desktop?"}
    K -->|Web| L["Browser downloads the file"]
    K -->|Desktop| M["Native Save As dialog"]
    F -. "Live progress events" .-> B
    I -. "Live progress events" .-> B
```

### File delivery lifecycle

1. The frontend sends a media URL to the matching information endpoint.
2. The backend validates the URL and asks yt-dlp for metadata.
3. Video mode presents available resolution/FPS choices. Music mode presents track details and original-download availability.
4. The frontend starts the matching download endpoint and reads its Server-Sent Events.
5. After yt-dlp finishes, the backend verifies that the output is a regular file inside the configured download directory.
6. The backend creates a random, single-use download ticket that expires after 10 minutes.
7. In browser mode, the frontend opens the one-use ticket URL and the browser manages the final transfer. In desktop mode, the isolated Electron bridge passes the ticket to the native Save As handler, which writes the file to the chosen location.

The progress bar reflects backend media preparation. Browser-native download progress takes over after the file is ready. The sequential queue records the hand-off to the browser, not whether the browser ultimately saved the file. Queue state, preferences and a 100-entry download hand-off history are stored locally in browser storage. The history includes both direct and queued downloads.

## 🧰 Tech stack

| Layer | Technology | Purpose |
|---|---|---|
| Frontend | React 19 | Interactive two-mode interface |
| Build tooling | Vite | Development server and production bundling |
| Frontend tests | Vitest + Testing Library | UI and mode-switch tests |
| Backend | Node.js + Express | URL validation, media-process orchestration, and file delivery |
| Media engine | yt-dlp | Metadata extraction and permitted media downloads |
| Backend tests | Node.js test runner | URL validation, format checks, progress parsing, and file-delivery helpers |

## 🚀 Quick start

### Prerequisites

- **Node.js 22.22.2 or newer**
- **Python 3.11 or newer**
- **pip**
- **Deno 2.3 or newer** (recommended for YouTube JavaScript challenge support; Node.js 22 or newer is also supported)
- Internet access for supported media sources
- **FFmpeg** (optional for basic downloads; required for audio conversion, video remuxing, and subtitle embedding)
- **Electron desktop app:** the desktop shell downloads its pinned Electron runtime on first launch/build

The `yt-dlp[default]` package includes yt-dlp's EJS challenge scripts. Full YouTube support also requires Deno 2.3+ (recommended) or Node.js 22+ on PATH. The desktop app checks these at startup; YouTube support may be limited when they are missing.

### 1. Start the frontend

From the repository root:

```bash
npm ci
npm start
```

The Vite development server starts at **http://127.0.0.1:5173**.

For a one-command Windows PowerShell setup after installing dependencies, run `npm run start:all` from the repository root. This starts both the Vite frontend and local API; stop both with **Ctrl+C**.

### 2. Start the backend

Open a second terminal:

```bash
cd backend
npm ci
python3 -m pip install --upgrade "yt-dlp[default]"
cp .env.example .env
npm start
```

The API starts at **http://127.0.0.1:4000**.

Keep both terminals running. Open **http://127.0.0.1:5173** in your browser. The browser UI connects to the local API at **http://127.0.0.1:4000** by default. Do not open the frontend using `localhost` unless you also change the backend's exact `CORS_ORIGIN` to match.

<details>
<summary><strong>Windows PowerShell setup (browser app)</strong></summary>

Install the frontend dependencies from the repository root and backend dependencies from `backend/` once. Then install yt-dlp and create the local backend configuration:

```powershell
npm ci
npm ci --prefix backend
py -m pip install --upgrade "yt-dlp[default]"
Copy-Item backend\.env.example backend\.env
```

The example selects `py` for Windows. From the repository root, start both services together:

```powershell
npm run start:all
```

Open **http://127.0.0.1:5173** after the API and frontend report that they are ready. Stop both services with **Ctrl+C**.

</details>

### Standalone Android app

For a phone-only install with no computer or local server, install **SONIC — The Ultimate Manager** from the [latest Android release](https://github.com/KRISHBHADWAL/sonic-downloader/releases/latest). The app bundles yt-dlp, QuickJS, FFmpeg and the torrent engine; it includes a separate in-app browser, dedicated direct-download and torrent managers, native playback, and a verified updater, and saves completed downloads to the phone's `Downloads/Sonic` folder. Get the [arm64 APK](https://github.com/KRISHBHADWAL/sonic-downloader/releases/latest/download/SONIC-Android-arm64-v1.1.5.apk) for most phones or the [x86_64 APK](https://github.com/KRISHBHADWAL/sonic-downloader/releases/latest/download/SONIC-Android-x86_64-v1.1.5.apk) for x86_64 devices and emulators. See the [Android guide](android/README.md) for build instructions and platform details.

### Install SONIC on a phone over your home Wi-Fi

SONIC can run as an installable PWA on Android and iPhone while the media engine stays on your Windows computer. Both devices must be on the same trusted Wi-Fi network. The local HTTPS certificate must be trusted by the phone before its browser will install the app or connect to the API.

1. From the repository root, create a private local certificate authority and a server certificate for the computer's current Wi-Fi address:

   ```powershell
   npm run mobile:setup
   ```

2. Transfer **only** `.local-tls/sonic-mobile-ca.cer` to your phone using USB, AirDrop, or another trusted method. Install it as a trusted CA certificate in the phone's settings. On iPhone, after installing the profile, enable it under **Settings → General → About → Certificate Trust Settings**. Android settings labels vary by manufacturer; choose the option to install a CA certificate. Keep `.local-tls/sonic-mobile-ca.key.pem` private and on this computer.
3. Start the production PWA and its protected local API:

   ```powershell
   npm run mobile:start
   ```

   The terminal prints the phone URL and a temporary API pairing code. Enter that code in **SETTINGS & DESKTOP OPTIONS → PHONE API PAIRING CODE** on the phone. The code changes every time mobile mode starts.
4. Open the printed `https://<computer-wi-fi-address>:5173` link on your phone. On Android, choose **INSTALL APP** when offered. On iPhone, use Safari's **Share → Add to Home Screen**.

Mobile mode binds the local services to the computer's Wi-Fi interfaces and protects API requests with the temporary pairing code. Use it only on a trusted network. If the computer's Wi-Fi address changes, run `npm run mobile:setup` again. Press **Ctrl+C** in the terminal to stop mobile mode.

## 🖥️ Desktop application

The desktop app uses the same frontend and backend as the browser version, with native save dialogs and a small local file library.

Install the root and backend dependencies and the media engine:

```bash
npm ci
npm ci --prefix backend
python3 -m pip install --upgrade "yt-dlp[default]"
```

On Windows, use `py -m pip install --upgrade "yt-dlp[default]"`.

Run the desktop app:

```bash
npm run desktop
```

On Windows, install yt-dlp with `py -m pip install --upgrade "yt-dlp[default]"`; on macOS/Linux, use `python3 -m pip install --upgrade "yt-dlp[default]"`. The desktop host starts its own local Express API on a random loopback port, checks the Python/yt-dlp runtime, and opens the app window. **Do not start a separate backend terminal for desktop mode.** If the media engine is missing, the app displays a setup warning and a **CHECK AGAIN** action.

For full YouTube JavaScript challenge support, install Deno 2.3+ (recommended) or Node.js 22+ and make sure it is available on PATH. The desktop startup check reports when this support is incomplete.

Package an installer for the current operating system, or an unpacked app for testing:

```bash
npm run desktop:pack
npm run desktop:pack:dir
```

Windows builds use NSIS, macOS builds use DMG, and Linux builds use AppImage. See [desktop/README.md](desktop/README.md) for setup, signing, the native file library, and security details.

## 🎮 Using SONIC — The Ultimate Manager

The browser and desktop apps share the same interface. Start the mode you installed above, then use the relevant workflow below.

### 1. Download a video

1. Select **VIDEO**.
2. Paste a supported YouTube, Instagram, Snapchat, TikTok, X/Twitter, or Pinterest URL into **VIDEO SOURCE URL**. Use an individual public post URL, not a playlist URL.
3. Select **ANALYSE LINK** and wait for the video title and available formats to appear.
4. Choose a **VIDEO QUALITY** and, when offered, a **FRAME RATE**. The available choices depend on the source.
5. Select **DOWNLOAD VIDEO**. Sonic prepares the file and then hands it to your browser's download manager or opens the desktop **Save As** dialog.

To extract audio from a video instead, open **SETTINGS & DESKTOP OPTIONS** before downloading. Set **VIDEO SOURCE OUTPUT** to **Extract audio only**, then choose MP3, M4A, or Opus. FFmpeg must be installed in the same environment as yt-dlp for audio extraction and conversion.

### 2. Download an original SoundCloud track

1. Select **MUSIC**.
2. Paste an individual SoundCloud track URL and select **SCAN TRACK**.
3. Check the track details and the availability status.
4. Select **DOWNLOAD ORIGINAL** when available, or **DOWNLOAD PUBLIC AUDIO** when Sonic reports a public audio stream. The latter converts the best available source to your selected audio format.

Only save tracks you have permission to keep. Premium, private, and restricted tracks remain unavailable. Some original downloads require a signed-in SoundCloud session; see [Optional: signed-in SoundCloud session](#optional-signed-in-soundcloud-session).

### 3. Import a playlist or SoundCloud set

1. Select **VIDEO** for a YouTube playlist or **MUSIC** for a SoundCloud set.
2. Paste the playlist/set URL and select **SCAN YOUTUBE PLAYLIST** or **SCAN SOUNDCLOUD SET**.
3. Review the returned items. Use **SELECT ALL** or **SELECT NONE**, or tick individual entries.
4. Select **ADD SELECTED TO QUEUE**.
5. Review the queue and select **START QUEUE** when ready.

Imports are limited to the first 200 supported entries. Each selected entry is treated as an individual job and validated again before download. Available public SoundCloud audio can be converted; premium, private, or restricted tracks fail individually.

### 4. Run a batch queue

1. In **DOWNLOAD WORKSPACE**, paste one supported URL per line into the batch box. You can also drag URL text into the box or use **PASTE CLIPBOARD**.
2. Make sure the current mode is correct before selecting **ADD TO QUEUE**: the current mode determines whether those pasted URLs are treated as video or SoundCloud items. Add another batch after switching modes when you need a mixed queue.
3. Select **START QUEUE**. Items run sequentially, one at a time.
4. Use **PAUSE AFTER CURRENT** to let the active item finish and then stop. Select **RESUME QUEUE** to continue.
5. Use **CANCEL CURRENT** to stop the active web download preparation. In desktop mode, while the native Save As dialog is open, use **Cancel** in that dialog instead.
6. Use **RETRY** on failed/cancelled items, **REMOVE** to remove an item that is not currently downloading, or **CLEAR COMPLETED** to clear finished queue rows.

The web queue marks an item complete when the file is handed to the browser; the browser's own download manager controls the final transfer and save location. In desktop mode, a queue item completes after the native save dialog and file transfer finish.

### 5. Find previous downloads

- **Recent download hand-offs** shows up to 100 recent direct and queued download hand-offs. Select **QUEUE AGAIN** to add an earlier URL back to the queue, or **CLEAR HISTORY** to clear this list.
- In the desktop app, **Saved on this computer** lists files saved through Sonic's native Save As dialog. You can search filenames, sort by newest/name/size, use **SHOW IN FOLDER**, or select **DELETE FILE** and confirm the native warning dialog.
- The browser history is not a file browser and does not verify that a browser download finished. The desktop library does not scan folders or list files saved by other applications.

### 6. Adjust settings

Open **SETTINGS & DESKTOP OPTIONS** to configure:

| Setting | What it changes |
|---|---|
| **Default video quality** | Preferred quality used when selecting formats, including queue items. If that exact quality is unavailable, Sonic chooses the closest available quality at or below it, or the best available quality if none are lower. |
| **Video source output** | Choose a video file or audio-only extraction for video sources. |
| **Audio extraction format** | Choose MP3, M4A, or Opus when audio-only output is selected. |
| **Video container** | Choose Automatic, MP4, MKV, or WebM for video output. |
| **Embed available subtitles in video** | Include available caption tracks in video output and choose the language. This option is disabled when no subtitles are available or audio-only output is selected. |
| **Enable desktop notifications** | Opt in to browser notifications or native desktop notifications, subject to operating-system/browser permission. |

Preferences, queue state, and the recent hand-off history are stored locally by the app. Audio extraction, video remuxing/container conversion, and subtitle embedding require FFmpeg.

## ⚙️ Configuration

The defaults are suitable for local development.

### Frontend — root `.env`

| Variable | Default | Purpose |
|---|---|---|
| `VITE_API_BASE_URL` | `http://127.0.0.1:4000` | Backend API origin used by the browser |

### Backend — `backend/.env`

| Variable | Default | Purpose |
|---|---|---|
| `PORT` | `4000` | API port |
| `HOST` | `127.0.0.1` | Bind address |
| `CORS_ORIGIN` | `http://127.0.0.1:5173` | Exact allowed frontend origin |
| `PYTHON_COMMAND` | `python3` (or `py` on Windows) | Python 3.11+ executable used to launch yt-dlp |
| `SONIC_YTDLP_JS_RUNTIME` | Automatic yt-dlp default | Optional `node` or `deno` selection for YouTube challenge solving |
| `DOWNLOAD_DIR` | `./downloads` | Backend download storage directory |
| `YTDLP_TIMEOUT_MS` | `600000` | Maximum media operation duration |
| `ALLOWED_VIDEO_HOSTS` | See `backend/.env.example` | Comma-separated video source-host allowlist |
| `SOUNDCLOUD_COOKIES_FILE` | Unset | Optional path to your own signed-in SoundCloud Netscape-format cookie file |

Keep the frontend and backend origins aligned. For example, if the frontend is served from `http://localhost:5173`, set `CORS_ORIGIN=http://localhost:5173` in the backend environment.

### Optional: signed-in SoundCloud session

Some SoundCloud original-download requests may need your signed-in session. Use a Netscape-format cookie file for your own SoundCloud account, obtained through a trusted local method.

**Browser app / separately started backend**

1. Place the file in the backend folder, for example `backend/soundcloud-cookies.txt`.
2. Add this line to `backend/.env`:

   ```dotenv
   SOUNDCLOUD_COOKIES_FILE=./soundcloud-cookies.txt
   ```

3. Restart the backend.

The path is resolved relative to the `backend/` directory.

**Electron desktop app**

Place the file at `<your application data folder>/soundcloud-cookies.txt`. The desktop host checks this location on startup and automatically configures the embedded backend to use it. See [desktop setup notes](desktop/README.md) for details.

This setting is optional. Cookie files provide access to your account: treat them like passwords, keep them private, and never commit or share them. The suggested cookie filenames are excluded by `.gitignore`.

## 🔌 API reference

| Method | Endpoint | Mode | Purpose |
|:--:|---|:--:|---|
| `GET` | `/health` | Both | Returns API health status. |
| `POST` | `/video-info` | Video | Returns title, duration, thumbnail, available video formats, and subtitle languages. |
| `POST` | `/playlist-info` | Video or music | Expands a YouTube playlist or SoundCloud set into up to 200 validated individual item URLs. |
| `POST` | `/download` | Video | Accepts a video URL, resolution, and optional FPS; streams progress and completion/failure events. |
| `POST` | `/music-info` | Music | Returns SoundCloud track metadata, original-file availability, public-stream availability, and restriction status. |
| `POST` | `/music-download` | Music | Downloads the original file or converts available public audio; streams progress and completion/failure events. |
| `GET` | `/download/:ticket` | Both | Delivers the completed file as a browser attachment using a single-use ticket. |

### Video request example

`POST /video-info` and `POST /download` accept a supported video URL. The normal video request includes the selected resolution and optional frame rate:

```json
{
  "url": "https://www.youtube.com/watch?v=VIDEO_ID",
  "resolution": "1080",
  "fps": null
}
```

Optional video settings are `containerFormat` (`auto`, `mp4`, `mkv`, or `webm`), `includeSubtitles` (`true` or `false`), and `subtitleLanguage` (a language code or `all`). To extract audio only, send:

```json
{
  "url": "https://www.youtube.com/watch?v=VIDEO_ID",
  "mediaType": "audio",
  "audioFormat": "mp3"
}
```

Audio extraction supports MP3, M4A, and Opus. Container merging, audio conversion, and subtitle embedding require FFmpeg to be installed in the environment used by yt-dlp.

### SoundCloud request example

`POST /music-info` and `POST /music-download` accept an individual track URL:

```json
{
  "url": "https://soundcloud.com/artist/track",
  "source": "stream",
  "audioFormat": "mp3"
}
```

The music information response includes the track title, artist, duration, artwork URL, SoundCloud permalink, `downloadAvailable`, `streamDownloadAvailable`, and `premiumOnly` booleans. `/music-download` accepts `source: "original"` or `source: "stream"`; stream conversion also accepts `audioFormat` (`mp3`, `m4a`, or `opus`). For a SoundCloud set, call `POST /playlist-info` with `{"mode":"music","url":"https://soundcloud.com/artist/sets/name"}`; the response contains individual track URLs. The frontend checks each track with `/music-info` before downloading.

### Server-Sent Events

Both download endpoints return an event stream. The queue runs one item at a time and uses these same endpoints; no separate playlist download path bypasses the normal track/video checks:

| Event | Payload |
|---|---|
| `progress` | Percentage reported by yt-dlp and the current preparation stage |
| `complete` | Temporary `downloadUrl`, filename, and ticket expiry |
| `failure` | Safe error message explaining why preparation failed |

The frontend checks that the returned download URL resolves to the configured API origin before opening it. In the desktop app, the isolated preload bridge hands the one-use ticket to the native Save As handler; in a browser, a normal download link is used.

## 🧪 Development & tests

Run frontend component tests, native desktop security/runtime tests, the production build, and desktop packaging-input checks from the repository root:

```bash
npm test
npm run build
npm run desktop:check
```

Run backend tests from the `backend/` directory:

```bash
npm test
```

| Command | Location | Description |
|---|---|---|
| `npm start` | Root | Start the Vite development server |
| `npm run dev` | Root | Alias for the Vite development server |
| `npm test` | Root | Run frontend component, desktop security, and runtime-detection tests once |
| `npm run build` | Root | Create the production build in `dist/` |
| `npm run preview` | Root | Preview the production build locally |
| `npm run desktop` | Root | Build the frontend and run the Electron desktop app |
| `npm run desktop:pack` | Root | Build a host-OS installer |
| `npm run desktop:pack:dir` | Root | Build an unpacked host-OS app for testing |
| `npm run desktop:check` | Root | Check desktop sources and relative production assets |
| `npm start` | `backend/` | Start the Express API |
| `npm test` | `backend/` | Run backend tests |

The pull-request CI builds and validates both Linux and Windows desktop packages. It uploads the Linux `sonic-downloader-linux-unpacked` artifact, the Windows `sonic-downloader-windows-unpacked` artifact, and the Windows `sonic-downloader-windows-installer` NSIS setup executable. Artifacts are retained for 14 days.

GitHub Actions runs the frontend tests, desktop security tests, relative-asset packaging checks, production build, and backend test suite on pull requests and pushes to `master`.

## 🛠️ Troubleshooting

| Issue | What to check |
|---|---|
| Frontend cannot reach the API | Confirm the backend is running on port `4000` and that `VITE_API_BASE_URL` and `CORS_ORIGIN` match your local URLs exactly. |
| Desktop says the media engine is not ready | Install Python 3.11+ and `yt-dlp[default]` in the selected Python environment, then use **CHECK AGAIN** or restart the app. |
| YouTube is failing or has limited support | Install yt-dlp's EJS support with `yt-dlp[default]` and make sure Deno 2.3+ (recommended) or Node.js 22+ is on PATH. |
| yt-dlp cannot start | Install yt-dlp in the Python environment selected by `PYTHON_COMMAND`; on Windows, use `PYTHON_COMMAND=py`. |
| Audio extraction, remuxing, or subtitles fail | Install FFmpeg and make sure it is available to the same environment that runs yt-dlp. |
| Playlist scan returns no supported entries | Check that the playlist/set is public and from a supported source. Only the first 200 supported items are imported. |
| SoundCloud track is marked public audio | Sonic can convert the available public audio when no original download is offered. Premium, private, and restricted tracks remain unavailable. |
| SoundCloud original download still fails | Confirm your cookie file is valid and current, and that it is configured for the browser backend or placed in the desktop app's user-data folder. |
| Download ticket is invalid or expired | Start a new download. Tickets are single-use and expire after 10 minutes. |

## 🛡️ Security & permissions

- yt-dlp is launched with `spawn(..., { shell: false })`; user-provided URLs are not interpolated into a shell command.
- Video and SoundCloud URLs use separate exact hostname validation. SoundCloud accepts individual track paths and rejects playlist/profile paths.
- SoundCloud stream conversion is limited to yt-dlp exposed public audio. Premium, private, and restricted tracks are not offered for conversion.
- Output paths are resolved and checked to ensure the delivered file is a regular file inside the configured download directory.
- Download tickets are random, single-use, expire after **10 minutes**, and do not reveal filesystem paths.
- The Electron renderer uses the local `sonic://app` origin with context isolation, renderer sandboxing, Node integration disabled, and a restrictive Content Security Policy. It never loads remote pages into the privileged window.
- The desktop preload exposes only the operations needed by the UI. The native download handler validates the sender, loopback API origin, and UUID ticket path before saving a file. It does not expose arbitrary paths or shell commands.
- The optional SoundCloud cookie file is a local secret. Keep it outside version control and do not expose the backend publicly while it is configured.
- Tickets are held in memory and are intended for a single backend instance. Restarting the API invalidates outstanding tickets.
- Downloaded files are retained for 7 days by default. The backend cleans old regular files from the download directory at startup and hourly; set `DOWNLOAD_RETENTION_HOURS` to change the window or `0` to disable automatic cleanup.

> [!WARNING]
> This project is intended for local use. A hostname allowlist alone is not a complete SSRF defence. Before exposing the API publicly, add authentication, rate limiting, per-user quotas, DNS/IP and redirect validation, and network-level egress restrictions. Download tickets are currently stored in memory and are intended for a single backend instance; multi-instance deployments need shared ticket storage. Review the terms of each platform and only save media you are authorised to download.

## 📁 Project structure

```text
sonic-downloader/
├── assets/
│   └── sonic-manager-banner.svg
├── desktop/
│   ├── main.cjs
│   ├── preload.cjs
│   ├── runtime.cjs
│   ├── runtime.test.cjs
│   ├── process.cjs
│   ├── process.test.cjs
│   ├── library.cjs
│   ├── library.test.cjs
│   ├── security.cjs
│   ├── security.test.cjs
│   ├── electron-builder.yml
│   ├── check-build.cjs
│   ├── check-package.cjs
│   └── README.md
├── src/
│   ├── downloads/
│   │   ├── workspace.js
│   │   └── workspace.test.js
│   ├── platform/
│   │   ├── download.js
│   │   └── download.test.js
│   ├── App.jsx
│   ├── App.test.jsx
│   ├── Downloader.jsx
│   ├── Downloader.test.jsx
│   ├── Downloader.css
│   ├── index.css
│   └── index.jsx
├── backend/
│   ├── server.js
│   ├── server.test.js
│   ├── .env.example
│   ├── package.json
│   ├── package-lock.json
│   └── README.md
├── .github/
│   └── workflows/
│       └── ci.yml
├── index.html
├── package.json
├── package-lock.json
├── vite.config.mjs
└── README.md
```

---

## Support the project

If SONIC is useful to you, [star the repository](https://github.com/KRISHBHADWAL/sonic-downloader), [open an issue with feedback](https://github.com/KRISHBHADWAL/sonic-downloader/issues), or [follow the creator](https://github.com/KRISHBHADWAL) for more work. Only download media you own or have permission to save.

<p align="center">
  <strong>SONIC — THE ULTIMATE MANAGER</strong>
  <br />
  <sub>ONE COMMAND DECK. EVERY DOWNLOAD.</sub>
  <br /><br />
  <a href="https://github.com/KRISHBHADWAL/sonic-downloader">Repository</a> ·
  <a href="https://github.com/KRISHBHADWAL/sonic-downloader/issues">Support & feedback</a> ·
  <a href="https://github.com/KRISHBHADWAL">Creator</a>
</p>
