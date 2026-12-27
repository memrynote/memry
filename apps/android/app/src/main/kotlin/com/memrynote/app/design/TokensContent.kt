package com.memrynote.app.design

import androidx.compose.runtime.Composable
import androidx.compose.runtime.ReadOnlyComposable
import androidx.compose.ui.graphics.Color
import java.util.Locale
import java.util.concurrent.ConcurrentHashMap
import kotlin.math.abs
import kotlin.math.roundToInt

open class ContentTokens internal constructor() {
    val names: List<String> =
        listOf("gray", "brown", "red", "orange", "yellow", "green", "blue", "purple", "pink")

    private val inks: Map<String, AdaptiveColor> =
        mapOf(
            "gray" to AdaptiveColor(light = 0x5F_5E_5BL, dark = 0xA8_A6_A2L),
            "brown" to AdaptiveColor(light = 0x6B_4A_3AL, dark = 0xCC_A4_8CL),
            "red" to AdaptiveColor(light = 0xB3_26_1EL, dark = 0xFF_8A_80L),
            "orange" to AdaptiveColor(light = 0x8A_4D_00L, dark = 0xE9_A2_4AL),
            "yellow" to AdaptiveColor(light = 0x6F_53_00L, dark = 0xD4_B4_4AL),
            "green" to AdaptiveColor(light = 0x3D_5A_55L, dark = 0x8F_BD_B4L),
            "blue" to AdaptiveColor(light = 0x0B_5E_86L, dark = 0x6F_B8_D9L),
            "purple" to AdaptiveColor(light = 0x5B_3A_96L, dark = 0xBC_A0_E8L),
            "pink" to AdaptiveColor(light = 0x97_14_5FL, dark = 0xF0_93_C4L)
        )

    private val fills: Map<String, AdaptiveColor> =
        mapOf(
            "gray" to AdaptiveColor(light = 0xEB_EC_EDL, dark = 0x2E_2E_30L),
            "brown" to AdaptiveColor(light = 0xE9_E5_E3L, dark = 0x33_2A_25L),
            "red" to AdaptiveColor(light = 0xFB_E4_E4L, dark = 0x3A_23_22L),
            "orange" to AdaptiveColor(light = 0xF6_E9_D9L, dark = 0x35_29_1AL),
            "yellow" to AdaptiveColor(light = 0xFB_F3_DBL, dark = 0x33_2C_18L),
            "green" to AdaptiveColor(light = 0xDD_ED_EAL, dark = 0x1F_2E_2CL),
            "blue" to AdaptiveColor(light = 0xDD_EB_F1L, dark = 0x1B_2B_33L),
            "purple" to AdaptiveColor(light = 0xEA_E4_F2L, dark = 0x2B_23_36L),
            "pink" to AdaptiveColor(light = 0xF4_DF_EBL, dark = 0x34_20_2BL)
        )

    fun ink(name: String): AdaptiveColor? = inks[name]

    fun fill(name: String): AdaptiveColor? = fills[name]
}

open class PaletteTokens internal constructor() {
    val chipFillAlpha: Float = 0.12f

    // Contract order from packages/contracts/src/tag-colors.ts; defaultName indexes into this list.
    val names: List<String> =
        listOf(
            "rose",
            "coral",
            "tangerine",
            "amber",
            "lemon",
            "sage",
            "emerald",
            "mint",
            "teal",
            "cyan",
            "sky",
            "cobalt",
            "indigo",
            "violet",
            "plum",
            "magenta",
            "slate",
            "sand",
            "stone",
            "mauve"
        )

    private val hexByName: Map<String, Long> =
        mapOf(
            "rose" to 0xE0_78_88L,
            "coral" to 0xD8_84_6CL,
            "tangerine" to 0xCC_94_56L,
            "amber" to 0xC4_A4_4EL,
            "lemon" to 0xB8_B4_4CL,
            "sage" to 0x7C_B8_6CL,
            "emerald" to 0x50_B8_88L,
            "mint" to 0x4C_C0_ACL,
            "teal" to 0x4A_B8_BEL,
            "cyan" to 0x52_AA_CCL,
            "sky" to 0x64_A0_D8L,
            "cobalt" to 0x74_8C_E0L,
            "indigo" to 0x8A_7C_D6L,
            "violet" to 0xA4_70_D0L,
            "plum" to 0xC0_6C_B0L,
            "magenta" to 0xD4_6C_96L,
            "slate" to 0x84_94_A8L,
            "sand" to 0xAD_A0_88L,
            "stone" to STONE_HEX,
            "mauve" to 0xA4_94_AAL
        )

