package com.sonicdownloader.mobile

import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.os.Build
import android.os.IBinder
import androidx.core.app.NotificationCompat
import androidx.core.app.ServiceCompat
import org.json.JSONArray
import org.json.JSONObject
import org.libtorrent4j.SessionManager
import org.libtorrent4j.TorrentFlags
import org.libtorrent4j.TorrentHandle
import org.libtorrent4j.TorrentInfo
import org.libtorrent4j.swig.torrent_flags_t
import java.io.File
import java.net.HttpURLConnection
import java.net.URL
import java.util.UUID
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit

internal data class TorrentTask(val id: String, val source: String, val name: String, val status: String, val progress: Int, val error: String = "") {
    fun json() = JSONObject().put("id", id).put("source", source).put("name", name).put("status", status).put("progress", progress).put("error", error)
    companion object { fun from(j: JSONObject) = TorrentTask(j.optString("id"), j.optString("source"), j.optString("name", "Torrent"), j.optString("status", "queued"), j.optInt("progress"), j.optString("error")) }
}

internal object TorrentTaskStore {
    private const val PREFS = "sonic_torrent_tasks"
    fun list(c: Context): List<TorrentTask> = runCatching {
        val a = JSONArray(c.getSharedPreferences(PREFS, 0).getString("tasks", "[]"))
        (0 until a.length()).map { TorrentTask.from(a.getJSONObject(it)) }
    }.getOrDefault(emptyList())
    fun serialized(c: Context) = JSONArray().apply { list(c).forEach { put(it.json()) } }.toString()
    @Synchronized fun put(c: Context, task: TorrentTask) { val next = list(c).filterNot { it.id == task.id } + task; save(c, next) }
    @Synchronized fun remove(c: Context, id: String) = save(c, list(c).filterNot { it.id == id })
    private fun save(c: Context, tasks: List<TorrentTask>) { c.getSharedPreferences(PREFS, 0).edit().putString("tasks", JSONArray().apply { tasks.forEach { put(it.json()) } }.toString()).apply() }
}

class TorrentDownloadService : Service() {
    private val io = Executors.newSingleThreadExecutor()
    private val updates = Executors.newSingleThreadScheduledExecutor()
    private val handles = ConcurrentHashMap<String, TorrentHandle>()
    private var session: SessionManager? = null

    override fun onCreate() {
        super.onCreate()
        val manager = getSystemService(NOTIFICATION_SERVICE) as NotificationManager
        if (Build.VERSION.SDK_INT >= 26) manager.createNotificationChannel(NotificationChannel(CHANNEL, "Torrent downloads", NotificationManager.IMPORTANCE_LOW))
        ServiceCompat.startForeground(this, NOTIFICATION, notification("Torrent manager ready"), ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC)
        io.execute {
            runCatching {
                session = SessionManager().also { it.start() }
                TorrentTaskStore.list(this).filter { it.status == "downloading" || it.status == "queued" }.forEach { addTask(it) }
            }.onFailure { error -> TorrentTaskStore.list(this).filter { it.status == "queued" }.forEach { TorrentTaskStore.put(this, it.copy(status = "failed", error = error.message ?: "Torrent engine could not start.")) } }
        }
        updates.scheduleWithFixedDelay({ refreshProgress() }, 1, 1, TimeUnit.SECONDS)
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        val id = intent?.getStringExtra(EXTRA_ID)
        when (intent?.action) {
            ACTION_ADD -> { val source = intent.getStringExtra(EXTRA_SOURCE).orEmpty(); if (source.isNotBlank()) { val task = TorrentTask(UUID.randomUUID().toString(), source, sourceName(source), "queued", 0); TorrentTaskStore.put(this, task); io.execute { addTask(task) } } }
            ACTION_PAUSE -> id?.let { io.execute { handles[it]?.pause(); TorrentTaskStore.list(this).firstOrNull { t -> t.id == it }?.let { task -> TorrentTaskStore.put(this, task.copy(status = "paused")) } } }
            ACTION_RESUME -> id?.let { io.execute { TorrentTaskStore.list(this).firstOrNull { t -> t.id == it }?.let { task ->
                val handle = handles[it]
                if (handle != null && handle.isValid) { handle.resume(); TorrentTaskStore.put(this, task.copy(status = "downloading", error = "")) }
                else addTask(task.copy(status = "queued", error = ""))
            } } }
            ACTION_CANCEL, ACTION_REMOVE -> id?.let { io.execute {
                handles.remove(it)?.let { handle -> session?.remove(handle) }
                File(filesDir, "torrent-downloads/$it").deleteRecursively()
                if (intent.action == ACTION_REMOVE) TorrentTaskStore.remove(this, it)
                else TorrentTaskStore.list(this).firstOrNull { task -> task.id == it }?.let { task -> TorrentTaskStore.put(this, task.copy(status = "cancelled")) }
            } }
        }
        return START_STICKY
    }

    private fun addTask(task: TorrentTask) {
        val active = session ?: run { TorrentTaskStore.put(this, task.copy(status = "failed", error = "Torrent engine is unavailable.")); return }
        try {
            val root = File(filesDir, "torrent-downloads/${task.id}").apply { mkdirs() }
            val hash = if (task.source.startsWith("magnet:", true)) {
                val magnet = org.libtorrent4j.AddTorrentParams.parseMagnetUri(task.source)
                active.download(task.source, root, torrent_flags_t())
                magnet.getInfoHashes().getBest()
            } else {
                val meta = if (task.source.startsWith("file://")) File(java.net.URI(task.source)) else downloadTorrentDescriptor(task.source, root)
                val info = TorrentInfo(meta)
                active.download(info, root)
                info.infoHash()
            }
            var handle: TorrentHandle? = null
            repeat(30) { if (handle == null) { handle = active.find(hash); if (handle == null) Thread.sleep(300) } }
            if (handle == null || handle?.isValid != true) error("Torrent was accepted, but its session handle was not available yet. Retry it from the torrent queue.")
            handles[task.id] = handle!!
            TorrentTaskStore.put(this, task.copy(status = "downloading", error = ""))
        } catch (error: Throwable) {
            TorrentTaskStore.put(this, task.copy(status = "failed", error = error.message ?: "Could not add this torrent."))
        }
    }

