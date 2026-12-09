package com.sonicdownloader.mobile

import android.app.Activity
import android.graphics.Color
import android.os.Bundle
import android.view.Gravity
import android.view.View
import android.view.ViewGroup
import android.view.inputmethod.EditorInfo
import android.webkit.DownloadListener
import android.webkit.WebChromeClient
import android.webkit.WebResourceRequest
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.Button
import android.widget.EditText
import android.widget.LinearLayout
import android.widget.TextView
import android.widget.Toast
import android.net.Uri
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat

class DownloadBrowserActivity : Activity() {
    private lateinit var browser: WebView
    private lateinit var address: EditText
    private lateinit var status: TextView

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        window.statusBarColor = Color.rgb(9, 14, 24)
        window.navigationBarColor = Color.rgb(9, 14, 24)
        val root = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL; setPadding(16, 12, 16, 8); setBackgroundColor(Color.rgb(9, 14, 24)) }
        ViewCompat.setOnApplyWindowInsetsListener(root) { view, insets ->
            val bars = insets.getInsets(WindowInsetsCompat.Type.systemBars())
            view.setPadding(16, 12 + bars.top, 16, 8 + bars.bottom)
            insets
        }
        val bar = LinearLayout(this).apply { orientation = LinearLayout.HORIZONTAL; gravity = Gravity.CENTER_VERTICAL }
        address = EditText(this).apply {
            hint = "Search or enter a URL"; setSingleLine(true); textSize = 15f; setTextColor(Color.WHITE); setHintTextColor(0xff8795aa.toInt())
            setBackgroundColor(0xff151e2d.toInt()); setPadding(14, 4, 10, 4); imeOptions = EditorInfo.IME_ACTION_GO
            setOnEditorActionListener { _, action, _ -> if (action == EditorInfo.IME_ACTION_GO) { navigate(text.toString()); true } else false }
        }
        bar.addView(address, LinearLayout.LayoutParams(0, 52, 1f))
        bar.addView(actionButton("GO") { navigate(address.text.toString()) })
        root.addView(bar)
        val actions = LinearLayout(this).apply { gravity = Gravity.CENTER_VERTICAL; setPadding(0, 8, 0, 8) }
        actions.addView(actionButton("‹") { if (browser.canGoBack()) browser.goBack() })
        actions.addView(actionButton("›") { if (browser.canGoForward()) browser.goForward() })
        actions.addView(actionButton("↻") { browser.reload() })
        actions.addView(actionButton("FIND DOWNLOADS") { captureLinks() }, LinearLayout.LayoutParams(0, 44, 1f))
        root.addView(actions)
        status = TextView(this).apply { text = "Downloads from this page appear in Files."; setTextColor(0xff91a0b7.toInt()); textSize = 12f; setPadding(4, 4, 4, 8) }
        root.addView(status)
        browser = WebView(this).apply {
            setBackgroundColor(Color.rgb(9, 14, 24)); settings.javaScriptEnabled = true; settings.domStorageEnabled = true
            settings.allowFileAccess = false; settings.allowContentAccess = false; settings.javaScriptCanOpenWindowsAutomatically = false
            webChromeClient = WebChromeClient()
            webViewClient = object : WebViewClient() {
                override fun shouldOverrideUrlLoading(view: WebView?, request: WebResourceRequest?): Boolean = route(request?.url?.toString())
                @Suppress("DEPRECATION") override fun shouldOverrideUrlLoading(view: WebView?, url: String?): Boolean = route(url)
            }
            setDownloadListener(DownloadListener { url, _, contentDisposition, mimeType, _ -> enqueueUrl(url, contentDisposition, mimeType) })
        }
        root.addView(browser, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, 0, 1f))
        setContentView(root)
        navigate(intent.getStringExtra(EXTRA_URL) ?: "https://www.google.com")
    }

    private fun actionButton(label: String, onClick: () -> Unit) = Button(this).apply {
        text = label; isAllCaps = false; textSize = 12f; setTextColor(0xff73e4ca.toInt()); setBackgroundColor(Color.TRANSPARENT); setOnClickListener { onClick() }
    }

    private fun navigate(raw: String) {
        var target = raw.trim()
        if (target.isBlank()) return
        if (!target.contains("://") && !target.startsWith("magnet:")) target = if (target.contains(' ')) "https://www.google.com/search?q=" + Uri.encode(target) else "https://$target"
        if (target.startsWith("magnet:", true)) { TorrentDownloadService.enqueue(this, target); Toast.makeText(this, "Magnet added to torrent queue", Toast.LENGTH_SHORT).show(); return }
        val uri = runCatching { Uri.parse(target) }.getOrNull()
        if (uri?.scheme !in setOf("http", "https")) { Toast.makeText(this, "Only web and magnet links are supported", Toast.LENGTH_SHORT).show(); return }
        address.setText(target); browser.loadUrl(target)
    }

    private fun route(raw: String?): Boolean {
        if (raw.isNullOrBlank()) return true
        if (raw.startsWith("magnet:", true)) { TorrentDownloadService.enqueue(this, raw); Toast.makeText(this, "Magnet added to torrent queue", Toast.LENGTH_SHORT).show(); return true }
        val uri = runCatching { Uri.parse(raw) }.getOrNull() ?: return true
        return uri.scheme !in setOf("http", "https")
    }

    private fun enqueueUrl(url: String, disposition: String?, mimeType: String?) {
        val isTorrent = url.substringBefore('?').endsWith(".torrent", true) || mimeType.equals("application/x-bittorrent", true)
        if (url.startsWith("magnet:", true)) TorrentDownloadService.enqueue(this, url)
        else if (isTorrent) TorrentDownloadService.enqueueTorrentFileUrl(this, url)
        else {
            val name = android.webkit.URLUtil.guessFileName(url, disposition, mimeType)
            val result = runCatching { val id = ManagedDownloadStore.add(this, url, name, 0); DirectDownloadService.start(this, id); true }.getOrDefault(false)
            Toast.makeText(this, if (result) "Added to file downloads" else "Could not add that download", Toast.LENGTH_SHORT).show()
        }
    }

    private fun captureLinks() {
        val script = """(()=>{const a=[...document.querySelectorAll('a[href],video[src],audio[src],source[src]')].map(e=>e.href||e.src).filter(u=>/^https?:/i.test(u));return JSON.stringify([...new Set(a)].filter(u=>/\\.(zip|7z|rar|pdf|mp3|m4a|mp4|mkv|webm|torrent)(?:$|[?#])/i.test(u)||u.includes('download'))).slice(0,100)})()"""
        browser.evaluateJavascript(script) { result ->
            val links = runCatching { org.json.JSONArray(org.json.JSONTokener(result).nextValue().toString()) }.getOrNull()
            if (links == null || links.length() == 0) { status.text = "No obvious download links found. Tap a file link to queue it."; return@evaluateJavascript }
            var added = 0
            for (i in 0 until links.length()) {
                val link = links.optString(i)
                if (link.substringBefore('?').endsWith(".torrent", true)) TorrentDownloadService.enqueueTorrentFileUrl(this, link)
                else runCatching { val id = ManagedDownloadStore.add(this, link, android.webkit.URLUtil.guessFileName(link, null, null), 0); DirectDownloadService.start(this, id); added++ }
            }
            status.text = "Queued $added file link(s); torrent links are entering the torrent queue."
        }
    }

    override fun onBackPressed() { if (::browser.isInitialized && browser.canGoBack()) browser.goBack() else super.onBackPressed() }
    override fun onDestroy() { if (::browser.isInitialized) browser.destroy(); super.onDestroy() }

    companion object { const val EXTRA_URL = "browser_url" }
}

