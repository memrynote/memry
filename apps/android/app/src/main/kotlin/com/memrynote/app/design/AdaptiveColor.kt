package com.memrynote.app.design

import androidx.compose.runtime.Composable
import androidx.compose.runtime.ReadOnlyComposable
import androidx.compose.ui.graphics.Color
import kotlin.math.pow

data class AdaptiveColor(val light: Long, val dark: Long) {
    fun resolve(dark: Boolean): Color = colorFromRgb(if (dark) this.dark else light)

    val color: Color
        @Composable
        @ReadOnlyComposable
        get() = resolve(LocalMemryDark.current)

    companion object {
        private const val ALPHA_OPAQUE = 0xFF_00_00_00L
        private const val RGB_MASK = 0x00_FF_FF_FFL
        private const val CHANNEL_MASK = 0xFFL
        private const val RED_SHIFT = 16
        private const val GREEN_SHIFT = 8
        private const val CHANNEL_MAX = 255.0
        private const val LINEAR_THRESHOLD = 0.03928
        private const val LINEAR_DIVISOR = 12.92
        private const val GAMMA_OFFSET = 0.055
        private const val GAMMA_DIVISOR = 1.055
        private const val GAMMA_EXPONENT = 2.4
        private const val LUMINANCE_RED = 0.2126
        private const val LUMINANCE_GREEN = 0.7152
        private const val LUMINANCE_BLUE = 0.0722
        private const val CONTRAST_OFFSET = 0.05

        fun colorFromRgb(rgb: Long): Color = Color(ALPHA_OPAQUE or (rgb and RGB_MASK))

        fun relativeLuminance(rgb: Long): Double {
            val red = ((rgb shr RED_SHIFT) and CHANNEL_MASK).toDouble() / CHANNEL_MAX
            val green = ((rgb shr GREEN_SHIFT) and CHANNEL_MASK).toDouble() / CHANNEL_MAX
            val blue = (rgb and CHANNEL_MASK).toDouble() / CHANNEL_MAX
            return LUMINANCE_RED * linearize(red) +
                LUMINANCE_GREEN * linearize(green) +
                LUMINANCE_BLUE * linearize(blue)
        }

        fun contrast(a: Long, b: Long): Double {
            val first = relativeLuminance(a)
            val second = relativeLuminance(b)
            return (maxOf(first, second) + CONTRAST_OFFSET) / (minOf(first, second) + CONTRAST_OFFSET)
        }

        private fun linearize(channel: Double): Double = if (channel <= LINEAR_THRESHOLD) {
            channel / LINEAR_DIVISOR
        } else {
            ((channel + GAMMA_OFFSET) / GAMMA_DIVISOR).pow(GAMMA_EXPONENT)
        }
    }
}