    fun hex(name: String): Long? = hexByName[name]

    fun color(value: String?, tag: String? = null): Color {
        val parsedHex =
            if (value != null && value.length == HEX_LENGTH && value.startsWith('#')) {
                value.substring(1).toLongOrNull(HEX_RADIX)
            } else {
                null
            }
        val rgb =
            value?.let { hexByName[it] }
                ?: parsedHex
                ?: tag?.let { hexByName[defaultName(it)] }
                ?: STONE_HEX
        return AdaptiveColor.colorFromRgb(rgb)
    }

    fun defaultName(tag: String): String {
        var hash = 0
        for (unit in fold(tag)) {
            hash = hash * HASH_MULTIPLIER + unit.code
        }
        val index = (abs(hash.toLong()) % names.size).toInt()
        return names[index]
    }

    private val precomputedLightLabels: Map<Long, Color> by lazy {
        HashMap<Long, Color>(hexByName.size * 2).apply {
            for (hex in hexByName.values) {
                val color = AdaptiveColor.colorFromRgb(hex)
                put(color.value.toLong(), computeLightLabel(color))
            }
        }
    }

    private val customLightLabels = ConcurrentHashMap<Long, Color>()

    @Composable
    @ReadOnlyComposable
    fun label(on: Color): Color = label(on = on, dark = LocalMemryDark.current)

    fun label(on: Color, dark: Boolean): Color {
        if (dark) return on
        val opaque = if (on.alpha == 1f) on else on.copy(alpha = 1f)
        val key = opaque.value.toLong()
        val resolved =
            precomputedLightLabels[key]
                ?: customLightLabels[key]
                ?: computeLightLabel(opaque).also { computed ->
                    if (customLightLabels.size < MAX_CUSTOM_LABEL_CACHE) {
                        customLightLabels.putIfAbsent(key, computed)
                    }
                }
        return if (on.alpha == 1f) resolved else resolved.copy(alpha = on.alpha)
    }

    private fun computeLightLabel(on: Color): Color {
        val rgb = colorToRgb(on)
        val fill = compositeOver(rgb, chipFillAlpha.toDouble(), Tokens.Canvas.surfaceActive.light)
        return if (AdaptiveColor.contrast(rgb, fill) >= LIGHT_LABEL_CONTRAST) {
            on
        } else {
            val hsl = rgbToHsl(on.red.toDouble(), on.green.toDouble(), on.blue.toDouble())
            var lower = 0.0
            var upper = hsl.lightness
            repeat(BINARY_SEARCH_STEPS) {
                val mid = (lower + upper) / 2.0
                val candidate = hslToRgb(hsl.hue, hsl.saturation, mid)
                if (AdaptiveColor.contrast(candidate, fill) >= LIGHT_LABEL_CONTRAST) {
                    lower = mid
                } else {
                    upper = mid
                }
            }
            AdaptiveColor.colorFromRgb(hslToRgb(hsl.hue, hsl.saturation, lower)).copy(alpha = on.alpha)
        }
    }

    private fun fold(tag: String): String {
        val out = StringBuilder(tag.length)
        var afterI = false
        var index = 0
        while (index < tag.length) {
            val codePoint = tag.codePointAt(index)
            index += Character.charCount(codePoint)
            if (afterI && codePoint == COMBINING_DOT_ABOVE) continue
            val folded =
                when (codePoint) {
                    LATIN_CAPITAL_I_WITH_DOT -> "i"
                    GREEK_FINAL_SIGMA -> "\u03C3"
                    else -> String(Character.toChars(codePoint)).lowercase(Locale.ROOT)
                }
            out.append(folded)
            afterI = folded == "i"
        }
        return out.toString()
    }

    private data class Hsl(val hue: Double, val saturation: Double, val lightness: Double)

    private fun colorToRgb(color: Color): Long {
        val r = (color.red.coerceIn(0f, 1f) * CHANNEL_MAX).roundToInt().toLong()
        val g = (color.green.coerceIn(0f, 1f) * CHANNEL_MAX).roundToInt().toLong()
        val b = (color.blue.coerceIn(0f, 1f) * CHANNEL_MAX).roundToInt().toLong()
        return (r shl RED_SHIFT) or (g shl GREEN_SHIFT) or b
    }

