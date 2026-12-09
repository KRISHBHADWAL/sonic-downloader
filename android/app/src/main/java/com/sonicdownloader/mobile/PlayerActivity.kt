package com.sonicdownloader.mobile

import android.app.Activity
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.LinearGradient
import android.graphics.Paint
import android.graphics.PixelFormat
import android.graphics.RectF
import android.graphics.Shader
import android.graphics.drawable.Drawable
import android.os.Bundle
import android.view.Gravity
import android.view.View
import android.view.ViewGroup
import android.view.animation.AccelerateDecelerateInterpolator
import android.widget.FrameLayout
import android.widget.ImageView
import android.widget.LinearLayout
import android.widget.TextView
import android.widget.Toast
import android.animation.ObjectAnimator
import android.animation.PropertyValuesHolder
import android.animation.ValueAnimator
import androidx.media3.common.MediaItem
import androidx.media3.common.MediaMetadata
import androidx.media3.common.PlaybackException
import androidx.media3.common.Player
import androidx.media3.exoplayer.ExoPlayer
import androidx.media3.ui.AspectRatioFrameLayout
import androidx.media3.ui.PlayerView

class PlayerActivity : Activity() {
    private var player: ExoPlayer? = null
    private var artworkPulse: ObjectAnimator? = null
    private var artworkView: View? = null

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        window.statusBarColor = Color.rgb(9, 14, 24)
        window.navigationBarColor = Color.rgb(9, 14, 24)

        val uri = intent.data
        if (uri == null || uri.scheme != "content" || uri.authority != "media") {
            Toast.makeText(this, "The saved media file is unavailable.", Toast.LENGTH_LONG).show()
            finish()
            return
        }

        val title = intent.getStringExtra(EXTRA_TITLE).orEmpty().ifBlank { "Now playing" }
        val audio = intent.getBooleanExtra(EXTRA_IS_AUDIO, false)
        val root = FrameLayout(this).apply {
            background = android.graphics.drawable.GradientDrawable(
                android.graphics.drawable.GradientDrawable.Orientation.TL_BR,
                intArrayOf(Color.rgb(13, 28, 48), Color.rgb(10, 13, 28), Color.rgb(20, 12, 36))
            )
        }

        val view = PlayerView(this).apply {
            useController = true
            controllerAutoShow = true
            controllerShowTimeoutMs = 4_500
            resizeMode = AspectRatioFrameLayout.RESIZE_MODE_FIT
            setShowBuffering(PlayerView.SHOW_BUFFERING_WHEN_PLAYING)
            setKeepContentOnPlayerReset(true)
            setDefaultArtwork(SonicAudioArtwork())
            setShutterBackgroundColor(Color.TRANSPARENT)
            setBackgroundColor(Color.TRANSPARENT)
        }
        root.addView(view, FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT))
        addHeader(root, title, audio)
        setContentView(root)

        if (audio && ValueAnimator.areAnimatorsEnabled()) {
            artworkView = view.findViewById<ImageView>(androidx.media3.ui.R.id.exo_artwork)
            artworkPulse = artworkView?.let { artwork ->
                ObjectAnimator.ofPropertyValuesHolder(
                    artwork,
                    PropertyValuesHolder.ofFloat(View.SCALE_X, 1f, 1.035f),
                    PropertyValuesHolder.ofFloat(View.SCALE_Y, 1f, 1.035f)
                ).apply {
                    duration = 2_100
                    repeatCount = ValueAnimator.INFINITE
                    repeatMode = ValueAnimator.REVERSE
                    interpolator = AccelerateDecelerateInterpolator()
                }
            }
        }

        player = ExoPlayer.Builder(this).build().also { engine ->
            view.player = engine
            engine.addListener(object : Player.Listener {
                override fun onIsPlayingChanged(isPlaying: Boolean) {
                    if (isPlaying && audio) artworkPulse?.start()
                    else {
                        artworkPulse?.cancel()
                        artworkView?.scaleX = 1f
                        artworkView?.scaleY = 1f
                    }
                }

                override fun onPlayerError(error: PlaybackException) {
                    Toast.makeText(this@PlayerActivity, "This file could not be played: ${error.errorCodeName}", Toast.LENGTH_LONG).show()
                }
            })
            val metadata = MediaMetadata.Builder().setTitle(title).build()
            engine.setMediaItem(MediaItem.Builder().setUri(uri).setMediaMetadata(metadata).build())
            engine.prepare()
            engine.playWhenReady = true
        }

        if (ValueAnimator.areAnimatorsEnabled()) {
            root.alpha = 0f
            root.translationY = dp(7).toFloat()
            root.animate().alpha(1f).translationY(0f).setDuration(220).setInterpolator(AccelerateDecelerateInterpolator()).start()
        }
    }

    private fun addHeader(root: FrameLayout, title: String, audio: Boolean) {
        val header = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            setPadding(dp(12), dp(8), dp(18), dp(9))
            background = android.graphics.drawable.GradientDrawable(
                android.graphics.drawable.GradientDrawable.Orientation.TOP_BOTTOM,
                intArrayOf(0xE6090E18.toInt(), 0x00090E18)
            )
        }

        val back = TextView(this).apply {
            text = "‹"
            textSize = 38f
            gravity = Gravity.CENTER
            setTextColor(Color.rgb(147, 244, 255))
            contentDescription = "Back to Sonic"
            isClickable = true
            isFocusable = true
            setOnClickListener { finish() }
        }
        header.addView(back, LinearLayout.LayoutParams(dp(48), dp(52)))

        val labels = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL; gravity = Gravity.CENTER_VERTICAL }
        labels.addView(TextView(this).apply {
            text = if (audio) "SONIC / AUDIO PLAYER" else "SONIC / VIDEO PLAYER"
            textSize = 9f
            letterSpacing = .16f
            setTextColor(Color.rgb(101, 242, 255))
        })
        labels.addView(TextView(this).apply {
            text = title
            textSize = 14f
            maxLines = 1
            ellipsize = android.text.TextUtils.TruncateAt.END
            setTextColor(Color.rgb(238, 247, 255))
            setPadding(0, dp(3), 0, 0)
        })
        header.addView(labels, LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f))
        val params = FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, dp(76), Gravity.TOP)
        root.addView(header, params)
        if (ValueAnimator.areAnimatorsEnabled()) {
            header.alpha = 0f
            header.translationY = -dp(6).toFloat()
            header.animate().alpha(1f).translationY(0f).setDuration(260).setStartDelay(70)
                .setInterpolator(AccelerateDecelerateInterpolator()).start()
        }
    }

    override fun onStop() {
        artworkPulse?.cancel()
        artworkPulse = null
        artworkView = null
        player?.release()
        player = null
        super.onStop()
    }

    private fun dp(value: Int): Int = (value * resources.displayMetrics.density).toInt()

    companion object {
        const val EXTRA_TITLE = "com.sonicdownloader.mobile.player.TITLE"
        const val EXTRA_IS_AUDIO = "com.sonicdownloader.mobile.player.IS_AUDIO"
    }
}

