package com.sonicdownloader.mobile

import android.content.Context
import com.yausername.youtubedl_android.YoutubeDL
import com.yausername.youtubedl_android.YoutubeDLRequest
import fi.iki.elonen.NanoHTTPD
import org.json.JSONArray
import org.json.JSONObject
import java.io.ByteArrayInputStream
import java.io.File
import java.io.FileInputStream
import java.io.IOException
import java.io.PipedInputStream
import java.io.PipedOutputStream
import java.net.HttpURLConnection
import java.net.URI
import java.util.UUID
import java.util.concurrent.ConcurrentHashMap

class LocalApiServer(context: Context) : NanoHTTPD("127.0.0.1", PORT) {
    private val appContext = context.applicationContext
    val apiToken: String = UUID.randomUUID().toString()
    private data class Ticket(val file: File, val expiresAt: Long)
    private val tickets = ConcurrentHashMap<String, Ticket>()
    private val activeProcesses = ConcurrentHashMap<String, String>()

    override fun serve(session: IHTTPSession): Response {
        val path = session.uri
        return try {
            if (session.method == Method.POST && session.headers["x-sonic-api-token"] != apiToken) {
                return jsonError("This local API request is not authorised.", Response.Status.UNAUTHORIZED)
            }
            when {
                session.method == Method.GET && path == "/health" -> json(JSONObject().put("status", "ok"))
                session.method == Method.POST && path == "/video-info" -> videoInfo(body(session))
                session.method == Method.POST && path == "/music-info" -> musicInfo(body(session))
                session.method == Method.POST && path == "/playlist-info" -> playlistInfo(body(session))
                session.method == Method.POST && path == "/engine-update" -> updateEngine()
                session.method == Method.POST && path == "/download" -> download(body(session), false)
                session.method == Method.POST && path == "/music-download" -> download(body(session), true)
                session.method == Method.GET && path != "/" -> asset(path.removePrefix("/"))
                session.method == Method.GET && path == "/" -> asset("index.html")
                session.method == Method.GET -> asset("index.html")
                else -> jsonError("This local API route is not supported.", Response.Status.NOT_FOUND)
            }
        } catch (error: Throwable) {
            jsonError(error.message ?: "The local media service could not process this request.", Response.Status.BAD_REQUEST)
        }
    }

    fun consumeTicket(id: String): File? {
        val ticket = tickets.remove(id) ?: return null
        return ticket.file.takeIf { ticket.expiresAt > System.currentTimeMillis() && it.isFile }
    }

    private fun body(session: IHTTPSession): JSONObject {
        val files = HashMap<String, String>()
        session.parseBody(files)
        return JSONObject(files["postData"] ?: "{}")
    }

    private fun videoInfo(body: JSONObject): Response {
        val url = validateVideo(body.optString("url"))
        val info = extractInfo(url)
        val formats = JSONArray()
        val sourceFormats = info.optJSONArray("formats") ?: JSONArray()
        for (index in 0 until sourceFormats.length()) {
            val format = sourceFormats.optJSONObject(index) ?: continue
            if (format.optInt("height") <= 0 || format.optString("vcodec") == "none") continue
            formats.put(JSONObject()
                .put("format_id", format.optString("format_id"))
                .put("ext", format.optString("ext"))
                .put("height", format.optInt("height"))
                .put("fps", format.optDouble("fps").takeIf { it.isFinite() && it > 0 })
                .put("filesize", format.optLong("filesize", format.optLong("filesize_approx")).takeIf { it > 0 })
                .put("format_note", format.optString("format_note").takeIf { it.isNotBlank() }))
        }
        val languages = linkedSetOf<String>()
        listOf("subtitles", "automatic_captions").forEach { key ->
            val objectValue = info.optJSONObject(key) ?: return@forEach
            val keys = objectValue.keys()
            while (keys.hasNext()) languages.add(keys.next())
        }
        return json(JSONObject()
            .put("title", info.optString("title", "Untitled video"))
            .put("duration", info.opt("duration").takeUnless { it == JSONObject.NULL })
            .put("thumbnail", info.opt("thumbnail").takeUnless { it == JSONObject.NULL })
            .put("formats", formats)
            .put("subtitleLanguages", JSONArray(languages.sorted().take(50))))
    }

