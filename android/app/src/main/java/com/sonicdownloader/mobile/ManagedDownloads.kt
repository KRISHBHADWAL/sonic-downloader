package com.sonicdownloader.mobile

import android.app.AlarmManager
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.BroadcastReceiver
import android.content.ContentValues
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.net.Uri
import android.os.Build
import android.os.IBinder
import android.os.PowerManager
import android.provider.MediaStore
import android.webkit.MimeTypeMap
import android.webkit.URLUtil
import androidx.core.app.NotificationCompat
import androidx.core.app.ServiceCompat
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.io.FileOutputStream
import java.net.HttpURLConnection
import java.net.URL
import java.util.UUID
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit

internal data class ManagedDownload(
    val id: String,
    val url: String,
    val filename: String,
    val status: String,
    val bytes: Long,
    val total: Long,
    val category: String,
    val scheduledAt: Long,
    val error: String = "",
    val contentUri: String = "",
    val createdAt: Long = System.currentTimeMillis()
) {
    fun json() = JSONObject().put("id", id).put("url", url).put("filename", filename)
        .put("status", status).put("bytes", bytes).put("total", total).put("category", category)
        .put("scheduledAt", scheduledAt).put("error", error).put("contentUri", contentUri)
        .put("createdAt", createdAt)

    companion object {
        fun from(json: JSONObject) = ManagedDownload(
            id = json.optString("id"), url = json.optString("url"), filename = json.optString("filename"),
            status = json.optString("status", "queued"), bytes = json.optLong("bytes"), total = json.optLong("total"),
            category = json.optString("category", "other"), scheduledAt = json.optLong("scheduledAt"),
            error = json.optString("error"), contentUri = json.optString("contentUri"), createdAt = json.optLong("createdAt", System.currentTimeMillis())
        )
    }
}

internal object ManagedDownloadStore {
    private const val PREFS = "sonic_managed_downloads"
    private const val TASKS = "tasks"
    private val lock = Any()

    fun list(context: Context): List<ManagedDownload> = synchronized(lock) {
        val raw = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).getString(TASKS, "[]") ?: "[]"
        runCatching {
            val array = JSONArray(raw)
            (0 until array.length()).mapNotNull { index -> runCatching { ManagedDownload.from(array.getJSONObject(index)) }.getOrNull() }
                .sortedByDescending { it.createdAt }
        }.getOrDefault(emptyList())
    }

    fun serialized(context: Context): String = JSONArray().apply { list(context).forEach { put(it.json()) } }.toString()

    fun add(context: Context, url: String, preferredName: String, scheduledAt: Long): String {
        val normalized = URL(url.trim())
        require(normalized.protocol.equals("http", true) || normalized.protocol.equals("https", true)) { "Use an HTTP or HTTPS file link." }
        require(normalized.userInfo == null) { "Links with embedded usernames or passwords are not accepted." }
        val id = UUID.randomUUID().toString()
        val fallback = URLUtil.guessFileName(normalized.toString(), null, null).ifBlank { "download" }
        val filename = cleanName(preferredName.ifBlank { fallback })
        val scheduled = scheduledAt > System.currentTimeMillis() + 5_000
        val task = ManagedDownload(id, normalized.toString(), filename, if (scheduled) "scheduled" else "queued", 0, 0, categoryFor(filename), if (scheduled) scheduledAt else 0)
        synchronized(lock) { write(context, listUnsafe(context) + task) }
        if (scheduled) schedule(context, task)
        return id
    }

    fun update(context: Context, id: String, transform: (ManagedDownload) -> ManagedDownload): ManagedDownload? = synchronized(lock) {
        var updated: ManagedDownload? = null
        val next = listUnsafe(context).map { task -> if (task.id == id) transform(task).also { updated = it } else task }
        write(context, next)
        updated
    }

    fun remove(context: Context, id: String) = synchronized(lock) {
        write(context, listUnsafe(context).filterNot { it.id == id })
        File(context.filesDir, "managed-downloads/$id.part").delete()
        cancelAlarm(context, id)
    }

    fun schedule(context: Context, task: ManagedDownload) {
        val alarm = context.getSystemService(Context.ALARM_SERVICE) as AlarmManager
        val intent = Intent(context, ManagedDownloadAlarmReceiver::class.java).putExtra("taskId", task.id)
        val pending = PendingIntent.getBroadcast(context, task.id.hashCode(), intent, PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE)
        alarm.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, task.scheduledAt, pending)
    }

    private fun cancelAlarm(context: Context, id: String) {
        val intent = Intent(context, ManagedDownloadAlarmReceiver::class.java).putExtra("taskId", id)
        val pending = PendingIntent.getBroadcast(context, id.hashCode(), intent, PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE)
        (context.getSystemService(Context.ALARM_SERVICE) as AlarmManager).cancel(pending)
    }

    private fun listUnsafe(context: Context): List<ManagedDownload> {
        val raw = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).getString(TASKS, "[]") ?: "[]"
        val array = JSONArray(raw)
        return (0 until array.length()).mapNotNull { runCatching { ManagedDownload.from(array.getJSONObject(it)) }.getOrNull() }
    }

    private fun write(context: Context, tasks: List<ManagedDownload>) {
        context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit()
            .putString(TASKS, JSONArray().apply { tasks.forEach { put(it.json()) } }.toString()).commit()
    }

    private fun cleanName(value: String) = value.replace(Regex("[\\\\/:*?\"<>|\\p{Cntrl}]"), "_").trim().take(180).ifBlank { "download" }
    private fun categoryFor(name: String): String = when (name.substringAfterLast('.', "").lowercase()) {
        "mp3", "m4a", "aac", "ogg", "opus", "flac", "wav" -> "audio"
        "mp4", "m4v", "mov", "webm", "mkv", "avi", "3gp" -> "video"
        "jpg", "jpeg", "png", "gif", "webp", "svg", "bmp" -> "images"
        "zip", "rar", "7z", "gz", "tar", "bz2", "xz" -> "archives"
        "pdf", "doc", "docx", "txt", "rtf", "xls", "xlsx", "ppt", "pptx", "epub" -> "documents"
        else -> "other"
    }
}

class ManagedDownloadAlarmReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent?) {
        val taskId = intent?.getStringExtra("taskId") ?: return
        ManagedDownloadStore.update(context, taskId) { if (it.status == "scheduled") it.copy(status = "queued", scheduledAt = 0) else it }
        DirectDownloadService.start(context)
    }
}

class DirectDownloadService : Service() {
    private val workers = Executors.newFixedThreadPool(2)
    private val active = ConcurrentHashMap.newKeySet<String>()
    private val connections = ConcurrentHashMap<String, HttpURLConnection>()
    private val workerLock = Any()
    private var wakeLock: PowerManager.WakeLock? = null

    override fun onCreate() {
        super.onCreate()
        channel()
        ManagedDownloadStore.list(this).filter { it.status == "downloading" }.forEach { task ->
            ManagedDownloadStore.update(this, task.id) { it.copy(status = "queued", error = "Resuming after app restart.") }
        }
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        startAsForeground()
        val id = intent?.getStringExtra(EXTRA_ID)
        when (intent?.action) {
            ACTION_PAUSE -> id?.let { control(it, "paused") }
            ACTION_CANCEL -> id?.let { control(it, "cancelled") }
            ACTION_RESUME, ACTION_RETRY -> id?.let { ManagedDownloadStore.update(this, it) { task -> task.copy(status = "queued", error = "", scheduledAt = 0) } }
            ACTION_REMOVE -> id?.let { control(it, "cancelled"); ManagedDownloadStore.remove(this, it) }
        }
        pump()
        return START_STICKY
    }

    private fun control(id: String, state: String) {
        ManagedDownloadStore.update(this, id) { it.copy(status = state, error = if (state == "cancelled") "Cancelled." else "") }
        connections[id]?.disconnect()
    }

    private fun pump() {
        synchronized(workerLock) {
            val pending = ManagedDownloadStore.list(this).filter { it.status == "queued" && it.scheduledAt <= System.currentTimeMillis() && !active.contains(it.id) }.sortedBy { it.createdAt }
            for (task in pending) {
                if (active.size >= 2) break
                if (!active.add(task.id)) continue
                workers.execute { runTask(task.id) }
            }
            if (active.isNotEmpty()) acquireWakeLock() else releaseWakeLock()
            if (active.isEmpty() && pending.isEmpty()) {
                stopForeground(STOP_FOREGROUND_REMOVE)
                stopSelf()
            } else updateNotification()
        }
    }

    private fun runTask(id: String) {
        try {
            val original = ManagedDownloadStore.list(this).firstOrNull { it.id == id } ?: return
            val started = ManagedDownloadStore.update(this, id) { if (it.status == "queued") it.copy(status = "downloading", error = "") else it }
            if (started?.status != "downloading") return
            download(original)
        } catch (error: Throwable) {
            val current = ManagedDownloadStore.list(this).firstOrNull { it.id == id }
            if (current?.status == "downloading") {
                ManagedDownloadStore.update(this, id) { it.copy(status = "failed", error = error.message?.take(220) ?: "Download failed.") }
            }
        } finally {
            connections.remove(id)?.disconnect()
            active.remove(id)
            updateNotification()
            pump()
        }
    }

