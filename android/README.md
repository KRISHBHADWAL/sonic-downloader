# SONIC — The Ultimate Manager for Android

SONIC — The Ultimate Manager packages its cyberpunk command deck and local media engine inside one Android app. The React interface, yt-dlp, QuickJS, FFmpeg and torrent engine run on the phone; the app starts a loopback-only server for its own WebView. No computer, Node.js server, or pairing code is needed after installation.

## Features

- Browser interface for video and SoundCloud audio, including link inspection, original-file downloads, and public-stream audio conversion.
- YouTube and SoundCloud playlist scanning with item selection and batch queue management.
- Resolution and frame-rate selection, audio extraction formats, video container selection, and subtitle embedding.
- Persistent queue, retry/cancel controls, download history, saved-file library, and download notifications.
- A separate direct-file manager for HTTP/HTTPS links, batch paste, background transfers, category filtering, retry, pause/resume, and scheduled starts; files are saved in `Downloads/Sonic`.
- A separate download browser that queues normal file links, discovers common downloadable links on a page, and routes `.torrent` files and magnet links into a dedicated torrent queue.
- Background torrent transfers with progress, pause/resume/cancel/retry controls, restart recovery, and completed files exported to `Downloads/Sonic`.
- A single top hamburger menu for home, media downloads, live progress, queue, library, a dedicated direct download manager, a separate torrent manager, and settings. The menu scrolls on smaller displays and respects reduced-motion preferences.
- Failed downloads can retry, refresh source details, or reset the progress display.
- Downloads saved to the phone's `Downloads/Sonic` folder. SoundCloud prefers uploader-enabled originals and can convert available public audio; premium, private, and restricted tracks stay unavailable.
- Play supported saved audio and video inside SONIC with the native player, seeking, playback controls, and a lightweight animated audio cover.
- Android share-sheet link intake; Android 10 (API 29) or newer; arm64 phones and x86_64 emulators.
- Responsive phone layouts include safe-area spacing, compact hamburger navigation, landscape support, and reduced-motion handling.
- Home-screen links open the GitHub project or the new support and feedback issue form in the device browser.
- The in-app updater checks GitHub Releases, selects the APK for the phone's CPU, verifies the published SHA-256 and installed SONIC signing key, and opens Android's confirmation-based installer.

The phone needs an internet connection to retrieve media. Private, login-protected, region-restricted, or otherwise unavailable sources can fail, and yt-dlp support can change when media sites change. Public YouTube, Instagram, Snapchat, TikTok, X/Twitter, and Pinterest post URLs, plus SoundCloud track/set URLs, are accepted.

When a newer build is available, open **Settings → SONIC APP UPDATER** and choose **CHECK FOR APP UPDATE**. SONIC downloads the matching arm64 or x86_64 APK, verifies its release checksum and signing identity, then asks Android to install it. Android may ask you to allow SONIC to install updates from this source; the app never installs updates silently.

If a YouTube stream returns HTTP 403 after format selection, the Android app retries once using YouTube's Android VR player client, which can avoid token-related stream denials for eligible videos. Some videos are not available through that client, so the retry is best-effort.

## Build

After changing the React app, copy its fresh production bundle into Android assets:

```powershell
npm run mobile:android:assets
```

Then build from this directory using Android SDK Platform 36 and JDK 17 or newer (Gradle 8.14 is pinned):

```powershell
./gradlew.bat assembleDebug
```

For a versioned release build, use `assembleRelease` and sign both ABI APKs with the same development signing key as prior SONIC releases. The in-app updater intentionally rejects packages signed with a different key. The GitHub release page contains the ready-to-install APKs for supported CPU types.

The APKs are written to `app/build/outputs/apk/debug/`. Use `app-arm64-v8a-debug.apk` for most current Android phones. The APK includes native Python, QuickJS, and FFmpeg libraries, so it is substantially larger than the web bundle. `android/local.properties` is a machine-local SDK path and is not committed.

### Latest installable build

The [v1.1.5 GitHub release](https://github.com/KRISHBHADWAL/sonic-downloader/releases/tag/v1.1.5) includes an arm64 APK for most Android phones and an x86_64 APK for compatible devices and emulators. These direct-install APKs are signed with the development key; app-store distribution requires a production signing key.

To install and launch on a connected phone or running emulator:

```powershell
adb install -r app/build/outputs/apk/debug/app-arm64-v8a-debug.apk
adb shell monkey -p com.sonicdownloader.mobile 1
```

## Licensing

The bundled `youtubedl-android` and FFmpeg modules are distributed under GPL-3.0. Their source is available from [yausername/youtubedl-android](https://github.com/yausername/youtubedl-android), version 0.18.1. NanoHTTPD is distributed under BSD-3-Clause. The torrent engine uses [libtorrent4j](https://github.com/aldenml/libtorrent4j), licensed under MIT, and libtorrent, licensed under BSD-3-Clause. This Android module is provided under GPL-3.0; see [LICENSE](LICENSE). Keep the corresponding source and notices available when distributing APKs.