    private fun musicInfo(body: JSONObject): Response {
        val url = validateSoundCloudTrack(resolveSoundCloudShortLink(body.optString("url")))
        val info = extractInfo(url)
        if (info.optString("_type") == "playlist" || info.has("entries")) {
            throw IllegalArgumentException("SoundCloud playlists are not supported. Paste an individual track URL.")
        }
        val formats = info.optJSONArray("formats") ?: JSONArray()
        var original: JSONObject? = null
        for (index in 0 until formats.length()) {
            val item = formats.optJSONObject(index) ?: continue
            if (item.optString("format_id") == "download") { original = item; break }
        }
        val originalFormat = original?.let {
            JSONObject().put("ext", it.optString("ext").takeIf(String::isNotBlank))
                .put("filesize", it.optLong("filesize").takeIf { size -> size > 0 })
        }
        val premiumOnly = isSoundCloudPremium(info)
        val streamDownloadAvailable = !premiumOnly && (0 until formats.length()).any { index ->
            val format = formats.optJSONObject(index)
            format != null && format.optString("acodec").isNotBlank() && format.optString("acodec") != "none"
        }
        return json(JSONObject()
            .put("title", info.optString("title", "Untitled track"))
            .put("artist", info.optString("artist", info.optString("uploader", "Unknown artist")))
            .put("duration", info.opt("duration").takeUnless { it == JSONObject.NULL })
            .put("thumbnail", info.opt("thumbnail").takeUnless { it == JSONObject.NULL })
            .put("permalink", info.optString("webpage_url", url))
            .put("downloadAvailable", original != null)
            .put("streamDownloadAvailable", streamDownloadAvailable)
            .put("premiumOnly", premiumOnly)
            .put("originalFormat", originalFormat ?: JSONObject.NULL))
    }

    private fun isSoundCloudPremium(info: JSONObject): Boolean {
        val availability = info.optString("availability").lowercase()
        val premiumTerms = Regex("\\bgo\\+(?:\\s|$)|\\b(?:premium\\s+only|subscribers?\\s+only|subscription\\s+required)\\b", RegexOption.IGNORE_CASE)
        return info.optString("policy") == "BLOCK" ||
            availability in setOf("premium_only", "subscriber_only", "needs_auth", "private") ||
            premiumTerms.containsMatchIn(info.optString("title") + " " + info.optString("description"))
    }

    private fun playlistInfo(body: JSONObject): Response {
        val mode = body.optString("mode")
        val rawUrl = body.optString("url")
        val url = validatePlaylist(mode, if (mode == "music") resolveSoundCloudShortLink(rawUrl) else rawUrl)
        val request = YoutubeDLRequest(url).apply {
            addOption("--flat-playlist"); addOption("--playlist-end", "200")
            addOption("--dump-single-json"); addOption("--skip-download"); addOption("--no-warnings")
        }
        val response = YoutubeDL.getInstance().execute(request)
        val info = JSONObject(response.out)
        val source = info.optJSONArray("entries") ?: JSONArray()
        val entries = JSONArray()
        val seen = hashSetOf<String>()
        for (i in 0 until minOf(200, source.length())) {
            val entry = source.optJSONObject(i) ?: continue
            var candidate = listOf("webpage_url", "original_url", "url")
                .map { entry.optString(it) }
                .firstOrNull { it.startsWith("http://") || it.startsWith("https://") }
            if (candidate == null && mode == "video") {
                val id = entry.optString("id")
                if (id.matches(Regex("[A-Za-z0-9_-]{6,20}"))) candidate = "https://www.youtube.com/watch?v=$id"
            }
            val checked = runCatching { if (mode == "music") validateSoundCloudTrack(candidate ?: "") else validateVideo(candidate ?: "") }.getOrNull() ?: continue
            if (mode == "music" && !isSoundCloudTrack(checked)) continue
            if (mode == "video" && !isYoutube(checked)) continue
            if (!seen.add(checked)) continue
            val image = entry.optString("thumbnail").takeIf(String::isNotBlank)
                ?: entry.optJSONArray("thumbnails")?.optJSONObject(0)?.optString("url")?.takeIf(String::isNotBlank)
            entries.put(JSONObject()
                .put("url", checked)
                .put("id", entry.optString("id").takeIf(String::isNotBlank))
                .put("title", entry.optString("title", "Untitled item").ifBlank { "Untitled item" })
                .put("thumbnail", image)
                .put("duration", entry.opt("duration").takeUnless { it == JSONObject.NULL }))
        }
        if (entries.length() == 0) throw IllegalArgumentException("No supported individual media items were found in this playlist.")
        val count = info.optInt("playlist_count", entries.length())
        return json(JSONObject()
            .put("mode", mode)
            .put("title", info.optString("title", "Untitled playlist"))
            .put("entries", entries)
            .put("totalEntries", count)
            .put("truncated", count > entries.length() || entries.length() >= 200))
    }