private class SonicAudioArtwork : Drawable() {
    private val paint = Paint(Paint.ANTI_ALIAS_FLAG)

    override fun draw(canvas: Canvas) {
        val area = bounds
        if (area.isEmpty) return
        val width = area.width().toFloat()
        val height = area.height().toFloat()
        val radius = minOf(width, height) * .46f
        val centerX = area.exactCenterX()
        val centerY = area.exactCenterY()

        paint.shader = LinearGradient(area.left.toFloat(), area.top.toFloat(), area.right.toFloat(), area.bottom.toFloat(),
            intArrayOf(Color.rgb(15, 42, 64), Color.rgb(39, 29, 71), Color.rgb(13, 18, 35)), null, Shader.TileMode.CLAMP)
        canvas.drawRoundRect(RectF(area), radius * .14f, radius * .14f, paint)
        paint.shader = null

        paint.style = Paint.Style.STROKE
        paint.strokeWidth = radius * .012f
        paint.color = 0x4165F2FF
        canvas.drawCircle(centerX, centerY, radius * .78f, paint)
        paint.color = 0x6679A8FA
        canvas.drawCircle(centerX, centerY, radius * .62f, paint)
        paint.style = Paint.Style.FILL
        paint.color = 0x1F65F2FF
        canvas.drawCircle(centerX, centerY, radius * .5f, paint)

        val heights = floatArrayOf(.28f, .52f, .38f, .78f, .56f, .9f, .45f, .7f, .34f)
        val barWidth = radius * .085f
        val gap = radius * .065f
        val total = heights.size * barWidth + (heights.size - 1) * gap
        val start = centerX - total / 2f
        paint.color = Color.rgb(137, 245, 255)
        for (index in heights.indices) {
            val barHeight = radius * heights[index] * .72f
            val left = start + index * (barWidth + gap)
            canvas.drawRoundRect(left, centerY - barHeight / 2f, left + barWidth, centerY + barHeight / 2f,
                barWidth / 2f, barWidth / 2f, paint)
        }
    }

    override fun setAlpha(alpha: Int) { paint.alpha = alpha; invalidateSelf() }
    override fun setColorFilter(colorFilter: android.graphics.ColorFilter?) { paint.colorFilter = colorFilter; invalidateSelf() }
    @Deprecated("Deprecated in Android graphics APIs")
    override fun getOpacity(): Int = PixelFormat.TRANSLUCENT
    override fun getIntrinsicWidth(): Int = 720
    override fun getIntrinsicHeight(): Int = 720
}
