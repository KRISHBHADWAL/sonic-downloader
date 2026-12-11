package com.sonicdownloader.mobile

import android.app.Activity
import android.app.NotificationChannel
import android.app.NotificationManager
import android.content.ContentValues
import android.content.BroadcastReceiver
import android.content.ClipboardManager
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.provider.MediaStore
import android.content.ContentUris
import android.content.pm.PackageManager
import android.webkit.JavascriptInterface
import android.webkit.WebChromeClient
import android.webkit.WebView
import android.webkit.WebViewClient
import android.webkit.WebResourceRequest
import com.yausername.ffmpeg.FFmpeg
import com.yausername.youtubedl_android.YoutubeDL
import com.yausername.youtubedl_android.YoutubeDLException
import org.json.JSONObject
import androidx.core.app.NotificationCompat
import androidx.core.splashscreen.SplashScreen.Companion.installSplashScreen
import java.util.Date
import org.json.JSONArray
import java.net.URL

class MainActivity : Activity() {
    private lateinit var webView: WebView
    private lateinit var api: LocalApiServer
    private lateinit var appUpdater: AppUpdater
    private var updateReceiverRegistered = false
    private val updateResultReceiver = object : BroadcastReceiver() {
        override fun onReceive(context: Context, intent: Intent) {
            dispatchAppUpdateEvent(JSONObject()
                .put("type", intent.getStringExtra(AppUpdateInstallReceiver.EXTRA_TYPE) ?: "install-failed")
                .put("message", intent.getStringExtra(AppUpdateInstallReceiver.EXTRA_MESSAGE) ?: "Android installer status changed."))
        }
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        installSplashScreen()
        super.onCreate(savedInstanceState)
        window.statusBarColor = android.graphics.Color.rgb(9, 14, 24)
        window.navigationBarColor = android.graphics.Color.rgb(9, 14, 24)
        try {
            YoutubeDL.getInstance().init(applicationContext)
            FFmpeg.getInstance().init(applicationContext)
        } catch (error: YoutubeDLException) {
            android.widget.Toast.makeText(this, "Media engine could not start: ${error.message}", android.widget.Toast.LENGTH_LONG).show()
        }
        if (TorrentTaskStore.list(this).any { it.status == "queued" || it.status == "downloading" }) {
            runCatching { startForegroundService(Intent(this, TorrentDownloadService::class.java)) }
        }

        api = LocalApiServer(this)
        try {
            api.start(10_000, false)
        } catch (error: Exception) {
            android.widget.Toast.makeText(this, "Local media service could not start: ${error.message}", android.widget.Toast.LENGTH_LONG).show()
            finish(); return
        }

        appUpdater = AppUpdater(this, ::dispatchAppUpdateEvent)
        webView = WebView(this).apply {
            setBackgroundColor(android.graphics.Color.rgb(9, 14, 24))
            settings.javaScriptEnabled = true
            settings.domStorageEnabled = true
            settings.allowFileAccess = false
            settings.allowContentAccess = false
            settings.javaScriptCanOpenWindowsAutomatically = false
            webChromeClient = WebChromeClient()
            webViewClient = object : WebViewClient() {
                override fun shouldOverrideUrlLoading(view: WebView?, request: WebResourceRequest?): Boolean =
                    handleWebNavigation(request?.url)

                @Suppress("DEPRECATION")
                override fun shouldOverrideUrlLoading(view: WebView?, url: String?): Boolean =
                    handleWebNavigation(url?.let(Uri::parse))
            }
            addJavascriptInterface(AndroidDownloads(api), "sonicAndroidDownloads")
            loadUrl("http://127.0.0.1:47631/")
        }
        setContentView(webView)
        val updateFilter = IntentFilter(AppUpdateInstallReceiver.ACTION_UPDATE_RESULT)
        if (Build.VERSION.SDK_INT >= 33) {
            registerReceiver(updateResultReceiver, updateFilter, Context.RECEIVER_NOT_EXPORTED)
        } else {
            @Suppress("DEPRECATION")
            registerReceiver(updateResultReceiver, updateFilter)
        }
        updateReceiverRegistered = true
    }

