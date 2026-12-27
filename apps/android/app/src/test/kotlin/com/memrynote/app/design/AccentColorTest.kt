package com.memrynote.app.design

import androidx.compose.ui.graphics.Color
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class AccentColorTest {
    @Test
    fun defaultAccentKeepsDocumentedOrangeAndHandPickedInk() {
        assertEquals("#f97316", AccentColor.DEFAULT_HEX)
        val palette = AccentColor.palette(AccentColor.DEFAULT_HEX)
        assertEquals(0xF9_73_16L, palette.fill.light)
        assertEquals(0xF9_73_16L, palette.fill.dark)
        assertEquals(0xB4_43_09L, palette.ink.light)
        assertEquals(0xF4_A2_62L, palette.ink.dark)
        assertEquals(0x1A_1A_1AL, palette.foreground.light)
        assertEquals(0x1A_1A_1AL, palette.foreground.dark)
    }

    @Test
    fun allPresetsAndExtremesYieldReadableInkAndBestForeground() {
        val samples =
            listOf(AccentColor.DEFAULT_HEX) +
                AccentColor.presets.map { it.second } +
                listOf("#000000", "#ffffff", "#808080")

        for (hex in samples) {
            val palette = AccentColor.palette(hex)
            val lightRatio = AdaptiveColor.contrast(palette.ink.light, 0xFF_FF_FFL)
            val darkRatio = AdaptiveColor.contrast(palette.ink.dark, 0x12_12_12L)
            assertTrue("light ink for $hex is $lightRatio (< 4.5)", lightRatio >= 4.5)
            assertTrue("dark ink for $hex is $darkRatio (< 4.5)", darkRatio >= 4.5)

            val expectedForeground =
                if (AdaptiveColor.contrast(palette.fill.light, 0x1A_1A_1AL) >=
                    AdaptiveColor.contrast(palette.fill.light, 0xFF_FF_FFL)
                ) {
                    0x1A_1A_1AL
                } else {
                    0xFF_FF_FFL
                }
            assertEquals("foreground for $hex", expectedForeground, palette.foreground.light)
            assertEquals("dark foreground for $hex", expectedForeground, palette.foreground.dark)
        }
    }

    @Test
    fun normalizedAcceptsSixDigitHexAndRejectsShortOrInvalidStrings() {
        assertEquals("#f97316", AccentColor.normalized("F97316"))
        assertEquals("#f97316", AccentColor.normalized("#F97316"))
        assertEquals("#6366f1", AccentColor.normalized("  #6366F1 "))
        assertNull(AccentColor.normalized("#fff"))
        assertNull(AccentColor.normalized("fff"))
        assertNull(AccentColor.normalized("#12345g"))
        assertNull(AccentColor.normalized(""))
        assertNull(AccentColor.normalized("#1234567"))
    }

    @Test
    fun hexFormatsColorAsLowercaseSixDigitHex() {
        assertEquals("#f97316", AccentColor.hex(Color(0xFF_F9_73_16L)))
        assertEquals("#6366f1", AccentColor.hex(Color(0xFF_63_66_F1L)))
        assertEquals("#000000", AccentColor.hex(Color.Black))
        assertEquals("#ffffff", AccentColor.hex(Color.White))
    }

    @Test
    fun appearanceStateUpdatesThemeAndNormalizesAccent() {
        val state = AppearanceState()
        assertEquals(ThemeChoice.SYSTEM, state.appearance.value.theme)
        assertEquals(AccentColor.DEFAULT_HEX, state.appearance.value.accentHex)

        state.update(ThemeChoice.DARK, "6366F1")
        assertEquals(ThemeChoice.DARK, state.appearance.value.theme)
        assertEquals("#6366f1", state.appearance.value.accentHex)

        state.update(ThemeChoice.WHITE, "not-a-hex")
        assertEquals(ThemeChoice.WHITE, state.appearance.value.theme)
        assertEquals(AccentColor.DEFAULT_HEX, state.appearance.value.accentHex)
    }
}
