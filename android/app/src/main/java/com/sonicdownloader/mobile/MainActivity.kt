package com.sonicdownloader.mobile

import android.app.Activity
import android.content.ContentValues
import android.content.Context
import android.graphics.Color
import android.graphics.Typeface
import android.os.Build
import android.os.Bundle
import android.provider.MediaStore
import android.view.Gravity
import android.view.View
import android.view.inputmethod.InputMethodManager
import android.widget.*
import com.yausername.ffmpeg.FFmpeg
import com.yausername.youtubedl_android.YoutubeDL
import com.yausername.youtubedl_android.YoutubeDLException
import com.yausername.youtubedl_android.YoutubeDLRequest
import com.yausername.youtubedl_android.mapper.VideoInfo
import java.io.File
import java.net.URI
import java.util.UUID

class MainActivity : Activity() {
    private val bg = Color.rgb(9, 14, 24)
    private val panel = Color.rgb(19, 27, 40)
    private val panelRaised = Color.rgb(25, 35, 50)
    private val accent = Color.rgb(99, 231, 199)
    private val muted = Color.rgb(155, 169, 190)
    private lateinit var url: EditText
    private lateinit var status: TextView
    private lateinit var details: TextView
    private lateinit var progress: ProgressBar
    private lateinit var analyze: Button
    private lateinit var download: Button
    private lateinit var cancelDownload: Button
    private lateinit var videoButton: Button
    private lateinit var audioButton: Button
    private lateinit var quality: Spinner
    private var mode = "video"
    private var activeProcessId: String? = null
    private var analyzedInfo: VideoInfo? = null
    private var selectedHeight: Int? = null
    private var engineReady = false

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        window.statusBarColor = bg
        window.navigationBarColor = bg
        window.decorView.systemUiVisibility = 0
        engineReady = try {
            YoutubeDL.getInstance().init(applicationContext)
            FFmpeg.getInstance().init(applicationContext)
            true
        } catch (error: YoutubeDLException) {
            false
        }
        render()
        if (!engineReady) showStatus("Media engine could not start. Reopen the app to try again.", true)
        if (intent?.action == android.content.Intent.ACTION_SEND && intent.type == "text/plain") {
            url.setText(intent.getStringExtra(android.content.Intent.EXTRA_TEXT)?.trim())
        }
    }

    private fun render() {
        val page = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(dp(22), dp(12), dp(22), dp(30))
            setBackgroundColor(bg)
        }
        val top = LinearLayout(this).apply {
            gravity = Gravity.CENTER_VERTICAL
            orientation = LinearLayout.HORIZONTAL
        }
        top.addView(TextView(this).apply {
            text = "SONIC"; textSize = 15f; letterSpacing = .3f
            setTextColor(accent); setTypeface(null, Typeface.BOLD)
        }, LinearLayout.LayoutParams(0, -2, 1f))
        top.addView(TextView(this).apply {
            text = if (engineReady) "â—  ON-DEVICE" else "â—  ENGINE ERROR"
            textSize = 10f; letterSpacing = .08f
            setTextColor(if (engineReady) accent else Color.rgb(255, 133, 133))
        })
        page.addView(top, margin(0, 10, 0, 34))
        page.addView(TextView(this).apply {
            text = "Your media,\nready when you are."; textSize = 31f
            setTextColor(Color.WHITE); setTypeface(null, Typeface.BOLD); setLineSpacing(dp(2).toFloat(), 1f)
        }, margin(0, 0, 0, 9))
        page.addView(TextView(this).apply {
            text = "Prepare a link and save it directly to your phone."; textSize = 14f
            setTextColor(muted)
        }, margin(0, 0, 0, 26))

        sectionLabel(page, "01  /  SOURCE", "Paste a public media link")
        val urlRow = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL; gravity = Gravity.CENTER_VERTICAL
            background = rounded(panel, 16); setPadding(dp(14), dp(4), dp(8), dp(4))
        }
        url = EditText(this).apply {
            hint = "https://â€¦"; textSize = 15f; maxLines = 1
            setHintTextColor(Color.rgb(110, 125, 146)); setTextColor(Color.WHITE)
            background = null; inputType = android.text.InputType.TYPE_CLASS_TEXT or android.text.InputType.TYPE_TEXT_VARIATION_URI
            imeOptions = android.view.inputmethod.EditorInfo.IME_ACTION_DONE
        }
        urlRow.addView(url, LinearLayout.LayoutParams(0, dp(54), 1f))
        val clear = TextView(this).apply {
            text = "Ã—"; textSize = 24f; gravity = Gravity.CENTER; setTextColor(muted)
            setPadding(dp(10), 0, dp(8), 0)
            setOnClickListener { url.text.clear(); analyzedInfo = null; details.visibility = View.GONE }
        }
        urlRow.addView(clear, LinearLayout.LayoutParams(dp(42), dp(48)))
        page.addView(urlRow, margin(0, 0, 0, 12))
        analyze = Button(this).apply {
            text = "ANALYZE LINK"; isAllCaps = false; textSize = 12f; letterSpacing = .08f
            setTextColor(Color.WHITE); setBackground(rounded(panelRaised, 12))
            setOnClickListener { analyzeLink() }
        }
        page.addView(analyze, margin(0, 0, 0, 22))

        sectionLabel(page, "02  /  FORMAT", "Choose what to save")
        val modes = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL; background = rounded(panel, 14); setPadding(dp(4), dp(4), dp(4), dp(4))
        }
        videoButton = modeButton("Video") { setMode("video") }
        audioButton = modeButton("Audio") { setMode("audio") }
        modes.addView(videoButton, LinearLayout.LayoutParams(0, dp(46), 1f))
        modes.addView(audioButton, LinearLayout.LayoutParams(0, dp(46), 1f))
        page.addView(modes, margin(0, 0, 0, 12))
        quality = Spinner(this).apply {
            background = rounded(panel, 12)
            visibility = View.GONE
        }
        page.addView(quality, margin(0, 0, 0, 12))
        details = TextView(this).apply {
            textSize = 14f; setTextColor(Color.WHITE); setPadding(dp(16), dp(16), dp(16), dp(16))
            background = rounded(panel, 14); visibility = View.GONE
        }
        page.addView(details, margin(0, 0, 0, 18))

        sectionLabel(page, "03  /  DOWNLOAD", "Saved to Downloads / Sonic")
        download = Button(this).apply {
            text = "â†“   DOWNLOAD TO PHONE"; textSize = 14f; isAllCaps = false; letterSpacing = .02f
            setTextColor(Color.rgb(5, 23, 24)); setTypeface(null, Typeface.BOLD)
            setBackground(rounded(accent, 14)); setOnClickListener { startDownload() }
        }
        page.addView(download, margin(0, 0, 0, 12))
        progress = ProgressBar(this, null, android.R.attr.progressBarStyleHorizontal).apply {
            max = 100; progressTintList = android.content.res.ColorStateList.valueOf(accent)
            progressBackgroundTintList = android.content.res.ColorStateList.valueOf(panelRaised)
            visibility = View.GONE
        }
        page.addView(progress, margin(0, 0, 0, 8))
        status = TextView(this).apply {
            text = "Ready when you are."; textSize = 13f; setTextColor(muted)
        }
        page.addView(status, margin(0, 0, 0, 10))
        cancelDownload = Button(this).apply {
            text = "CANCEL DOWNLOAD"; textSize = 12f; isAllCaps = false; visibility = View.GONE
            setTextColor(Color.WHITE); setBackground(rounded(panelRaised, 12))
            setOnClickListener {
                activeProcessId?.let { YoutubeDL.getInstance().destroyProcessById(it) }
                showStatus("Canceling downloadâ€¦")
            }
        }
        page.addView(cancelDownload, margin(0, 0, 0, 18))
        val note = TextView(this).apply {
            text = "Downloads happen on this phone. Video audio is converted to MP3; SoundCloud audio keeps its original file."
            textSize = 12f; setTextColor(muted); setPadding(dp(15), dp(15), dp(15), dp(15)); background = rounded(panel, 14)
        }
        page.addView(note, margin(0, 6, 0, 14))
        page.addView(TextView(this).apply {
            text = "Open source licenses  â†—"; textSize = 12f; setTextColor(accent)
            setOnClickListener { showLicense() }
        }, margin(0, 8, 0, 18))
        setContentView(ScrollView(this).apply { isFillViewport = true; addView(page) })
        setMode("video")
    }

    private fun sectionLabel(parent: LinearLayout, step: String, title: String) {
        parent.addView(TextView(this).apply {
            text = step; textSize = 10f; letterSpacing = .12f; setTextColor(accent); setTypeface(null, Typeface.BOLD)
        }, margin(0, 0, 0, 5))
        parent.addView(TextView(this).apply {
            text = title; textSize = 15f; setTextColor(Color.WHITE); setTypeface(null, Typeface.BOLD)
        }, margin(0, 0, 0, 12))
    }

    private fun modeButton(label: String, onPick: () -> Unit) = Button(this).apply {
        text = label; isAllCaps = false; textSize = 14f; setOnClickListener { onPick() }
    }

    private fun setMode(value: String) {
        mode = value
        if (!::videoButton.isInitialized) return
        videoButton.setTextColor(if (mode == "video") Color.WHITE else muted)
        audioButton.setTextColor(if (mode == "audio") Color.WHITE else muted)
        videoButton.setBackground(rounded(if (mode == "video") Color.rgb(45, 65, 77) else Color.TRANSPARENT, 11))
        audioButton.setBackground(rounded(if (mode == "audio") Color.rgb(45, 65, 77) else Color.TRANSPARENT, 11))
        quality.visibility = if (mode == "video" && analyzedInfo != null) View.VISIBLE else View.GONE
    }

    private fun analyzeLink() {
        val link = url.text.toString().trim()
        if (!isValidUrl(link)) { showStatus("Paste a valid public http or https link first.", true); return }
        hideKeyboard()
        analyze.isEnabled = false; analyze.text = "ANALYZINGâ€¦"
        showStatus("Checking the link on this phoneâ€¦")
        Thread {
            try {
                val info = YoutubeDL.getInstance().getInfo(link)
                runOnUiThread {
                    analyzedInfo = info
                    val duration = info.duration.takeIf { it > 0 }?.let { " Â· ${it / 60}:${(it % 60).toString().padStart(2, '0')}" }.orEmpty()
                    details.text = "${info.title ?: info.fulltitle ?: "Media link"}\n${info.extractor ?: "Media"}$duration"
                    details.visibility = View.VISIBLE
                    val heights = info.formats.orEmpty().filter { it.height > 0 && !it.vcodec.equals("none", true) }
                        .map { it.height }.distinct().sortedDescending()
                    val choices = (heights.ifEmpty { listOf(1080, 720, 480, 360) }).map { "Up to ${it}p" }
                    quality.adapter = ArrayAdapter(this, android.R.layout.simple_spinner_dropdown_item, choices)
                    selectedHeight = heights.firstOrNull() ?: 1080
                    quality.visibility = if (mode == "video") View.VISIBLE else View.GONE
                    quality.onItemSelectedListener = object : android.widget.AdapterView.OnItemSelectedListener {
                        override fun onNothingSelected(parent: android.widget.AdapterView<*>?) {}
                        override fun onItemSelected(parent: android.widget.AdapterView<*>?, view: View?, position: Int, id: Long) {
                            selectedHeight = heights.getOrNull(position) ?: choices.getOrNull(position)?.filter { it.isDigit() }?.toIntOrNull()
                        }
                    }
                    showStatus("Link ready. Choose a format and download.")
                    analyze.isEnabled = true; analyze.text = "ANALYZE LINK"
                }
            } catch (error: Throwable) {
                runOnUiThread {
                    analyzedInfo = null; details.visibility = View.GONE; quality.visibility = View.GONE
                    showStatus(error.message?.take(220) ?: "Could not inspect this link. Check that it is public and supported.", true)
                    analyze.isEnabled = true; analyze.text = "ANALYZE LINK"
                }
            }
        }.start()
    }

    private fun startDownload() {
        val link = url.text.toString().trim()
        if (!isValidUrl(link)) { showStatus("Paste a valid public http or https link first.", true); return }
        hideKeyboard()
        analyze.isEnabled = false; download.isEnabled = false; cancelDownload.visibility = View.VISIBLE
        activeProcessId = UUID.randomUUID().toString()
        progress.visibility = View.VISIBLE; progress.progress = 0
        showStatus("Starting download on this phoneâ€¦")
        Thread {
            try {
                val folder = File(getExternalFilesDir(null), "sonic").apply { mkdirs() }
                val oldFiles = folder.listFiles()?.map { it.absolutePath }?.toSet().orEmpty()
                val template = File(folder, "%(title).120B [%(id)s].%(ext)s").absolutePath
                val host = URI(link).host.lowercase().removePrefix("www.")
                val request = YoutubeDLRequest(link).apply {
                    addOption("-o", template); addOption("--no-playlist"); addOption("--no-warnings")
                    if (mode == "audio") {
                        if (host == "soundcloud.com") addOption("--format", "download")
                        else { addOption("-x"); addOption("--audio-format", "mp3"); addOption("--audio-quality", "0") }
                    } else {
                        val height = selectedHeight ?: 1080
                        addOption("-f", "bestvideo[height<=$height]+bestaudio/best[height<=$height]/best")
                    }
                }
                YoutubeDL.getInstance().execute(request, activeProcessId) { percent, eta, _ ->
                    if (percent >= 0f) runOnUiThread {
                        progress.progress = percent.toInt().coerceIn(0, 100)
                        showStatus("Downloading Â· ${percent.toInt()}%${if (eta > 0) " Â· ${eta}s left" else ""}")
                    }
                }
                val file = folder.listFiles()?.filter { it.absolutePath !in oldFiles }?.maxByOrNull { it.lastModified() }
                if (file == null || !file.isFile) throw IllegalStateException("No output file was created.")
                val saved = publishDownload(file)
                runOnUiThread {
                    progress.progress = 100
                    showStatus(if (saved) "Saved to Downloads/Sonic/${file.name}" else "Downloaded, but could not add it to Downloads.", !saved)
                    finishDownload()
                }
            } catch (error: Throwable) {
                runOnUiThread {
                    showStatus(error.message?.take(220) ?: "Download failed. Check the link and try again.", true)
                    finishDownload()
                }
            }
        }.start()
    }

    private fun finishDownload() {
        download.isEnabled = true; analyze.isEnabled = true; analyze.text = "ANALYZE LINK"
        cancelDownload.visibility = View.GONE; activeProcessId = null
    }

    private fun isValidUrl(link: String): Boolean = runCatching {
        val parsed = URI(link); parsed.scheme in listOf("http", "https") && !parsed.host.isNullOrBlank()
    }.getOrDefault(false)

    private fun showStatus(message: String, error: Boolean = false) {
        status.text = message
        status.setTextColor(if (error) Color.rgb(255, 145, 145) else muted)
    }

    private fun hideKeyboard() {
        (getSystemService(Context.INPUT_METHOD_SERVICE) as InputMethodManager)
            .hideSoftInputFromWindow(url.windowToken, 0)
    }

    private fun publishDownload(file: File): Boolean = runCatching {
        val mime = when (file.extension.lowercase()) {
            "mp4", "m4v" -> "video/mp4"; "webm" -> "video/webm"; "mp3" -> "audio/mpeg"
            "m4a" -> "audio/mp4"; "opus" -> "audio/opus"; else -> "application/octet-stream"
        }
        val values = ContentValues().apply {
            put(MediaStore.MediaColumns.DISPLAY_NAME, file.name); put(MediaStore.MediaColumns.MIME_TYPE, mime)
            if (Build.VERSION.SDK_INT >= 29) put(MediaStore.MediaColumns.RELATIVE_PATH, "Download/Sonic")
        }
        val uri = contentResolver.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, values) ?: return false
        contentResolver.openOutputStream(uri)?.use { out -> file.inputStream().use { it.copyTo(out) } } ?: return false
        file.delete(); true
    }.getOrDefault(false)

    private fun showLicense() {
        val license = assets.open("GPL-3.0.txt").bufferedReader().use { it.readText() }
        android.app.AlertDialog.Builder(this).setTitle("Open source licenses")
            .setMessage("SONIC Android bundles youtubedl-android 0.18.1 and FFmpeg under GPL-3.0.\n\n$license")
            .setPositiveButton("Close", null).show()
    }

    private fun rounded(color: Int, radius: Int) = android.graphics.drawable.GradientDrawable().apply {
        setColor(color); cornerRadius = dp(radius).toFloat()
    }
    private fun dp(value: Int) = (value * resources.displayMetrics.density).toInt()
    private fun margin(l: Int, t: Int, r: Int, b: Int = 0) = LinearLayout.LayoutParams(-1, -2).apply {
        setMargins(dp(l), dp(t), dp(r), dp(b))
    }
}
