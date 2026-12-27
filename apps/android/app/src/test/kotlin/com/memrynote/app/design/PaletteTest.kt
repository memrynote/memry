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
}
