# SONIC for Android

This is the standalone Android app. The yt-dlp engine, QuickJS runtime, and FFmpeg run inside the installed app on the phone. The computer based React, Express, Python, and PWA setup is not needed.

## Features

- Download a public media URL as video (up to 1080p where available) or MP3 audio.
- SoundCloud audio mode only asks yt-dlp for the uploader-enabled original download; it does not fall back to stream capture.
- Uses yt-dlp's Android package with bundled QuickJS for YouTube extraction and FFmpeg for audio conversion and format merging.
- Saves completed files to `Downloads/Sonic`.
- Accepts shared links from other apps through Android's Share menu.
- Supports arm64 phones and x86_64 Android emulators; Android 10 (API 29) or newer.

The phone still needs an internet connection to retrieve the media. Private, login-protected, region-restricted, or otherwise unavailable sources can fail; yt-dlp cannot guarantee that every supported site will work at all times. Playlist, subtitles, format inspection, queue management, and pre-download SoundCloud original-file validation from the desktop app are not included in this first Android version. A SoundCloud track without an enabled original download fails rather than falling back to its stream.

## Build

Open this `android` directory in Android Studio, or run the Gradle wrapper from this directory. Install Android SDK Platform 36 and use JDK 17 or newer (Gradle 8.13 is pinned by the wrapper).

```powershell
./gradlew.bat assembleDebug
```

Gradle creates a separate APK per architecture under `app/build/outputs/apk/debug/`. Use the `arm64-v8a` APK for most current Android phones. The APK includes native Python, QuickJS, and FFmpeg libraries, so it is much larger than the web app. `android/local.properties` is a machine-local SDK path and is intentionally not committed.

To install a built APK with Android Debug Bridge:

```powershell
adb install app/build/outputs/apk/debug/app-arm64-v8a-debug.apk
```

## Licensing

The bundled `youtubedl-android` and FFmpeg modules are distributed under GPL-3.0. Their source is available from [yausername/youtubedl-android](https://github.com/yausername/youtubedl-android), version 0.18.1. This Android module is provided under the same license; see [LICENSE](LICENSE). Keep the corresponding source and notices available when distributing APKs.