    private fun extractInfo(url: String): JSONObject {
        val request = YoutubeDLRequest(url).apply {
            addOption("--dump-single-json"); addOption("--skip-download")
            addOption("--no-warnings"); addOption("--no-playlist")
        }
        val response = YoutubeDL.getInstance().execute(request)
        return try { JSONObject(response.out) }
        catch (_: Exception) { throw IllegalStateException("The media service could not read information returned by yt-dlp. Try updating the app engine.") }
    }

    private fun updateEngine(): Response {
        val result = YoutubeDL.getInstance().updateYoutubeDL(appContext, YoutubeDL.UpdateChannel.STABLE)
        return json(JSONObject()
            .put("updated", result == YoutubeDL.UpdateStatus.DONE)
            .put("status", result?.name ?: "UNKNOWN")
            .put("version", YoutubeDL.getInstance().versionName(appContext)))
    }

    private fun download(body: JSONObject, soundCloudOnly: Boolean): Response {
        val rawUrl = body.optString("url")
        val url = if (soundCloudOnly) validateSoundCloudTrack(resolveSoundCloudShortLink(rawUrl)) else validateVideo(rawUrl)
        val mediaType = body.optString("mediaType", "video").lowercase()
        val audioFormat = body.optString("audioFormat", "mp3").lowercase()
        val soundCloudSource = body.optString("source", "original").lowercase()
        val streamAudio = soundCloudOnly && soundCloudSource == "stream"
        val resolution = body.optString("resolution", "1080").toIntOrNull() ?: 1080
        val fps = body.optString("fps").removeSuffix("fps").takeIf { it.isNotBlank() && it != "Any" }?.toIntOrNull()
        val container = body.optString("containerFormat", "auto").lowercase()
        val subtitles = body.optBoolean("includeSubtitles", false)
        val subtitleLanguage = body.optString("subtitleLanguage", "en")
        require(soundCloudOnly || mediaType in listOf("video", "audio")) { "Choose video or audio output." }
        require(!soundCloudOnly || soundCloudSource in listOf("original", "stream")) { "Choose a supported SoundCloud download source." }
        require(audioFormat in listOf("mp3", "m4a", "opus")) { "Choose a supported audio format." }
        // YouTube sometimes exposes non-standard heights (for example 718p).
        // The UI offers source-derived heights, so accept any practical cap.
        require(soundCloudOnly || resolution in 144..4320) { "Choose a supported video resolution." }
        require(soundCloudOnly || fps == null || fps in listOf(30, 60, 120)) { "Choose a supported frame rate." }
        require(soundCloudOnly || container in listOf("auto", "mp4", "mkv", "webm")) { "Choose a supported video container." }
        require(!subtitles || Regex("[A-Za-z]{2,3}(?:-[A-Za-z0-9]{2,8})?|all").matches(subtitleLanguage)) { "Choose a valid subtitle language." }

        val processId = UUID.randomUUID().toString()
        val folder = File(appContext.cacheDir, "sonic-downloads/$processId").apply { mkdirs() }
        val output = File(folder, "%(title).150B [%(id)s].%(ext)s").absolutePath
        fun buildRequest(androidVrFallback: Boolean): YoutubeDLRequest = YoutubeDLRequest(url).apply {
            addOption("--no-playlist"); addOption("--no-warnings"); addOption("--newline")
            addOption("-o", output); addOption("--print", "after_move:SONIC_OUTPUT:%(filepath)s")
            if (androidVrFallback && isYoutube(url)) {
                // This YouTube client currently avoids GVS PO-token requirements, which
                // can otherwise surface as a 403 after format selection on Android.
                addOption("--extractor-args", "youtube:player_client=android_vr")
            }
            if (soundCloudOnly) {
                if (streamAudio) {
                    addOption("--extract-audio"); addOption("--audio-format", audioFormat)
                    addOption("--audio-quality", "0"); addOption("--embed-metadata"); addOption("--embed-thumbnail")
                    addOption("-f", "bestaudio/best")
                } else {
                    addOption("-f", "download")
                }
            } else if (mediaType == "audio") {
                addOption("--extract-audio"); addOption("--audio-format", audioFormat)
                addOption("-f", "bestaudio/best")
            } else {
                if (container != "auto") { addOption("--remux-video", container) }
                if (subtitles) {
                    addOption("--write-subs"); addOption("--write-auto-subs"); addOption("--embed-subs")
                    addOption("--sub-langs", subtitleLanguage); addOption("--sub-format", "srt/best")
                }
                val fpsFilter = fps?.let { "[fps<=$it]" } ?: ""
                addOption("-f", "bestvideo[height<=$resolution]$fpsFilter+bestaudio/best[height<=$resolution]$fpsFilter/best[height<=$resolution]/best")
            }
        }

        val input = PipedInputStream(64 * 1024)
        val outputStream = PipedOutputStream(input)
        val response = newChunkedResponse(Response.Status.OK, "text/event-stream; charset=utf-8", input)
        response.addHeader("Cache-Control", "no-cache, no-transform")
        response.addHeader("X-Accel-Buffering", "no")
        activeProcesses[processId] = processId
        Thread {
            fun send(event: String, data: JSONObject) {
                outputStream.write("event: $event\ndata: ${data}\n\n".toByteArray(Charsets.UTF_8))
                outputStream.flush()
            }
            try {
                send("progress", JSONObject().put("percent", 0).put("stage", if (soundCloudOnly) "Checking SoundCloud download permission" else "Connecting to platform"))
                val progress = { percent: Float, eta: Long, _: String ->
                    if (percent >= 0f) {
                        send("progress", JSONObject().put("percent", percent).put("eta", eta)
                            .put("stage", if (percent < 100f) "Downloading media" else "Finalizing media"))
                    }
                }
                try {
                    YoutubeDL.getInstance().execute(buildRequest(false), processId, progress)
                } catch (error: Throwable) {
                    if (!isYoutube(url) || !error.message.orEmpty().contains("403")) throw error
                    // The selected default YouTube format was rejected. Retry once with
                    // YouTube's token-free Android VR client, which serves fewer videos
                    // but can provide a compatible stream for this video.
                    folder.listFiles()?.filter { it.isFile }?.forEach { it.delete() }
                    send("progress", JSONObject().put("percent", 0).put("stage", "Retrying with a compatible YouTube stream"))
                    YoutubeDL.getInstance().execute(buildRequest(true), processId, progress)
                }
                val file = folder.walkTopDown().firstOrNull { it.isFile && !it.name.endsWith(".part") }
                    ?: throw IllegalStateException("yt-dlp completed without creating a media file.")
                val ticket = UUID.randomUUID().toString()
                val now = System.currentTimeMillis()
                tickets.entries.removeIf { it.value.expiresAt <= now }
                tickets[ticket] = Ticket(file, now + 10 * 60 * 1000)
                send("complete", JSONObject().put("downloadUrl", "/download/$ticket").put("filename", file.name).put("expiresInSeconds", 600))
            } catch (error: Throwable) {
                YoutubeDL.getInstance().destroyProcessById(processId)
                runCatching { send("failure", JSONObject().put("error", friendlyError(error, soundCloudOnly, streamAudio))) }
                folder.deleteRecursively()
            } finally {
                activeProcesses.remove(processId)
                runCatching { outputStream.close() }
            }
        }.apply { name = "sonic-download-$processId"; isDaemon = true; start() }
        return response
    }

