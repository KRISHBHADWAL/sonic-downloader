package com.sonicdownloader.mobile

import android.app.Activity
import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.pm.PackageInstaller
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.provider.Settings
import org.json.JSONObject
import java.io.File
import java.io.FileInputStream
import java.io.FileOutputStream
import java.net.HttpURLConnection
import java.net.URL
import java.security.MessageDigest
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicBoolean
import javax.net.ssl.HttpsURLConnection

internal class AppUpdater(
    private val activity: Activity,
    private val emit: (JSONObject) -> Unit
) {
    private data class Candidate(
        val version: String,
        val downloadUrl: String,
        val sha256: String,
        val size: Long,
        val releaseUrl: String
    )

    private val executor = Executors.newSingleThreadExecutor()
    private val busy = AtomicBoolean(false)
    @Volatile private var candidate: Candidate? = null
    @Volatile private var downloadedApk: File? = null

    fun check() {
        if (!busy.compareAndSet(false, true)) return
        emitEvent("check-start", message = "Checking the latest SONIC release…")
        executor.execute {
            try {
                val latest = fetchCandidate()
                if (latest == null) {
                    candidate = null
                    downloadedApk = null
                    emitEvent("up-to-date", version = installedVersion(), message = "SONIC is up to date.")
                } else {
                    candidate = latest
                    downloadedApk = null
                    emitEvent(
                        "update-available",
                        version = latest.version,
                        message = "SONIC ${latest.version} is ready to download.",
                        releaseUrl = latest.releaseUrl,
                        size = latest.size
                    )
                }
            } catch (error: Throwable) {
                emitEvent("error", message = error.message ?: "Could not check for app updates.")
            } finally {
                busy.set(false)
            }
        }
    }

    fun download() {
        val update = candidate
        if (update == null || !busy.compareAndSet(false, true)) return
        emitEvent("download-start", version = update.version, message = "Downloading and verifying the update…")
        executor.execute {
            try {
                val apk = downloadAndVerify(update)
                downloadedApk = apk
                emitEvent("download-ready", version = update.version, progress = 100, message = "Update verified. It is ready to install.")
            } catch (error: Throwable) {
                downloadedApk?.delete()
                downloadedApk = null
                emitEvent("error", version = update.version, message = error.message ?: "The update could not be downloaded.")
            } finally {
                busy.set(false)
            }
        }
    }

    fun install() {
        val apk = downloadedApk
        if (apk == null || !apk.isFile) {
            emitEvent("error", message = "Download and verify the update before installing it.")
            return
        }
        activity.runOnUiThread {
            if (!activity.packageManager.canRequestPackageInstalls()) {
                emitEvent("install-permission-required", message = "Allow SONIC to install updates, then return here and tap Install update again.")
                runCatching {
                    activity.startActivity(
                        Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES, Uri.parse("package:${activity.packageName}"))
                    )
                }.onFailure { emitEvent("error", message = it.message ?: "Could not open Android install permission settings.") }
                return@runOnUiThread
            }
            if (!busy.compareAndSet(false, true)) return@runOnUiThread
            emitEvent("install-start", message = "Preparing Android's installer…")
            executor.execute {
                try {
                    val installer = activity.packageManager.packageInstaller
                    val params = PackageInstaller.SessionParams(PackageInstaller.SessionParams.MODE_FULL_INSTALL).apply {
                        setAppPackageName(activity.packageName)
                        setSize(apk.length())
                        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                            setRequireUserAction(PackageInstaller.SessionParams.USER_ACTION_REQUIRED)
                        }
                    }
                    val sessionId = installer.createSession(params)
                    installer.openSession(sessionId).use { session ->
                        FileInputStream(apk).use { input ->
                            session.openWrite("sonic-update.apk", 0, apk.length()).use { output ->
                                input.copyTo(output)
                                session.fsync(output)
                            }
                        }
                        val callback = Intent(activity, AppUpdateInstallReceiver::class.java).apply {
                            action = AppUpdateInstallReceiver.ACTION_INSTALL_STATUS
                        }
                        val pendingIntent = PendingIntent.getBroadcast(
                            activity,
                            sessionId,
                            callback,
                            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_MUTABLE
                        )
                        session.commit(pendingIntent.intentSender)
                    }
                    emitEvent("install-confirmation", message = "Confirm the update in Android's installer.")
                } catch (error: Throwable) {
                    emitEvent("error", message = error.message ?: "Android could not start the installer.")
                } finally {
                    busy.set(false)
                }
            }
        }
    }

    fun close() {
        executor.shutdownNow()
    }

    private fun fetchCandidate(): Candidate? {
        val connection = (URL(RELEASE_API).openConnection() as HttpsURLConnection).apply {
            connectTimeout = 15_000
            readTimeout = 20_000
            requestMethod = "GET"
            setRequestProperty("Accept", "application/vnd.github+json")
            setRequestProperty("X-GitHub-Api-Version", "2022-11-28")
            setRequestProperty("User-Agent", "SONIC-Android-Updater")
        }
        val release = try {
            require(connection.responseCode == HttpURLConnection.HTTP_OK) { "GitHub could not provide the latest SONIC release (HTTP ${connection.responseCode})." }
            connection.inputStream.bufferedReader().use { JSONObject(it.readText()) }
        } finally {
            connection.disconnect()
        }
        require(!release.optBoolean("draft") && !release.optBoolean("prerelease")) { "The latest SONIC release is not a stable release." }
        val tag = release.optString("tag_name")
        val version = tag.removePrefix("v")
        require(VERSION_PATTERN.matches(version)) { "The release has an unsupported version format." }
        if (compareVersions(version, installedVersion()) <= 0) return null

        val abi = Build.SUPPORTED_ABIS.firstNotNullOfOrNull { supportedAbi ->
            when (supportedAbi) {
                "arm64-v8a" -> "arm64"
                "x86_64" -> "x86_64"
                else -> null
            }
        } ?: error("This phone's processor is not supported by the available SONIC APKs.")
        val assetName = "SONIC-Android-$abi-$tag.apk"
        val assets = release.optJSONArray("assets") ?: error("The latest release does not include Android builds.")
        val asset = (0 until assets.length()).mapNotNull { assets.optJSONObject(it) }
            .firstOrNull { it.optString("name") == assetName }
            ?: error("There is no SONIC APK for this phone's $abi processor.")
        val assetUrl = URL(asset.optString("browser_download_url"))
        require(assetUrl.protocol == "https" && assetUrl.host == "github.com") { "The release APK URL is not trusted." }
        val digest = asset.optString("digest").removePrefix("sha256:").lowercase()
        require(SHA256_PATTERN.matches(digest)) { "GitHub did not provide a valid APK checksum." }
        val size = asset.optLong("size", -1)
        require(size in 1..MAX_APK_BYTES) { "The release APK has an invalid or unusually large file size." }
        return Candidate(version, assetUrl.toString(), digest, size, release.optString("html_url"))
    }

    private fun downloadAndVerify(update: Candidate): File {
        val tempFile = File(activity.cacheDir, "sonic-update-${update.version}.apk.part")
        val apkFile = File(activity.cacheDir, "sonic-update-${update.version}.apk")
        tempFile.delete()
        val connection = (URL(update.downloadUrl).openConnection() as HttpsURLConnection).apply {
            connectTimeout = 20_000
            readTimeout = 30_000
            instanceFollowRedirects = true
            requestMethod = "GET"
            setRequestProperty("Accept", "application/octet-stream")
            setRequestProperty("User-Agent", "SONIC-Android-Updater")
        }
        val digest = MessageDigest.getInstance("SHA-256")
        try {
            require(connection.responseCode == HttpURLConnection.HTTP_OK) { "GitHub could not download the update (HTTP ${connection.responseCode})." }
            val finalHost = connection.url.host.lowercase()
            require(finalHost == "github.com" || finalHost.endsWith(".githubusercontent.com")) { "The update download redirected to an untrusted host." }
            val declaredLength = connection.contentLengthLong
            require(declaredLength <= 0 || declaredLength == update.size) { "The APK size does not match the release metadata." }
            var total = 0L
            var lastProgressTime = 0L
            var lastProgressValue = -1
            connection.inputStream.use { input ->
                FileOutputStream(tempFile).buffered().use { output ->
                    val buffer = ByteArray(DEFAULT_BUFFER_SIZE)
                    while (true) {
                        val count = input.read(buffer)
                        if (count < 0) break
                        total += count
                        require(total <= MAX_APK_BYTES && total <= update.size) { "The update download exceeded its expected size." }
                        digest.update(buffer, 0, count)
                        output.write(buffer, 0, count)
                        val progress = ((total * 100) / update.size).toInt().coerceIn(0, 99)
                        val now = System.currentTimeMillis()
                        if (progress != lastProgressValue && (now - lastProgressTime >= 250 || progress == 99)) {
                            lastProgressTime = now
                            lastProgressValue = progress
                            emitEvent("download-progress", version = update.version, progress = progress, message = "Downloading and verifying the update…")
                        }
                    }
                }
            }
            require(total == update.size) { "The update download is incomplete." }
            require(MessageDigest.isEqual(digest.digest(), update.sha256.hexToBytes())) { "The APK checksum did not match GitHub's release metadata." }
            verifyPackageAndSigner(tempFile, update.version)
            if (apkFile.exists()) apkFile.delete()
            require(tempFile.renameTo(apkFile)) { "Could not store the verified update in app storage." }
            return apkFile
        } catch (error: Throwable) {
            tempFile.delete()
            throw error
        } finally {
            connection.disconnect()
        }
    }

    @Suppress("DEPRECATION")
    private fun verifyPackageAndSigner(apk: File, expectedVersion: String) {
        val flags = PackageManager.GET_SIGNING_CERTIFICATES
        val installed = activity.packageManager.getPackageInfo(activity.packageName, flags)
        val archived = activity.packageManager.getPackageArchiveInfo(apk.absolutePath, flags)
            ?: error("Android could not read the downloaded APK.")
        require(archived.packageName == activity.packageName) { "This APK is for a different Android app." }
        require(archived.longVersionCode > installed.longVersionCode) { "The downloaded APK is not newer than the installed app." }
        require(archived.versionName == expectedVersion) { "The APK version does not match the release tag." }
        val installedSigners = installed.signingInfo?.apkContentsSigners.orEmpty().map { sha256(it.toByteArray()) }.toSet()
        val archiveSigners = archived.signingInfo?.apkContentsSigners.orEmpty().map { sha256(it.toByteArray()) }.toSet()
        require(installedSigners.isNotEmpty() && installedSigners == archiveSigners) {
            "The APK was not signed with the same trusted SONIC signing key as this installation."
        }
    }

    private fun emitEvent(
        type: String,
        version: String? = null,
        progress: Int? = null,
        message: String,
        releaseUrl: String? = null,
        size: Long? = null
    ) {
        val event = JSONObject().put("type", type).put("message", message)
        version?.let { event.put("version", it) }
        progress?.let { event.put("progress", it) }
        releaseUrl?.let { event.put("releaseUrl", it) }
        size?.let { event.put("size", it) }
        activity.runOnUiThread { emit(event) }
    }

    private fun sha256(bytes: ByteArray): String = MessageDigest.getInstance("SHA-256")
        .digest(bytes).joinToString("") { "%02x".format(it.toInt() and 0xff) }

    private fun String.hexToBytes(): ByteArray = chunked(2).map { it.toInt(16).toByte() }.toByteArray()

    private fun compareVersions(left: String, right: String): Int {
        val a = left.split('.').map(String::toInt)
        val b = right.split('.').map(String::toInt)
        for (index in 0..2) {
            val comparison = a[index].compareTo(b[index])
            if (comparison != 0) return comparison
        }
        return 0
    }

    @Suppress("DEPRECATION")
    private fun installedVersion(): String = activity.packageManager.getPackageInfo(activity.packageName, 0).versionName
        ?: error("Could not read the installed SONIC version.")

    companion object {
        private const val RELEASE_API = "https://api.github.com/repos/KRISHBHADWAL/sonic-downloader/releases/latest"
        private const val MAX_APK_BYTES = 500L * 1024L * 1024L
        private val VERSION_PATTERN = Regex("\\d+\\.\\d+\\.\\d+")
        private val SHA256_PATTERN = Regex("[a-f0-9]{64}")
    }
}

class AppUpdateInstallReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        when (intent.getIntExtra(PackageInstaller.EXTRA_STATUS, PackageInstaller.STATUS_FAILURE)) {
            PackageInstaller.STATUS_PENDING_USER_ACTION -> {
                @Suppress("DEPRECATION")
                val confirmation = if (Build.VERSION.SDK_INT >= 33) {
                    intent.getParcelableExtra(Intent.EXTRA_INTENT, Intent::class.java)
                } else {
                    intent.getParcelableExtra(Intent.EXTRA_INTENT)
                }
                confirmation?.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                if (confirmation != null) context.startActivity(confirmation)
                publishResult(context, "install-confirmation", "Confirm the update in Android's installer.")
            }
            PackageInstaller.STATUS_SUCCESS -> publishResult(context, "install-success", "SONIC was updated successfully.")
            else -> publishResult(
                context,
                "install-failed",
                intent.getStringExtra(PackageInstaller.EXTRA_STATUS_MESSAGE) ?: "Android could not install this update."
            )
        }
    }

    private fun publishResult(context: Context, type: String, message: String) {
        context.sendBroadcast(Intent(ACTION_UPDATE_RESULT).setPackage(context.packageName)
            .putExtra(EXTRA_TYPE, type).putExtra(EXTRA_MESSAGE, message))
    }

    companion object {
        const val ACTION_INSTALL_STATUS = "com.sonicdownloader.mobile.APP_UPDATE_INSTALL_STATUS"
        const val ACTION_UPDATE_RESULT = "com.sonicdownloader.mobile.APP_UPDATE_RESULT"
        const val EXTRA_TYPE = "type"
        const val EXTRA_MESSAGE = "message"
    }
}