    private fun download(task: ManagedDownload) {
        val folder = File(filesDir, "managed-downloads").apply { mkdirs() }
        val part = File(folder, "${task.id}.part")
        var offset = part.length()
        var connection: HttpURLConnection? = null
        try {
            connection = URL(task.url).openConnection() as HttpURLConnection
            connection.connectTimeout = 20_000
            connection.readTimeout = 30_000
            connection.instanceFollowRedirects = true
            connection.setRequestProperty("User-Agent", "SONIC-Downloader/1.0 (Android)")
            connection.setRequestProperty("Accept", "*/*")
            if (offset > 0) connection.setRequestProperty("Range", "bytes=$offset-")
            connections[task.id] = connection
            connection.connect()
            val code = connection.responseCode
            if (code !in 200..299) throw IllegalStateException("Server returned HTTP $code ${connection.responseMessage ?: ""}".trim())
            if (offset > 0 && code != HttpURLConnection.HTTP_PARTIAL) {
                part.delete()
                offset = 0
            }
            val contentRange = connection.getHeaderField("Content-Range")?.substringAfterLast('/')?.toLongOrNull() ?: -1L
            val length = connection.getHeaderFieldLong("Content-Length", -1L)
            val total = if (contentRange >= 0) contentRange else if (length >= 0) length + offset else -1L
            val disposition = connection.getHeaderField("Content-Disposition")
            val mime = connection.contentType
            val filename = chooseFilename(task.filename, task.url, disposition, mime)
            ManagedDownloadStore.update(this, task.id) { it.copy(filename = filename, category = categoryFor(filename), total = total, bytes = offset) }
            val buffer = ByteArray(64 * 1024)
            var lastUpdate = 0L
            connection.inputStream.use { input -> FileOutputStream(part, offset > 0).use { output ->
                while (true) {
                    val state = ManagedDownloadStore.list(this).firstOrNull { it.id == task.id }?.status
                    if (state != "downloading") return
                    val read = input.read(buffer)
                    if (read < 0) break
                    output.write(buffer, 0, read)
                    offset += read
                    val now = System.currentTimeMillis()
                    if (now - lastUpdate > 500) {
                        val bytes = offset
                        ManagedDownloadStore.update(this, task.id) { it.copy(bytes = bytes, total = total) }
                        lastUpdate = now
                        updateNotification()
                    }
                }
                output.fd.sync()
            } }
            val state = ManagedDownloadStore.list(this).firstOrNull { it.id == task.id }?.status
            if (state != "downloading") return
            if (total >= 0 && part.length() != total) throw IllegalStateException("The file ended before the full download arrived.")
            val uri = saveFile(part, filename, mime)
            ManagedDownloadStore.update(this, task.id) { it.copy(status = "completed", filename = filename, bytes = part.length(), total = part.length(), contentUri = uri.toString(), error = "") }
            part.delete()
            showCompletion(filename)
        } finally {
            connections.remove(task.id)?.disconnect()
        }
    }

