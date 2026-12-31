package com.memrynote.app.features.notes.render

import android.app.Activity
import android.webkit.WebView
import android.widget.FrameLayout
import kotlin.math.roundToInt

internal const val STAGE_WIDTH = 2048
internal const val STAGE_HEIGHT = 4096

internal class BlockRenderHost {
    private var frame: FrameLayout? = null
    val attached: Boolean get() = frame != null

    var view: WebView? = null
        set(value) {
            frame?.removeView(field)
            field = value
            mount()
        }

    fun attach(activity: Activity) {
        frame?.removeView(view)
        frame = activity.findViewById(android.R.id.content)
        mount()
    }

    fun detach(activity: Activity) {
        if (frame === activity.findViewById<FrameLayout>(android.R.id.content)) {
            frame?.removeView(view)
            frame = null
        }
    }

    private fun mount() {
        val web = view ?: return
        val density = web.resources.displayMetrics.density
        val width = (STAGE_WIDTH * density).roundToInt()
        val height = (STAGE_HEIGHT * density).roundToInt()
        frame?.addView(web, 0, FrameLayout.LayoutParams(width, height))
    }
}
