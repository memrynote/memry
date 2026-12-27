package com.memrynote.app.design

import androidx.compose.ui.graphics.Color
import kotlin.math.roundToInt
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class PaletteTest {
    @Test
    fun paletteNamesHexAndAlphaMatchTagColorsContract() {
        val expected =
            listOf(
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
                "stone" to 0x94_94_90L,
                "mauve" to 0xA4_94_AAL
            )
        assertEquals(expected.map { it.first }, Tokens.Palette.names)
        for ((name, hex) in expected) {
            assertEquals("hex mismatch for $name", hex, Tokens.Palette.hex(name))
        }
        assertEquals(0.12f, Tokens.Palette.chipFillAlpha)
    }

    @Test
    fun defaultNameHashesTagFoldMatchingDesktopCoreAndIos() {
        assertEquals("coral", Tokens.Palette.defaultName("Work"))
        assertEquals("coral", Tokens.Palette.defaultName("work"))
        assertEquals("emerald", Tokens.Palette.defaultName("İş"))
        assertEquals("emerald", Tokens.Palette.defaultName("iş"))
        assertEquals("emerald", Tokens.Palette.defaultName("I\u0307ş"))
        assertEquals("cyan", Tokens.Palette.defaultName("ΟΔΟΣ"))
        assertEquals("cyan", Tokens.Palette.defaultName("οδοσ"))
        assertEquals("cyan", Tokens.Palette.defaultName("οδος"))
    }

    @Test
    fun colorResolvesPaletteNameThenHexThenTagDefaultThenStone() {
        assertEquals(AdaptiveColor.colorFromRgb(0xE0_78_88L), Tokens.Palette.color("rose", tag = "Work"))
        assertEquals(AdaptiveColor.colorFromRgb(0x12_34_56L), Tokens.Palette.color("#123456", tag = "Work"))
        assertEquals(AdaptiveColor.colorFromRgb(0xD8_84_6CL), Tokens.Palette.color("unknown", tag = "Work"))
        assertEquals(AdaptiveColor.colorFromRgb(0xD8_84_6CL), Tokens.Palette.color(null, tag = "Work"))
        assertEquals(AdaptiveColor.colorFromRgb(0x94_94_90L), Tokens.Palette.color(null, tag = null))
        assertEquals(AdaptiveColor.colorFromRgb(0x94_94_90L), Tokens.Palette.color("bad", tag = null))
    }

    @Test
    fun lightChipLabelClearsAaOverSurfaceActiveChipFillForEveryPaletteHue() {
        val base = Tokens.Canvas.surfaceActive.light
        for (name in Tokens.Palette.names) {
            val hueRgb = Tokens.Palette.hex(name)!!
            val hueColor = AdaptiveColor.colorFromRgb(hueRgb)
            val label = Tokens.Palette.label(on = hueColor, dark = false)
            val labelRgb = colorToRgb(label)
            val fillRgb = composite(hueRgb, Tokens.Palette.chipFillAlpha.toDouble(), base)
            val ratio = AdaptiveColor.contrast(labelRgb, fillRgb)
            assertTrue("light chip label for $name is $ratio (< 4.5)", ratio >= 4.5)
            assertEquals(hueColor, Tokens.Palette.label(on = hueColor, dark = true))
        }
    }

    private fun colorToRgb(color: Color): Long {
        val r = (color.red * 255f).roundToInt().toLong()
        val g = (color.green * 255f).roundToInt().toLong()
        val b = (color.blue * 255f).roundToInt().toLong()
        return (r shl 16) or (g shl 8) or b
    }

    private fun composite(top: Long, alpha: Double, base: Long): Long {
        fun ch(shift: Int): Long {
            val fg = ((top shr shift) and 0xFFL).toDouble()
            val bg = ((base shr shift) and 0xFFL).toDouble()
            return (fg * alpha + bg * (1.0 - alpha)).roundToInt().toLong() shl shift
        }
        return ch(16) or ch(8) or ch(0)
    }

    @Test
    fun cachedLightLabelsMatchReferenceCalculationAcrossPaletteCustomAndAlphaInputs() {
        val samples =
            Tokens.Palette.names.map { AdaptiveColor.colorFromRgb(Tokens.Palette.hex(it)!!) } +
                listOf(
                    AdaptiveColor.colorFromRgb(0x12_34_56L),
                    AdaptiveColor.colorFromRgb(0xFF_EE_AAL),
                    AdaptiveColor.colorFromRgb(0x00_00_00L),
                    AdaptiveColor.colorFromRgb(0xFF_FF_FFL),
                    AdaptiveColor.colorFromRgb(0xE0_78_88L).copy(alpha = 0.5f),
                    AdaptiveColor.colorFromRgb(0x12_34_56L).copy(alpha = 0.25f)
                )

        for (color in samples) {
            val expectedLight = referenceLightLabel(color)
            // Call twice to exercise both cold compute and cache hit paths.
            assertEquals("cold light mismatch for $color", expectedLight, Tokens.Palette.label(color, dark = false))
            assertEquals("cached light mismatch for $color", expectedLight, Tokens.Palette.label(color, dark = false))
            assertEquals("dark mismatch for $color", color, Tokens.Palette.label(color, dark = true))
        }
    }

    private fun referenceLightLabel(on: Color): Color {
        val rgb = colorToRgb(on)
        val fill = composite(rgb, Tokens.Palette.chipFillAlpha.toDouble(), Tokens.Canvas.surfaceActive.light)
        if (AdaptiveColor.contrast(rgb, fill) >= 4.6) return on
        val r = on.red.toDouble()
        val g = on.green.toDouble()
        val b = on.blue.toDouble()
        val high = maxOf(r, g, b)
        val low = minOf(r, g, b)
        val lightness = (high + low) / 2.0
        val hue: Double
        val saturation: Double
        if (high <= low) {
            hue = 0.0
            saturation = 0.0
        } else {
            val delta = high - low
            saturation = if (lightness > 0.5) delta / (2.0 - high - low) else delta / (high + low)
            val sector =
                when (high) {
                    r -> (g - b) / delta + if (g < b) 6.0 else 0.0
                    g -> (b - r) / delta + 2.0
                    else -> (r - g) / delta + 4.0
                }
            hue = sector / 6.0
        }
        var lower = 0.0
        var upper = lightness
        repeat(24) {
            val mid = (lower + upper) / 2.0
            val candidate = referenceHslToRgb(hue, saturation, mid)
            if (AdaptiveColor.contrast(candidate, fill) >= 4.6) lower = mid else upper = mid
        }
        return AdaptiveColor.colorFromRgb(referenceHslToRgb(hue, saturation, lower)).copy(alpha = on.alpha)
    }

    private fun referenceHslToRgb(hue: Double, saturation: Double, lightness: Double): Long {
        val upper =
            if (lightness < 0.5) {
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
                    turn < 1.0 / 6.0 -> lower + (upper - lower) * 6.0 * turn
                    turn < 0.5 -> upper
                    turn < 2.0 / 3.0 -> lower + (upper - lower) * (2.0 / 3.0 - turn) * 6.0
                    else -> lower
                }
            return (value.coerceIn(0.0, 1.0) * 255).roundToInt().toLong()
        }
        return (channel(hue + 1.0 / 3.0) shl 16) or (channel(hue) shl 8) or channel(hue - 1.0 / 3.0)
    }
}