    private fun saveFile(source: File, filename: String, remoteMime: String?): Uri {
        val extension = filename.substringAfterLast('.', "").lowercase()
        val mime = remoteMime?.substringBefore(';')?.takeIf { it.contains('/') } ?: MimeTypeMap.getSingleton().getMimeTypeFromExtension(extension) ?: "application/octet-stream"
        val values = ContentValues().apply {
            put(MediaStore.MediaColumns.DISPLAY_NAME, filename)
            put(MediaStore.MediaColumns.MIME_TYPE, mime)
            put(MediaStore.MediaColumns.RELATIVE_PATH, "Download/Sonic")
            put(MediaStore.MediaColumns.IS_PENDING, 1)
        }
        val uri = contentResolver.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, values) ?: error("Android could not create the destination file.")
        try {
            contentResolver.openOutputStream(uri)?.use { out -> source.inputStream().use { it.copyTo(out) } } ?: error("Android could not open the saved file.")
            contentResolver.update(uri, ContentValues().apply { put(MediaStore.MediaColumns.IS_PENDING, 0) }, null, null)
            return uri
        } catch (error: Throwable) {
            contentResolver.delete(uri, null, null)
            throw error
        }
    }

    private fun chooseFilename(current: String, url: String, disposition: String?, mime: String?): String {
        val guessed = URLUtil.guessFileName(url, disposition, mime)
        val candidate = if (current.isBlank() || current == "download") guessed else current
        return candidate.replace(Regex("[\\\\/:*?\"<>|\\p{Cntrl}]"), "_").trim().take(180).ifBlank { "download" }
    }

    private fun categoryFor(name: String) = when (name.substringAfterLast('.', "").lowercase()) {
        "mp3", "m4a", "aac", "ogg", "opus", "flac", "wav" -> "audio"
        "mp4", "m4v", "mov", "webm", "mkv", "avi", "3gp" -> "video"
        "jpg", "jpeg", "png", "gif", "webp", "svg", "bmp" -> "images"
        "zip", "rar", "7z", "gz", "tar", "bz2", "xz" -> "archives"
        "pdf", "doc", "docx", "txt", "rtf", "xls", "xlsx", "ppt", "pptx", "epub" -> "documents"
        else -> "other"
    }

    private fun channel() {
        if (Build.VERSION.SDK_INT >= 26) {
            val manager = getSystemService(NOTIFICATION_SERVICE) as NotificationManager
            manager.createNotificationChannel(NotificationChannel(CHANNEL_ID, "Direct file downloads", NotificationManager.IMPORTANCE_LOW))
        }
    }

    private fun notification(title: String, text: String): Notification = NotificationCompat.Builder(this, CHANNEL_ID)
        .setSmallIcon(android.R.drawable.stat_sys_download).setContentTitle(title).setContentText(text)
        .setOngoing(true).setOnlyAlertOnce(true).setCategory(NotificationCompat.CATEGORY_PROGRESS).build()

    private fun updateNotification() {
        val current = ManagedDownloadStore.list(this).filter { it.status == "downloading" }
        val title = if (current.isEmpty()) "Download manager active" else "Downloading ${current.size} file(s)"
        val text = current.firstOrNull()?.let { task -> if (task.total > 0) "${task.filename} · ${task.bytes * 100 / task.total}%" else task.filename } ?: "Queueing the next file"
        (getSystemService(NOTIFICATION_SERVICE) as NotificationManager).notify(NOTIFICATION_ID, notification(title, text))
    }

    private fun startAsForeground() {
        ServiceCompat.startForeground(this, NOTIFICATION_ID, notification("Download manager ready", "Preparing your downloads"), ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC)
    }

    private fun acquireWakeLock() {
        val lock = wakeLock ?: (getSystemService(POWER_SERVICE) as PowerManager)
            .newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "Sonic:DirectDownloads").apply { setReferenceCounted(false) }
            .also { wakeLock = it }
        if (!lock.isHeld) lock.acquire(TimeUnit.HOURS.toMillis(5))
    }

    private fun releaseWakeLock() {
        wakeLock?.takeIf { it.isHeld }?.release()
    }

    private fun showCompletion(filename: String) {
        val manager = getSystemService(NOTIFICATION_SERVICE) as NotificationManager
        manager.notify((System.currentTimeMillis() % Int.MAX_VALUE).toInt(), NotificationCompat.Builder(this, CHANNEL_ID)
            .setSmallIcon(android.R.drawable.stat_sys_download_done).setContentTitle("Download complete")
            .setContentText(filename).setAutoCancel(true).build())
    }

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onDestroy() {
        connections.values.forEach { it.disconnect() }
        releaseWakeLock()
        workers.shutdownNow()
        super.onDestroy()
    }

    companion object {
        private const val CHANNEL_ID = "sonic-direct-downloads"
        private const val NOTIFICATION_ID = 47632
        const val ACTION_START = "com.sonicdownloader.mobile.managed.START"
        const val ACTION_PAUSE = "com.sonicdownloader.mobile.managed.PAUSE"
        const val ACTION_CANCEL = "com.sonicdownloader.mobile.managed.CANCEL"
        const val ACTION_RESUME = "com.sonicdownloader.mobile.managed.RESUME"
        const val ACTION_RETRY = "com.sonicdownloader.mobile.managed.RETRY"
        const val ACTION_REMOVE = "com.sonicdownloader.mobile.managed.REMOVE"
        const val EXTRA_ID = "managedDownloadId"

        fun start(context: Context, id: String? = null, action: String = ACTION_START) {
            val intent = Intent(context, DirectDownloadService::class.java).setAction(action)
            if (id != null) intent.putExtra(EXTRA_ID, id)
            if (Build.VERSION.SDK_INT >= 26) context.startForegroundService(intent) else context.startService(intent)
        }
    }
}