    private fun friendlyError(error: Throwable, music: Boolean, streamAudio: Boolean = false): String {
        val detail = (error.message ?: "").lineSequence()
            .map { it.trim() }
            .lastOrNull { it.isNotBlank() && !it.startsWith("WARNING:") && !it.startsWith("[debug]") }
            ?.take(300)
        if (music && streamAudio) return "SoundCloud did not provide downloadable audio for this public track. Premium, private, or restricted tracks are not supported."
        if (music) return "SoundCloud did not provide an original downloadable file for this track. The uploader must enable downloads."
        if (detail?.contains("403", ignoreCase = true) == true) {
            return "The platform denied this media request (HTTP 403). Refresh the link, try another quality, or update the on-device media engine in Settings before retrying."
        }
        return detail ?: "The media download failed. Check that the link is public and supported."
    }

    private fun validateVideo(value: String): String {
        val uri = checkedUri(value)
        val hosts = setOf(
            "youtube.com", "www.youtube.com", "m.youtube.com", "music.youtube.com", "youtu.be",
            "instagram.com", "www.instagram.com", "m.instagram.com",
            "snapchat.com", "www.snapchat.com", "story.snapchat.com",
            "tiktok.com", "www.tiktok.com", "m.tiktok.com", "vm.tiktok.com", "vt.tiktok.com",
            "x.com", "www.x.com", "mobile.x.com", "twitter.com", "www.twitter.com", "mobile.twitter.com", "t.co",
            "pinterest.com", "www.pinterest.com", "m.pinterest.com", "pin.it"
        )
        if (uri.host.lowercase().trimEnd('.') !in hosts) throw IllegalArgumentException("Unsupported platform URL. Use YouTube, Instagram, Snapchat, TikTok, X/Twitter, or Pinterest.")
        return uri.toString()
    }

