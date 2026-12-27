package com.memrynote.app.design

import androidx.compose.ui.graphics.Color
import java.util.Locale
import kotlin.math.roundToInt
import kotlin.math.roundToLong
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow

enum class ThemeChoice {
    SYSTEM,
    LIGHT,
    WHITE,
    DARK
}

data class Appearance(val theme: ThemeChoice = ThemeChoice.SYSTEM, val accentHex: String = AccentColor.DEFAULT_HEX)

class AppearanceState(initial: Appearance = Appearance()) {
    private val state = MutableStateFlow(initial)
    val appearance: StateFlow<Appearance> = state.asStateFlow()

    fun update(theme: ThemeChoice, accentHex: String) {
        val normalizedHex = AccentColor.normalized(accentHex) ?: AccentColor.DEFAULT_HEX
        state.value = Appearance(theme = theme, accentHex = normalizedHex)
    }
}

object AccentColor {
    const val DEFAULT_HEX = "#f97316"

    private const val DEFAULT_RGB = 0xF9_73_16L
    private const val DEFAULT_INK_LIGHT = 0xB4_43_09L
    private const val DEFAULT_INK_DARK = 0xF4_A2_62L
    private const val INK_DARK_ON_FILL = 0x1A_1A_1AL
    private const val INK_LIGHT_ON_FILL = 0xFF_FF_FFL
    private const val LIGHT_CANVAS = 0xFF_FF_FFL
    private const val DARK_CANVAS = 0x12_12_12L
    private const val BLACK = 0x00_00_00L
    private const val WHITE = 0xFF_FF_FFL
    private const val HEX_LENGTH = 7
    private const val HEX_DIGITS = 6
    private const val HEX_SHIFT = 4
    private const val HEX_LETTER_OFFSET = 10
    private const val SHADE_CONTRAST_TARGET = 4.8
    private const val SHADE_MAX_STEPS = 20
    private const val SHADE_STEP_SIZE = 0.05
    private const val CHANNEL_MAX = 255
    private const val CHANNEL_MASK = 0xFFL
    private const val RED_SHIFT = 16
    private const val GREEN_SHIFT = 8

    val presets: List<Pair<String, String>> =
        listOf(
            "Indigo" to "#6366f1",
            "Amber" to "#f59e0b",
            "Emerald" to "#10b981",
            "Red" to "#ef4444",
            "Violet" to "#8b5cf6",
            "Cyan" to "#06b6d4",
            "Pink" to "#ec4899",
            "Orange" to "#f97316"
        )

    data class Palette(val fill: AdaptiveColor, val ink: AdaptiveColor, val foreground: AdaptiveColor)

    fun normalized(value: String): String? {
        val trimmed = value.trim().lowercase(Locale.ROOT)
        val prefixed = if (trimmed.startsWith('#')) trimmed else "#$trimmed"
        val digits = prefixed.substring(1)
        val valid = prefixed.length == HEX_LENGTH && digits.all { it in '0'..'9' || it in 'a'..'f' }
        return if (valid) prefixed else null
    }

    fun rgb(hex: String): Long = parseRgbOrNull(hex) ?: DEFAULT_RGB

    internal fun parseRgbOrNull(value: String): Long? {
        var start = 0
        var end = value.length
        while (start < end && value[start].isWhitespace()) start += 1
        while (end > start && value[end - 1].isWhitespace()) end -= 1
        if (start < end && value[start] == '#') start += 1
        if (end - start != HEX_DIGITS) return null
        var rgb = 0L
        var valid = true
        var index = start
        while (index < end && valid) {
            val digit = hexDigit(value[index])
            if (digit < 0) {
                valid = false
            } else {
                rgb = (rgb shl HEX_SHIFT) or digit.toLong()
                index += 1
            }
        }
        return if (valid) rgb else null
    }

    private fun hexDigit(ch: Char): Int = when (ch) {
        in '0'..'9' -> ch - '0'
        in 'a'..'f' -> ch - 'a' + HEX_LETTER_OFFSET
        in 'A'..'F' -> ch - 'A' + HEX_LETTER_OFFSET
        else -> -1
    }

    fun hex(color: Color): String {
        val r = (color.red.coerceIn(0f, 1f) * CHANNEL_MAX).roundToInt()
        val g = (color.green.coerceIn(0f, 1f) * CHANNEL_MAX).roundToInt()
        val b = (color.blue.coerceIn(0f, 1f) * CHANNEL_MAX).roundToInt()
        return String.format(Locale.ROOT, "#%02x%02x%02x", r, g, b)
    }

    fun palette(hex: String): Palette {
        val value = rgb(hex)
        if (value == DEFAULT_RGB) {
            return Palette(
                fill = AdaptiveColor(light = value, dark = value),
                ink = AdaptiveColor(light = DEFAULT_INK_LIGHT, dark = DEFAULT_INK_DARK),
                foreground = AdaptiveColor(light = INK_DARK_ON_FILL, dark = INK_DARK_ON_FILL)
            )
        }
        val lightInk = shade(value, toward = BLACK, against = LIGHT_CANVAS)
        val darkInk = shade(value, toward = WHITE, against = DARK_CANVAS)
        val onFill =
            if (AdaptiveColor.contrast(value, INK_DARK_ON_FILL) >=
                AdaptiveColor.contrast(value, INK_LIGHT_ON_FILL)
            ) {
                INK_DARK_ON_FILL
            } else {
                INK_LIGHT_ON_FILL
            }
        return Palette(
            fill = AdaptiveColor(light = value, dark = value),
            ink = AdaptiveColor(light = lightInk, dark = darkInk),
            foreground = AdaptiveColor(light = onFill, dark = onFill)
        )
    }

    fun shade(color: Long, toward: Long, against: Long): Long {
        var stepIndex = 0
        var mixed = color
        while (AdaptiveColor.contrast(mixed, against) < SHADE_CONTRAST_TARGET && stepIndex < SHADE_MAX_STEPS) {
            stepIndex += 1
            mixed = mix(color, toward, stepIndex * SHADE_STEP_SIZE)
        }
        return mixed
    }

    private fun mix(a: Long, b: Long, t: Double): Long {
        fun channel(shift: Int): Long {
            val from = ((a shr shift) and CHANNEL_MASK).toDouble()
            val to = ((b shr shift) and CHANNEL_MASK).toDouble()
            return (from + (to - from) * t).roundToLong() shl shift
        }
        return channel(RED_SHIFT) or channel(GREEN_SHIFT) or channel(0)
    }
}