    private fun dispatchAppUpdateEvent(event: JSONObject) {
        if (!::webView.isInitialized || isFinishing || isDestroyed) return
        val serialized = JSONObject.quote(event.toString())
        webView.evaluateJavascript(
            "window.dispatchEvent(new CustomEvent('sonic-app-update', { detail: JSON.parse($serialized) }));",
            null
        )
    }

    private fun handleWebNavigation(uri: Uri?): Boolean {
        if (uri == null) return false
        if (uri.scheme == "http" && uri.host == "127.0.0.1" && uri.port == 47631) return false
        if (uri.scheme == "https" || uri.scheme == "http") {
            runCatching { startActivity(Intent(Intent.ACTION_VIEW, uri)) }
            return true
        }
        return true
    }

    override fun onBackPressed() {
        if (::webView.isInitialized && webView.canGoBack()) webView.goBack() else super.onBackPressed()
    }

    override fun onDestroy() {
        if (updateReceiverRegistered) unregisterReceiver(updateResultReceiver)
        if (::appUpdater.isInitialized) appUpdater.close()
        if (::webView.isInitialized) webView.destroy()
        if (::api.isInitialized) api.stop()
        super.onDestroy()
    }

    private inner class AndroidDownloads(private val localApi: LocalApiServer) {
        @JavascriptInterface
        fun getAppVersion(): String = this@MainActivity.packageManager
            .getPackageInfo(this@MainActivity.packageName, 0).versionName.orEmpty()

        @JavascriptInterface
        fun checkAppUpdate() = appUpdater.check()

        @JavascriptInterface
        fun downloadAppUpdate() = appUpdater.download()

        @JavascriptInterface
        fun installAppUpdate() = appUpdater.install()

        @JavascriptInterface
        fun getApiToken(): String = localApi.apiToken

        @JavascriptInterface
        fun readClipboard(): String = runCatching {
            val clipboard = getSystemService(CLIPBOARD_SERVICE) as ClipboardManager
            clipboard.primaryClip?.getItemAt(0)?.coerceToText(this@MainActivity)?.toString().orEmpty()
        }.getOrDefault("")

        @JavascriptInterface
        fun requestNotifications(): Boolean {
            if (Build.VERSION.SDK_INT >= 33 && checkSelfPermission(android.Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) {
                runOnUiThread { requestPermissions(arrayOf(android.Manifest.permission.POST_NOTIFICATIONS), 741) }
            }
            return true
        }

        @JavascriptInterface
        fun notify(title: String, message: String): Boolean = runCatching {
            if (Build.VERSION.SDK_INT >= 33 && checkSelfPermission(android.Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) return false
            val manager = getSystemService(NOTIFICATION_SERVICE) as NotificationManager
            if (Build.VERSION.SDK_INT >= 26) manager.createNotificationChannel(NotificationChannel("sonic-downloads", "SONIC downloads", NotificationManager.IMPORTANCE_DEFAULT))
            val notification = NotificationCompat.Builder(this@MainActivity, "sonic-downloads")
                .setSmallIcon(android.R.drawable.stat_sys_download_done)
                .setContentTitle(title).setContentText(message).setAutoCancel(true).build()
            manager.notify(System.currentTimeMillis().toInt(), notification)
            true
        }.getOrDefault(false)

        @JavascriptInterface
        fun listSavedDownloads(): String = runCatching {
            val rows = JSONArray()
            val projection = arrayOf(MediaStore.MediaColumns._ID, MediaStore.MediaColumns.DISPLAY_NAME,
                MediaStore.MediaColumns.SIZE, MediaStore.MediaColumns.DATE_MODIFIED, MediaStore.MediaColumns.RELATIVE_PATH)
            val cursor = contentResolver.query(MediaStore.Downloads.EXTERNAL_CONTENT_URI, projection,
                "${MediaStore.MediaColumns.RELATIVE_PATH} = ?", arrayOf("Download/Sonic/"), "${MediaStore.MediaColumns.DATE_MODIFIED} DESC")
            cursor?.use {
                while (it.moveToNext()) {
                    val id = it.getLong(it.getColumnIndexOrThrow(MediaStore.MediaColumns._ID))
                    val name = it.getString(it.getColumnIndexOrThrow(MediaStore.MediaColumns.DISPLAY_NAME)) ?: "media"
                    val size = it.getLong(it.getColumnIndexOrThrow(MediaStore.MediaColumns.SIZE))
                    val modified = it.getLong(it.getColumnIndexOrThrow(MediaStore.MediaColumns.DATE_MODIFIED))
                    val uri = ContentUris.withAppendedId(MediaStore.Downloads.EXTERNAL_CONTENT_URI, id)
                    rows.put(org.json.JSONObject().put("id", uri.toString()).put("filename", name).put("size", size)
                        .put("savedAt", Date(modified * 1000).toInstant().toString()).put("exists", true))
                }
            }
            rows.toString()
        }.getOrDefault("[]")

        @JavascriptInterface
        fun openSavedDownload(id: String): Boolean = runCatching {
            val uri = Uri.parse(id)
            require(uri.scheme == "content")
            val mime = contentResolver.getType(uri) ?: "*/*"
            startActivity(Intent(Intent.ACTION_VIEW).setDataAndType(uri, mime).addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION))
            true
        }.getOrDefault(false)

        @JavascriptInterface
        fun playSavedDownload(id: String): Boolean = runCatching {
            val uri = Uri.parse(id)
            require(uri.scheme == "content" && uri.authority == "media") { "This saved file cannot be played in Sonic." }
            val projection = arrayOf(MediaStore.MediaColumns.DISPLAY_NAME, MediaStore.MediaColumns.RELATIVE_PATH)
            val details = contentResolver.query(uri, projection, null, null, null)?.use { cursor ->
                if (!cursor.moveToFirst()) null else Pair(
                    cursor.getString(cursor.getColumnIndexOrThrow(MediaStore.MediaColumns.DISPLAY_NAME)) ?: "media",
                    cursor.getString(cursor.getColumnIndexOrThrow(MediaStore.MediaColumns.RELATIVE_PATH)) ?: ""
                )
            } ?: error("This saved file is no longer available.")
            require(details.second == "Download/Sonic/") { "Sonic can only play files from its own library." }
            val extension = details.first.substringAfterLast('.', "").lowercase()
            val audio = extension in setOf("mp3", "m4a", "opus", "ogg", "oga", "wav", "aac", "flac")
            require(audio || extension in setOf("mp4", "m4v", "mov", "webm", "mkv", "3gp")) {
                "This file format is not supported by the Sonic player."
            }
            val launch = Intent(this@MainActivity, PlayerActivity::class.java)
                .setData(uri)
                .putExtra(PlayerActivity.EXTRA_TITLE, details.first)
                .putExtra(PlayerActivity.EXTRA_IS_AUDIO, audio)
                .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
            runOnUiThread { startActivity(launch) }
            true
        }.getOrDefault(false)

        @JavascriptInterface
        fun listManagedDownloads(): String = runCatching { ManagedDownloadStore.serialized(this@MainActivity) }.getOrDefault("[]")

        @JavascriptInterface
        fun listTorrents(): String = runCatching { TorrentTaskStore.serialized(this@MainActivity) }.getOrDefault("[]")

        @JavascriptInterface
        fun enqueueTorrent(source: String): String = runCatching {
            val value = source.trim()
            require(value.startsWith("magnet:", true) || URL(value).protocol in setOf("http", "https")) { "Enter a magnet link or torrent URL." }
            TorrentDownloadService.enqueue(this@MainActivity, value)
            JSONObject().put("ok", true).toString()
        }.getOrElse { JSONObject().put("ok", false).put("error", it.message ?: "Could not add that torrent.").toString() }

        @JavascriptInterface
        fun controlTorrent(id: String, action: String): Boolean = runCatching {
            require(id.matches(Regex("[A-Fa-f0-9-]{36}")))
            TorrentDownloadService.control(this@MainActivity, id, action)
            true
        }.getOrDefault(false)

        @JavascriptInterface
        fun openDownloadBrowser(url: String = ""): Boolean = runCatching {
            runOnUiThread {
                val intent = Intent(this@MainActivity, DownloadBrowserActivity::class.java)
                if (url.isNotBlank()) intent.putExtra(DownloadBrowserActivity.EXTRA_URL, url)
                startActivity(intent)
            }
            true
        }.getOrDefault(false)

        @JavascriptInterface
        fun enqueueManagedDownload(url: String, filename: String, scheduledAt: Long): String = runCatching {
            val id = ManagedDownloadStore.add(this@MainActivity, url, filename, scheduledAt)
            DirectDownloadService.start(this@MainActivity, id)
            JSONObject().put("ok", true).put("id", id).toString()
        }.getOrElse { JSONObject().put("ok", false).put("error", it.message ?: "Could not add that download.").toString() }

        @JavascriptInterface
        fun controlManagedDownload(id: String, action: String): Boolean = runCatching {
            require(id.matches(Regex("[A-Fa-f0-9-]{36}")))
            val serviceAction = when (action) {
                "pause" -> DirectDownloadService.ACTION_PAUSE
                "resume" -> DirectDownloadService.ACTION_RESUME
                "retry" -> DirectDownloadService.ACTION_RETRY
                "cancel" -> DirectDownloadService.ACTION_CANCEL
                "remove" -> DirectDownloadService.ACTION_REMOVE
                else -> error("Unknown download action.")
            }
            DirectDownloadService.start(this@MainActivity, id, serviceAction)
            true
        }.getOrDefault(false)

        @JavascriptInterface
        fun deleteSavedDownload(id: String): String = runCatching {
            val uri = Uri.parse(id)
            require(uri.scheme == "content")
            val deleted = contentResolver.delete(uri, null, null) > 0
            JSONObject().put("cancelled", !deleted).put("fileMissing", !deleted).toString()
        }.getOrElse { JSONObject().put("cancelled", true).put("error", it.message ?: "Could not delete the file.").toString() }

        @JavascriptInterface
        fun saveDownload(downloadUrl: String, preferredName: String): String {
            return try {
                val uri = URL(downloadUrl)
                require(uri.protocol == "http" && uri.host == "127.0.0.1" && uri.port == 47631) { "Invalid local download link." }
                val ticket = uri.path.substringAfterLast('/')
                require(ticket.matches(Regex("[A-Za-z0-9-]{16,80}"))) { "Invalid download ticket." }
                val file = localApi.consumeTicket(ticket) ?: error("This download link has expired.")
                val name = cleanFilename(preferredName.ifBlank { file.name })
                val mime = mimeType(name)
                val values = ContentValues().apply {
                    put(MediaStore.MediaColumns.DISPLAY_NAME, name)
                    put(MediaStore.MediaColumns.MIME_TYPE, mime)
                    if (Build.VERSION.SDK_INT >= 29) put(MediaStore.MediaColumns.RELATIVE_PATH, "Download/Sonic")
                    if (Build.VERSION.SDK_INT >= 29) put(MediaStore.MediaColumns.IS_PENDING, 1)
                }
                val savedUri = contentResolver.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, values)
                    ?: error("Android could not create the destination file.")
                try {
                    contentResolver.openOutputStream(savedUri)?.use { out -> file.inputStream().use { it.copyTo(out) } }
                        ?: error("Android could not write the downloaded file.")
                    if (Build.VERSION.SDK_INT >= 29) {
                        contentResolver.update(savedUri, ContentValues().apply { put(MediaStore.MediaColumns.IS_PENDING, 0) }, null, null)
                    }
                    file.delete(); file.parentFile?.delete()
                    JSONObject().put("saved", true).put("filename", name).toString()
                } catch (error: Throwable) {
                    contentResolver.delete(savedUri, null, null)
                    throw error
                }
            } catch (error: Throwable) {
                JSONObject().put("saved", false).put("error", error.message ?: "The download could not be saved to this phone.").toString()
            }
        }
    }

    private fun cleanFilename(value: String): String = value
        .replace(Regex("[\\\\/:*?\"<>|\\p{Cntrl}]"), "_")
        .trim().take(180).ifBlank { "sonic-download" }

    private fun mimeType(name: String): String = when (name.substringAfterLast('.', "").lowercase()) {
        "mp4", "m4v" -> "video/mp4"; "webm" -> "video/webm"; "mkv" -> "video/x-matroska"
        "mp3" -> "audio/mpeg"; "m4a" -> "audio/mp4"; "opus" -> "audio/opus"
        else -> "application/octet-stream"
    }
}