    private fun compositeOver(top: Long, alpha: Double, base: Long): Long {
        fun channel(shift: Int): Long {
            val fg = ((top shr shift) and CHANNEL_MASK).toDouble()
            val bg = ((base shr shift) and CHANNEL_MASK).toDouble()
            return (fg * alpha + bg * (1.0 - alpha)).roundToInt().toLong() shl shift
        }
        return channel(RED_SHIFT) or channel(GREEN_SHIFT) or channel(0)
    }

    private fun rgbToHsl(r: Double, g: Double, b: Double): Hsl {
        val high = maxOf(r, g, b)
        val low = minOf(r, g, b)
        val lightness = (high + low) / 2.0
        if (high <= low) return Hsl(0.0, 0.0, lightness)
        val delta = high - low
        val saturation = if (lightness > HALF) delta / (2.0 - high - low) else delta / (high + low)
        val sector =
            when (high) {
                r -> (g - b) / delta + if (g < b) SEXTANTS else 0.0
                g -> (b - r) / delta + 2.0
                else -> (r - g) / delta + 4.0
            }
        return Hsl(sector / SEXTANTS, saturation, lightness)
    }

    private fun hslToRgb(hue: Double, saturation: Double, lightness: Double): Long {
        val upper =
            if (lightness < HALF) {
                lightness * (1.0 + saturation)
            } else {
                lightness + saturation - lightness * saturation
            }
        val lower = 2.0 * lightness - upper
        fun channel(offset: Double): Long {
            val turn =
                when {
                    offset < 0.0 -> offset + 1.0
                    offset > 1.0 -> offset - 1.0
                    else -> offset
                }
            val value =
                when {
                    turn < ONE_SIXTH -> lower + (upper - lower) * SEXTANTS * turn
                    turn < HALF -> upper
                    turn < TWO_THIRDS -> lower + (upper - lower) * (TWO_THIRDS - turn) * SEXTANTS
                    else -> lower
                }
            return (value.coerceIn(0.0, 1.0) * CHANNEL_MAX).roundToInt().toLong()
        }
        return (channel(hue + ONE_THIRD) shl RED_SHIFT) or
            (channel(hue) shl GREEN_SHIFT) or
            channel(hue - ONE_THIRD)
    }

    private companion object {
        const val STONE_HEX = 0x94_94_90L
        const val HEX_LENGTH = 7
        const val HEX_RADIX = 16
        const val HASH_MULTIPLIER = 31
        const val COMBINING_DOT_ABOVE = 0x0307
        const val LATIN_CAPITAL_I_WITH_DOT = 0x0130
        const val GREEK_FINAL_SIGMA = 0x03C2
        const val LIGHT_LABEL_CONTRAST = 4.6
        const val BINARY_SEARCH_STEPS = 24
        const val MAX_CUSTOM_LABEL_CACHE = 256
        const val CHANNEL_MAX = 255
        const val CHANNEL_MASK = 0xFFL
        const val RED_SHIFT = 16
        const val GREEN_SHIFT = 8
        const val HALF = 0.5
        const val SEXTANTS = 6.0
        const val ONE_SIXTH = 1.0 / 6.0
        const val ONE_THIRD = 1.0 / 3.0
        const val TWO_THIRDS = 2.0 / 3.0
    }
}

open class CodeTokens internal constructor() {
    val keyword = AdaptiveColor(light = 0xD7_3A_49L, dark = 0xF9_75_83L)
    val function = AdaptiveColor(light = 0x6F_42_C1L, dark = 0xB3_92_F0L)
    val string = AdaptiveColor(light = 0x03_2F_62L, dark = 0x9E_CB_FFL)
    val constant = AdaptiveColor(light = 0x00_5C_C5L, dark = 0x79_B8_FFL)
    val variable = AdaptiveColor(light = 0xE3_62_09L, dark = 0xFF_AB_70L)
    val comment = AdaptiveColor(light = 0x6A_73_7DL, dark = 0x6A_73_7DL)
    val plain = AdaptiveColor(light = 0x24_29_2EL, dark = 0xE1_E4_E8L)
}