    private fun validateSoundCloudTrack(value: String): String {
        val uri = checkedUri(value)
        val parts = uri.path.split('/').filter(String::isNotBlank)
        val blocked = setOf("sets", "albums", "likes", "reposts", "tracks", "stations", "search", "discover", "followers", "following")
        if (!isSoundCloudTrack(uri.toString()) || parts.size !in 2..3 || parts.first().lowercase() in blocked || parts.getOrNull(1)?.lowercase() in blocked) {
            throw IllegalArgumentException("Use an individual SoundCloud track URL. Playlists and profile pages are not supported.")
        }
        return uri.toString()
    }

    private fun resolveSoundCloudShortLink(value: String): String {
        val uri = checkedUri(value)
        if (uri.host.lowercase().trimEnd('.') != "on.soundcloud.com") return uri.toString()
        val parts = uri.path.split('/').filter(String::isNotBlank)
        require(uri.scheme == "https" && parts.size == 1 && parts[0].matches(Regex("[A-Za-z0-9_-]{6,128}"))) {
            "Enter a valid SoundCloud share link."
        }

        val connection = uri.toURL().openConnection() as HttpURLConnection
        val location = try {
            connection.instanceFollowRedirects = false
            connection.requestMethod = "HEAD"
            connection.connectTimeout = 8000
            connection.readTimeout = 8000
            connection.setRequestProperty("User-Agent", "Mozilla/5.0 SONIC Downloader")
            val status = connection.responseCode
            require(status in 300..399) { "SoundCloud did not return a track link for this share URL." }
            connection.getHeaderField("Location") ?: throw IllegalArgumentException("SoundCloud did not return a track link for this share URL.")
        } catch (error: IllegalArgumentException) {
            throw error
        } catch (_: Exception) {
            throw IllegalArgumentException("Could not open this SoundCloud share link. Check your connection or paste the full track URL.")
        } finally {
            connection.disconnect()
        }

        val destination = checkedUri(uri.resolve(location).toString())
        require(destination.scheme == "https" && isSoundCloudTrack(destination.toString())) {
            "This SoundCloud share link did not redirect to a supported SoundCloud page."
        }
        return destination.toString()
    }

