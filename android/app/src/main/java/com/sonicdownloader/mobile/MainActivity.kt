package com.sonicdownloader.mobile

import android.app.Activity
import android.content.ContentValues
import android.os.Build
import android.os.Bundle
import android.provider.MediaStore
import android.view.Gravity
import android.view.View
import android.view.inputmethod.InputMethodManager
import android.content.Context
import android.graphics.Color
import android.graphics.Typeface
import android.widget.*
import androidx.core.content.ContextCompat
import androidx.core.view.setPadding
import com.yausername.youtubedl_android.YoutubeDL
import com.yausername.youtubedl_android.YoutubeDLRequest
import com.yausername.ffmpeg.FFmpeg
import com.yausername.youtubedl_android.YoutubeDLException
import java.io.File

class MainActivity : Activity() {
    private val bg = Color.rgb(10, 15, 25)
    private val card = Color.rgb(20, 28, 42)
    private val accent = Color.rgb(104, 224, 194)
    private lateinit var url: EditText
    private lateinit var status: TextView
    private lateinit var progress: ProgressBar
    private lateinit var download: Button
    private lateinit var cancelDownload: Button
    private var mode = "video"
    private var activeProcessId: String? = null

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        window.statusBarColor = bg
        window.navigationBarColor = bg
        try {
            YoutubeDL.getInstance().init(applicationContext)
            FFmpeg.getInstance().init(applicationContext)
        } catch (error: YoutubeDLException) {
            Toast.makeText(this, "Media engine could not start: ${error.message}", Toast.LENGTH_LONG).show()
        }
        render()
        if (intent?.action == android.content.Intent.ACTION_SEND && intent.type == "text/plain") {
            url.setText(intent.getStringExtra(android.content.Intent.EXTRA_TEXT)?.trim())
        }
    }

    private fun render() {
        val page = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(dp(22)); setBackgroundColor(bg)
        }
        page.addView(TextView(this).apply {
            text = "SONIC"; textSize = 14f; letterSpacing = .28f
            setTextColor(accent); setTypeface(null, Typeface.BOLD)
        }, margin(0, 22, 0, 20))
        page.addView(TextView(this).apply {
            text = "Save it for later."; textSize = 30f; setTextColor(Color.WHITE)
            setTypeface(null, Typeface.BOLD)
        }, margin(0, 0, 0, 8))
        page.addView(TextView(this).apply {
            text = "Downloads run on this phone. No computer or local server needed."; textSize = 15f
            setTextColor(Color.rgb(166, 178, 197))
        }, margin(0, 0, 0, 24))
        url = EditText(this).apply {
            hint = "Paste a public video or track link"; textSize = 15f
            setHintTextColor(Color.rgb(132, 145, 164)); setTextColor(Color.WHITE)
            setPadding(dp(16)); background = rounded(card, 14); minLines = 2; maxLines = 3
            inputType = android.text.InputType.TYPE_CLASS_TEXT or android.text.InputType.TYPE_TEXT_VARIATION_URI
        }
        page.addView(url, margin(0, 0, 0, 16))
        val modes = LinearLayout(this).apply { orientation = LinearLayout.HORIZONTAL }
        val video = modeButton("Video") { mode = "video"; setChoice(video = true) }
        val audio = modeButton("Audio") { mode = "audio"; setChoice(video = false) }
        modes.addView(video, LinearLayout.LayoutParams(0, dp(48), 1f).apply { rightMargin = dp(8) })
        modes.addView(audio, LinearLayout.LayoutParams(0, dp(48), 1f).apply { leftMargin = dp(8) })
        page.addView(modes, margin(0, 0, 0, 16))
        download = Button(this).apply {
            text = "Download to phone"; textSize = 15f; isAllCaps = false
            setTextColor(Color.rgb(7, 23, 24)); setBackground(rounded(accent, 14))
            setOnClickListener { startDownload() }
        }
        page.addView(download, margin(0, 0, 0, 16))
        cancelDownload = Button(this).apply {
            text = "Cancel download"; isAllCaps = false; visibility = View.GONE
            setOnClickListener {
                activeProcessId?.let { YoutubeDL.getInstance().destroyProcessById(it) }
                status.text = "Canceling download…"
            }
        }
        page.addView(cancelDownload, margin(0, 0, 0, 12))
        progress = ProgressBar(this, null, android.R.attr.progressBarStyleHorizontal).apply {
            max = 100; progressTintList = android.content.res.ColorStateList.valueOf(accent)
            progressBackgroundTintList = android.content.res.ColorStateList.valueOf(card)
            visibility = View.GONE
        }
        page.addView(progress, margin(0, 0, 0, 10))
        status = TextView(this).apply { textSize = 14f; setTextColor(Color.rgb(181, 194, 211)) }
        page.addView(status, margin(0, 0, 0, 22))
        val hint = TextView(this).apply {
            text = "Files are saved in Downloads/Sonic. Video audio is converted to MP3; SoundCloud keeps the original file."
            textSize = 13f; setTextColor(Color.rgb(132, 145, 164))
            setPadding(dp(16)); background = rounded(card, 14)
        }
        page.addView(hint, margin(0, 0, 0, 12))
        page.addView(TextView(this).apply {
            text = "Open GPL-3.0 license and notices"; textSize = 13f; setTextColor(accent)
            setOnClickListener { showLicense() }
        }, margin(0, 4, 0, 20))
        val scroll = ScrollView(this).apply { addView(page) }
        setContentView(scroll)
        setChoice(video = true)
    }

    private lateinit var videoButton: Button
    private lateinit var audioButton: Button
    private fun modeButton(label: String, onPick: () -> Unit) = Button(this).apply {
        text = label; isAllCaps = false; setOnClickListener { onPick() }
        if (label == "Video") videoButton = this else audioButton = this
    }
    private fun setChoice(video: Boolean) {
        if (!::videoButton.isInitialized || !::audioButton.isInitialized) return
        videoButton.setTextColor(if (video) Color.WHITE else Color.LTGRAY)
        audioButton.setTextColor(if (video) Color.LTGRAY else Color.WHITE)
        videoButton.setBackground(rounded(if (video) Color.rgb(43, 61, 75) else card, 12))
        audioButton.setBackground(rounded(if (video) card else Color.rgb(43, 61, 75), 12))
    }

    private fun startDownload() {
        val link = url.text.toString().trim()
        val parsed = runCatching { java.net.URI(link) }.getOrNull()
        if (parsed == null || parsed.scheme !in listOf("http", "https") || parsed.host.isNullOrBlank()) {
            status.text = "Paste a valid public http or https link first."; return
        }
        (getSystemService(Context.INPUT_METHOD_SERVICE) as InputMethodManager)
            .hideSoftInputFromWindow(url.windowToken, 0)
        download.isEnabled = false; cancelDownload.visibility = View.VISIBLE
        activeProcessId = java.util.UUID.randomUUID().toString()
        progress.visibility = View.VISIBLE; progress.progress = 0
        status.text = "Starting on this phone…"
        Thread {
            try {
                val folder = File(getExternalFilesDir(null), "sonic").apply { mkdirs() }
                val oldFiles = folder.listFiles()?.map { it.absolutePath }?.toSet().orEmpty()
                val template = File(folder, "%(title).120B [%(id)s].%(ext)s").absolutePath
                val request = YoutubeDLRequest(link).apply {
                    addOption("-o", template)
                    addOption("--no-playlist")
                    if (mode == "audio") {
                        if (parsed.host.lowercase().removePrefix("www.") == "soundcloud.com") {
                            addOption("--format", "download")
                        } else {
                            addOption("-x")
                            addOption("--audio-format", "mp3")
                            addOption("--audio-quality", "0")
                        }
                    } else {
                        addOption("-f", "bestvideo[height<=1080]+bestaudio/best[height<=1080]/best")
                    }
                }
                YoutubeDL.getInstance().execute(request, activeProcessId) { percent, eta, line ->
                    runOnUiThread {
                        if (percent >= 0f) progress.progress = percent.toInt().coerceIn(0, 100)
                        status.text = if (percent >= 0f) "Downloading · ${percent.toInt()}%${if (eta > 0) " · ${eta}s left" else ""}"
                            else line.take(140)
                    }
                }
                val file = folder.listFiles()?.filter { it.absolutePath !in oldFiles }?.maxByOrNull { it.lastModified() }
                if (file == null || !file.isFile) throw IllegalStateException("No output file was created.")
                val saved = publishDownload(file)
                runOnUiThread {
                    progress.progress = 100
                    status.text = if (saved) "Saved to Downloads/Sonic/${file.name}" else "Downloaded, but could not add it to Downloads."
                    download.isEnabled = true
                    cancelDownload.visibility = View.GONE
                    activeProcessId = null
                }
            } catch (error: Throwable) {
                runOnUiThread {
                    status.text = error.message?.take(240) ?: "Download failed. Check the link and try again."
                    download.isEnabled = true
                    cancelDownload.visibility = View.GONE
                    activeProcessId = null
                }
            }
        }.start()
    }

    private fun publishDownload(file: File): Boolean = runCatching {
        val resolver = contentResolver
        val mime = when (file.extension.lowercase()) {
            "mp4", "m4v" -> "video/mp4"
            "webm" -> "video/webm"
            "mp3" -> "audio/mpeg"
            "m4a" -> "audio/mp4"
            "opus" -> "audio/opus"
            else -> "application/octet-stream"
        }
        val values = ContentValues().apply {
            put(MediaStore.MediaColumns.DISPLAY_NAME, file.name)
            put(MediaStore.MediaColumns.MIME_TYPE, mime)
            if (Build.VERSION.SDK_INT >= 29) put(MediaStore.MediaColumns.RELATIVE_PATH, "Download/Sonic")
        }
        val uri = resolver.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, values) ?: return false
        resolver.openOutputStream(uri)?.use { out -> file.inputStream().use { it.copyTo(out) } } ?: return false
        file.delete(); true
    }.getOrDefault(false)

    private fun showLicense() {
        val license = assets.open("GPL-3.0.txt").bufferedReader().use { it.readText() }
        android.app.AlertDialog.Builder(this)
            .setTitle("Open source licenses")
            .setMessage("SONIC Android bundles youtubedl-android 0.18.1 and FFmpeg under GPL-3.0.\n\n$license")
            .setPositiveButton("Close", null)
            .show()
    }

    private fun rounded(color: Int, radius: Int) = android.graphics.drawable.GradientDrawable().apply {
        setColor(color); cornerRadius = dp(radius).toFloat()
    }
    private fun dp(value: Int) = (value * resources.displayMetrics.density).toInt()
    private fun margin(l: Int, t: Int, r: Int, b: Int) = LinearLayout.LayoutParams(-1, -2).apply {
        setMargins(dp(l), dp(t), dp(r), dp(b))
    }
}
