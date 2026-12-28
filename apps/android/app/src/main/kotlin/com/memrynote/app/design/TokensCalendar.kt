package com.memrynote.app.design

import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import java.util.concurrent.ConcurrentHashMap
import kotlin.math.roundToLong

open class TokensCalendar internal constructor() {
    val surfaceAlpha: Float = 0.09f
    val endedOpacity: Float = 0.6f
    val railWidth: Dp = 3.dp
    val hourHeight: Dp = 56.dp
    val gutterWidth: Dp = 56.dp
    val chipRadius: Dp = Tokens.Radius.small
    val compactTitleMinWidth: Dp = 20.dp
    val nowLineWidth: Dp = 2.dp
    val nowDot: Dp = 8.dp
    val dayCircle: Dp = 36.dp
    val dot: Dp = 5.dp

    val indigo =
        Tokens.Calendar.Hue(
            rail = AdaptiveColor(light = 0x3E_63_DDL, dark = 0x5B_7F_FFL),
            surface = AdaptiveColor(light = 0xEC_EF_FBL, dark = 0x1B_22_3CL),
            meta = AdaptiveColor(light = 0x34_53_BDL, dark = 0x9E_B1_FFL)
        )
    val violet =
        Tokens.Calendar.Hue(
            rail = AdaptiveColor(light = 0x8E_4E_C6L, dark = 0xA8_75_E6L),
            surface = AdaptiveColor(light = 0xF4_EE_F9L, dark = 0x2A_20_33L),
            meta = AdaptiveColor(light = 0x81_45_B5L, dark = 0xD1_9D_FFL)
        )
    val green =
        Tokens.Calendar.Hue(
            rail = AdaptiveColor(light = 0x30_A4_6CL, dark = 0x33_B0_74L),
            surface = AdaptiveColor(light = 0xE8_F5_EFL, dark = 0x16_2B_22L),
            meta = AdaptiveColor(light = 0x18_74_4AL, dark = 0x3D_D6_8CL)
        )
    val cyan =
        Tokens.Calendar.Hue(
            rail = AdaptiveColor(light = 0x00_A2_C7L, dark = 0x23_AF_D0L),
            surface = AdaptiveColor(light = 0xE6_F6_F9L, dark = 0x13_2A_31L),
            meta = AdaptiveColor(light = 0x0C_6F_88L, dark = 0x4C_CC_E6L)
        )
    val amber =
        Tokens.Calendar.Hue(
            rail = AdaptiveColor(light = 0xF5_A5_24L, dark = 0xFF_C5_3DL),
            surface = AdaptiveColor(light = 0xFE_F4_E4L, dark = 0x33_2A_16L),
            meta = AdaptiveColor(light = 0x93_55_00L, dark = 0xFF_CA_16L)
        )
    val pink =
        Tokens.Calendar.Hue(
            rail = AdaptiveColor(light = 0xD6_40_9FL, dark = 0xE4_58_9FL),
            surface = AdaptiveColor(light = 0xFB_EB_F5L, dark = 0x33_1A_2BL),
            meta = AdaptiveColor(light = 0xB8_24_7FL, dark = 0xFF_8D_CCL)
        )

    // Contract order from packages/contracts/src/calendar-colors.ts (CALENDAR_EVENT_COLORS).
    val eventColors: List<Pair<String, Long>> =
        listOf(
            "tomato" to 0xD5_00_00L,
            "flamingo" to 0xE6_7C_73L,
            "tangerine" to 0xF4_51_1EL,
            "banana" to 0xF6_BF_26L,
            "sage" to 0x33_B6_79L,
            "basil" to 0x0B_80_43L,
            "peacock" to 0x03_9B_E5L,
            "blueberry" to 0x3F_51_B5L,
            "lavender" to 0x79_86_CBL,
            "grape" to 0x8E_24_AAL,
            "graphite" to 0x61_61_61L
        )

    val chipTitle = TypeRole(TypeRole.Ramp.CAPTION, weight = FontWeight.SemiBold)
    val chipMeta = TypeRole(TypeRole.Ramp.MICRO)
    val yearDay = TypeRole(TypeRole.Ramp.MICRO)
    val gutter = TypeRole(TypeRole.Ramp.MICRO)
    val weekdayLetter = TypeRole(TypeRole.Ramp.MICRO, weight = FontWeight.SemiBold)

    fun hue(visualType: String): Tokens.Calendar.Hue = when (visualType) {
        "external_event" -> violet
        "task" -> green
        "reminder" -> cyan
        "snooze" -> amber
        "note", "note_date" -> pink
        else -> indigo
    }

    private val precomputedEventHues: Map<Long, Tokens.Calendar.Hue> by lazy {
        HashMap<Long, Tokens.Calendar.Hue>(eventColors.size * 2).apply {
            for ((_, rgb) in eventColors) {
                put(rgb, computeHueForRgb(rgb))
            }
        }
    }

    private val customHueCache = ConcurrentHashMap<Long, Tokens.Calendar.Hue>()

    fun hueFromHex(hex: String): Tokens.Calendar.Hue? {
        val rgb = AccentColor.parseRgbOrNull(hex) ?: return null
        return precomputedEventHues[rgb]
            ?: customHueCache[rgb]
            ?: computeHueForRgb(rgb).also { computed ->
                if (customHueCache.size < MAX_CUSTOM_HUE_CACHE) {
                    customHueCache.putIfAbsent(rgb, computed)
                }
            }
    }

    private fun computeHueForRgb(rgb: Long): Tokens.Calendar.Hue {
        val lightSurface = mix(LIGHT_CANVAS, rgb, surfaceAlpha.toDouble())
        val darkSurface = mix(DARK_CANVAS, rgb, DARK_SURFACE_ALPHA)
        return Tokens.Calendar.Hue(
            rail = AdaptiveColor(light = rgb, dark = rgb),
            surface = AdaptiveColor(light = lightSurface, dark = darkSurface),
            meta =
                AdaptiveColor(
                    light = AccentColor.shade(rgb, toward = BLACK, against = lightSurface),
                    dark = AccentColor.shade(rgb, toward = WHITE, against = darkSurface)
                )
        )
    }

    fun mix(base: Long, over: Long, amount: Double): Long {
        fun channel(shift: Int): Long {
            val from = ((base shr shift) and CHANNEL_MASK).toDouble()
            val to = ((over shr shift) and CHANNEL_MASK).toDouble()
            return (from + (to - from) * amount).roundToLong() shl shift
        }
        return channel(RED_SHIFT) or channel(GREEN_SHIFT) or channel(0)
    }

    private companion object {
        const val LIGHT_CANVAS = 0xFF_FF_FFL
        const val DARK_CANVAS = 0x12_12_12L
        const val BLACK = 0x00_00_00L
        const val WHITE = 0xFF_FF_FFL
        const val DARK_SURFACE_ALPHA = 0.18
        const val CHANNEL_MASK = 0xFFL
        const val RED_SHIFT = 16
        const val GREEN_SHIFT = 8
        const val MAX_CUSTOM_HUE_CACHE = 256
    }
}