    private fun isSoundCloudTrack(value: String): Boolean = runCatching {
        URI(value).host.lowercase().trimEnd('.') in setOf("soundcloud.com", "www.soundcloud.com", "m.soundcloud.com")
    }.getOrDefault(false)

    private fun isYoutube(value: String): Boolean = runCatching {
        URI(value).host.lowercase().trimEnd('.') in setOf("youtube.com", "www.youtube.com", "m.youtube.com", "music.youtube.com", "youtu.be")
    }.getOrDefault(false)

    private fun validatePlaylist(mode: String, value: String): String {
        val uri = checkedUri(value)
        val parts = uri.path.split('/').filter(String::isNotBlank)
        return if (mode == "music") {
            if (!isSoundCloudTrack(value) || parts.size != 3 || parts[1].lowercase() != "sets") {
                throw IllegalArgumentException("Use a SoundCloud set URL in the form soundcloud.com/artist/sets/name.")
            }
            uri.toString()
        } else {
            if (!isYoutube(value) || uri.rawQuery?.split('&')?.any { it.substringBefore('=') == "list" && it.substringAfter('=', "").isNotBlank() } != true) {
                throw IllegalArgumentException("Use a YouTube playlist URL containing a playlist ID.")
            }
            uri.toString()
        }
    }

    private fun checkedUri(value: String): URI {
        require(value.length in 1..2048) { "Enter a valid public media URL." }
        val uri = runCatching { URI(value.trim()) }.getOrNull() ?: throw IllegalArgumentException("Enter a valid public media URL.")
        require(uri.scheme in listOf("http", "https") && !uri.host.isNullOrBlank()) { "Only public HTTP and HTTPS URLs are supported." }
        require(uri.userInfo == null && uri.port == -1) { "URL credentials and custom ports are not allowed." }
        return uri
    }

    private fun asset(path: String): Response {
        val safePath = path.removePrefix("/")
        if (safePath.contains("..") || safePath.contains('\\')) return jsonError("File not found.", Response.Status.NOT_FOUND)
        val stream = runCatching { appContext.assets.open("www/$safePath") }.getOrNull()
            ?: return jsonError("App interface assets are missing. Rebuild the Android app bundle.", Response.Status.NOT_FOUND)
        val mime = when (safePath.substringAfterLast('.', "").lowercase()) {
            "html" -> "text/html; charset=utf-8"; "js" -> "application/javascript; charset=utf-8"
            "css" -> "text/css; charset=utf-8"; "svg" -> "image/svg+xml"; "png" -> "image/png"
            "jpg", "jpeg" -> "image/jpeg"; "webp" -> "image/webp"; "woff2" -> "font/woff2"
            "ico" -> "image/x-icon"; "json" -> "application/json; charset=utf-8"
            else -> "application/octet-stream"
        }
        return newChunkedResponse(Response.Status.OK, mime, stream)
    }

    private fun json(value: JSONObject): Response = newFixedLengthResponse(Response.Status.OK, "application/json; charset=utf-8", value.toString())
    private fun jsonError(message: String, status: Response.IStatus): Response = newFixedLengthResponse(status, "application/json; charset=utf-8", JSONObject().put("error", message).toString())

    companion object { const val PORT = 47631 }
}