    private fun downloadTorrentDescriptor(source: String, root: File): File {
        val connection = URL(source).openConnection() as HttpURLConnection
        connection.connectTimeout = 20_000; connection.readTimeout = 30_000; connection.instanceFollowRedirects = true
        try { connection.connect(); require(connection.responseCode in 200..299) { "Torrent link returned HTTP ${connection.responseCode}." }; val target = File(root, "source.torrent"); connection.inputStream.use { input -> target.outputStream().use { input.copyTo(it) } }; return target }
        finally { connection.disconnect() }
    }

    private fun refreshProgress() {
        handles.forEach { (id, handle) -> runCatching {
            val previous = TorrentTaskStore.list(this).firstOrNull { it.id == id } ?: return@runCatching
            if (previous.status == "completed") return@runCatching
            val status = handle.status()
            val progress = (status.progress() * 100).toInt().coerceIn(0, 100)
            val finished = progress >= 100
            TorrentTaskStore.put(this, previous.copy(name = status.name().ifBlank { previous.name }, status = if (finished) "completed" else previous.status, progress = progress))
            if (finished) exportFiles(File(filesDir, "torrent-downloads/$id"))
        } }
        val running = TorrentTaskStore.list(this).count { it.status == "downloading" }
        (getSystemService(NOTIFICATION_SERVICE) as NotificationManager).notify(NOTIFICATION, notification("$running torrent download(s) active"))
    }

    private fun exportFiles(root: File) {
        root.walkTopDown().filter { it.isFile && it.extension != "torrent" }.forEach { file -> runCatching {
            val name = file.name.replace(Regex("[\\\\/:*?\"<>|]"), "_")
            val values = android.content.ContentValues().apply { put(android.provider.MediaStore.MediaColumns.DISPLAY_NAME, name); put(android.provider.MediaStore.MediaColumns.MIME_TYPE, android.webkit.MimeTypeMap.getSingleton().getMimeTypeFromExtension(file.extension.lowercase()) ?: "application/octet-stream"); put(android.provider.MediaStore.MediaColumns.RELATIVE_PATH, "Download/Sonic"); put(android.provider.MediaStore.MediaColumns.IS_PENDING, 1) }
            val uri = contentResolver.insert(android.provider.MediaStore.Downloads.EXTERNAL_CONTENT_URI, values) ?: return@runCatching
            contentResolver.openOutputStream(uri)?.use { out -> file.inputStream().use { it.copyTo(out) } }
            contentResolver.update(uri, android.content.ContentValues().apply { put(android.provider.MediaStore.MediaColumns.IS_PENDING, 0) }, null, null)
        } }
    }

    private fun notification(message: String) = NotificationCompat.Builder(this, CHANNEL).setSmallIcon(android.R.drawable.stat_sys_download).setContentTitle("SONIC torrent manager").setContentText(message).setOngoing(true).build()
    private fun sourceName(source: String) = runCatching { UriName.name(source) }.getOrDefault("Torrent")
    override fun onBind(intent: Intent?): IBinder? = null
    override fun onDestroy() { updates.shutdownNow(); io.shutdownNow(); session?.stop(); super.onDestroy() }

    companion object {
        private const val CHANNEL = "sonic-torrents"; private const val NOTIFICATION = 8132
        private const val EXTRA_SOURCE = "torrent_source"; private const val EXTRA_ID = "torrent_id"
        private const val ACTION_ADD = "com.sonicdownloader.torrent.ADD"; private const val ACTION_PAUSE = "com.sonicdownloader.torrent.PAUSE"; private const val ACTION_RESUME = "com.sonicdownloader.torrent.RESUME"; private const val ACTION_CANCEL = "com.sonicdownloader.torrent.CANCEL"; private const val ACTION_REMOVE = "com.sonicdownloader.torrent.REMOVE"
        fun enqueue(context: Context, source: String) = context.startForegroundService(Intent(context, TorrentDownloadService::class.java).setAction(ACTION_ADD).putExtra(EXTRA_SOURCE, source))
        fun enqueueTorrentFileUrl(context: Context, source: String) = enqueue(context, source)
        fun control(context: Context, id: String, action: String) { val mapped = when (action) { "pause" -> ACTION_PAUSE; "resume" -> ACTION_RESUME; "cancel" -> ACTION_CANCEL; "remove" -> ACTION_REMOVE; else -> return }; context.startForegroundService(Intent(context, TorrentDownloadService::class.java).setAction(mapped).putExtra(EXTRA_ID, id)) }
    }
}

private object UriName { fun name(raw: String): String = if (raw.startsWith("magnet:", true)) UriDecode.decode(raw.substringAfter("dn=", "Torrent").substringBefore('&')) else URL(raw).path.substringAfterLast('/').ifBlank { "Torrent" }.removeSuffix(".torrent") }
private object UriDecode { fun decode(raw: String) = java.net.URLDecoder.decode(raw, "UTF-8") }

