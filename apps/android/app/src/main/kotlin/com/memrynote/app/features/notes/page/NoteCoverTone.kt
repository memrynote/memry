package com.memrynote.app.features.notes.page

import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Rect
import androidx.core.graphics.createBitmap
import com.memrynote.app.design.AdaptiveColor
import kotlin.math.ceil
import kotlin.math.max
import kotlin.math.min
import kotlin.math.roundToInt
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

data class NoteCoverTone(val rows: List<Double>, val imageWidth: Float?, val imageHeight: Float?) {
    fun luminance(stripPx: Float, scrolledPx: Float, bandWidthPx: Float, bandHeightPx: Float, focus: Int): Double {
        if (rows.isEmpty() || bandWidthPx <= 0f || bandHeightPx <= 0f) return 0.0
        var drawnHeight = bandHeightPx
        val imgW = imageWidth
        val imgH = imageHeight
        val hasSize = imgW != null && imgH != null
        if (hasSize && imgW > 0f && imgH > 0f) {
            val scale = max(bandWidthPx / imgW, bandHeightPx / imgH)
            drawnHeight = imgH * scale
        }
        val above = (drawnHeight - bandHeightPx) * focus / PERCENT_MAX
        val start = above + scrolledPx.coerceIn(0f, bandHeightPx)
        val top = (start / drawnHeight).toDouble()
        val bottom = (min(start + stripPx, above + bandHeightPx) / drawnHeight).toDouble()
        val count = rows.size.toDouble()
        val first = min((top * count).toInt().coerceAtLeast(0), rows.lastIndex)
        val last = max(first, min(ceil(bottom * count).toInt(), rows.size) - 1)
        var sum = 0.0
        for (i in first..last) {
            sum += rows[i]
        }
        return sum / (last - first + 1)
    }

    companion object {
        const val ROW_COUNT = 32
        private const val COLUMN_COUNT = 8
        private const val PERCENT_MAX = 100f
        private const val CHANNEL_MASK = 0xFFL
        private const val RED_SHIFT = 16
        private const val GREEN_SHIFT = 8
        private const val CONTRAST_OFFSET = 0.05
        private const val WHITE_NUMERATOR = 1.05
        private const val RGB_MASK = 0x00_FF_FF_FFL

        fun fromWash(wash: NoteCoverWash): NoteCoverTone {
            val from = wash.stops.fromRgb
            val to = wash.stops.toRgb
            val fromR = ((from shr RED_SHIFT) and CHANNEL_MASK).toDouble()
            val fromG = ((from shr GREEN_SHIFT) and CHANNEL_MASK).toDouble()
            val fromB = (from and CHANNEL_MASK).toDouble()
            val toR = ((to shr RED_SHIFT) and CHANNEL_MASK).toDouble()
            val toG = ((to shr GREEN_SHIFT) and CHANNEL_MASK).toDouble()
            val toB = (to and CHANNEL_MASK).toDouble()
            val rows =
                List(ROW_COUNT) { row ->
                    val position = (0.5 + (row + 0.5) / ROW_COUNT) / 2.0
                    val r = (fromR + (toR - fromR) * position).roundToInt().coerceIn(0, 255).toLong()
                    val g = (fromG + (toG - fromG) * position).roundToInt().coerceIn(0, 255).toLong()
                    val b = (fromB + (toB - fromB) * position).roundToInt().coerceIn(0, 255).toLong()
                    AdaptiveColor.relativeLuminance((r shl RED_SHIFT) or (g shl GREEN_SHIFT) or b)
                }
            return NoteCoverTone(rows = rows, imageWidth = null, imageHeight = null)
        }

        suspend fun fromBitmap(
            bitmap: Bitmap,
            useBitmapSize: Boolean,
            dispatcher: CoroutineDispatcher = Dispatchers.Default
        ): NoteCoverTone? = withContext(dispatcher) {
            if (bitmap.isRecycled || bitmap.width <= 0 || bitmap.height <= 0) return@withContext null
            val small = createBitmap(COLUMN_COUNT, ROW_COUNT)
            try {
                val canvas = Canvas(small)
                canvas.drawBitmap(
                    bitmap,
                    Rect(0, 0, bitmap.width, bitmap.height),
                    Rect(0, 0, COLUMN_COUNT, ROW_COUNT),
                    null
                )
                val pixels = IntArray(COLUMN_COUNT * ROW_COUNT)
                small.getPixels(pixels, 0, COLUMN_COUNT, 0, 0, COLUMN_COUNT, ROW_COUNT)
                val rows =
                    List(ROW_COUNT) { row ->
                        var sum = 0.0
                        val rowStart = row * COLUMN_COUNT
                        for (col in 0 until COLUMN_COUNT) {
                            val rgb = pixels[rowStart + col].toLong() and RGB_MASK
                            sum += AdaptiveColor.relativeLuminance(rgb)
                        }
                        sum / COLUMN_COUNT
                    }
                NoteCoverTone(
                    rows = rows,
                    imageWidth = if (useBitmapSize) bitmap.width.toFloat() else null,
                    imageHeight = if (useBitmapSize) bitmap.height.toFloat() else null
                )
            } finally {
                small.recycle()
            }
        }

        /**
         * Returns `true` when dark status-bar icons (light bar appearance) contrast more strongly
         * against the cover strip, `false` when light icons contrast more strongly, or `null`
         * when no cover strip is under the status bar.
         */
        fun prefersLightStatusBarAppearance(luminance: Double?, underStatusBar: Boolean): Boolean? {
            if (luminance == null || !underStatusBar) return null
            val lightIconsContrast = WHITE_NUMERATOR / (luminance + CONTRAST_OFFSET)
            val darkIconsContrast = (luminance + CONTRAST_OFFSET) / CONTRAST_OFFSET
            return darkIconsContrast >= lightIconsContrast
        }
    }
}
