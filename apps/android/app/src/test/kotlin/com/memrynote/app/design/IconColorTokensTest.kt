package com.memrynote.app.design

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class IconColorTokensTest {
    @Test
    fun paletteHas18UniqueSwatchesInThreeSixColumnRows() {
        assertEquals(18, IconColor.entries.size)
        assertEquals(3, IconColor.rows.size)
        for (row in IconColor.rows) {
            assertEquals(6, row.size)
        }
        assertEquals(IconColor.entries, IconColor.rows.flatten())
        assertEquals(18, IconColor.entries.map { it.raw }.toSet().size)
        assertEquals(IconColor.DEFAULT, IconColor.rows[0][0])
        assertEquals(IconColor.RED, IconColor.rows[2][5])
    }

    @Test
    fun normalizeAndResolveHandleDefaultAndUnknownValues() {
        assertNull(IconColor.normalize(null))
        assertNull(IconColor.normalize(""))
        assertNull(IconColor.normalize("default"))
        assertNull(IconColor.normalize("chartreuse"))
        assertNull(IconColor.normalize("CORAL"))
        assertEquals(IconColor.CORAL, IconColor.normalize("coral"))
        assertEquals(IconColor.RED, IconColor.normalize("red"))

        assertEquals(IconColor.DEFAULT, IconColor.resolve(null))
        assertEquals(IconColor.DEFAULT, IconColor.resolve("default"))
        assertEquals(IconColor.DEFAULT, IconColor.resolve("unknown"))
        assertEquals(IconColor.TEAL, IconColor.resolve("teal"))

        assertNull(IconColor.DEFAULT.storedValue)
        for (color in IconColor.entries) {
            if (color != IconColor.DEFAULT) {
                assertEquals(color.raw, color.storedValue)
                assertEquals(color, IconColor.normalize(color.storedValue))
            }
        }
    }

    @Test
    fun everySwatchForegroundMeetsWcagAaOnItsBackgroundInLightAndDark() {
        for (color in IconColor.entries) {
            val lightRatio = AdaptiveColor.contrast(color.tone.fg.light, color.tone.bg.light)
            assertTrue(
                "${color.raw} light fg/bg contrast $lightRatio < $AA_THRESHOLD",
                lightRatio >= AA_THRESHOLD
            )
            val darkRatio = AdaptiveColor.contrast(color.tone.fg.dark, color.tone.bg.dark)
            assertTrue(
                "${color.raw} dark fg/bg contrast $darkRatio < $AA_THRESHOLD",
                darkRatio >= AA_THRESHOLD
            )
            val lightCheck = AdaptiveColor.contrast(color.tone.swatchCheck.light, color.tone.swatchBg.light)
            assertTrue(
                "${color.raw} light swatch check contrast $lightCheck < $AA_THRESHOLD",
                lightCheck >= AA_THRESHOLD
            )
            val darkCheck = AdaptiveColor.contrast(color.tone.swatchCheck.dark, color.tone.swatchBg.dark)
            assertTrue(
                "${color.raw} dark swatch check contrast $darkCheck < $AA_THRESHOLD",
                darkCheck >= AA_THRESHOLD
            )
            assertNotEquals("${color.raw} bg must adapt to dark mode", color.tone.bg.light, color.tone.bg.dark)
            assertNotEquals("${color.raw} fg must adapt to dark mode", color.tone.fg.light, color.tone.fg.dark)
        }
    }

    @Test
    fun boundarySwatchesMatchDesktopContractsHexValues() {
        assertEquals(0xEF_EF_EEL, IconColor.DEFAULT.tone.bg.light)
        assertEquals(0x2A_2A_28L, IconColor.DEFAULT.tone.bg.dark)
        assertEquals(0xB0_2F_27L, IconColor.CORAL.tone.fg.light)
        assertEquals(0xFC_A5_9DL, IconColor.CORAL.tone.fg.dark)
        assertEquals(0xFF_E5_E7L, IconColor.RED.tone.bg.light)
        assertEquals(0x39_20_23L, IconColor.RED.tone.bg.dark)
    }

    private companion object {
        const val AA_THRESHOLD = 4.5
    }
}
