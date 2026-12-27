package com.memrynote.app.design

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertSame
import org.junit.Assert.assertTrue
import org.junit.Test

class CalendarHueTest {
    @Test
    fun visualTypeMapsToSixDocumentedHues() {
        assertEquals(Tokens.Calendar.violet, Tokens.Calendar.hue("external_event"))
        assertEquals(Tokens.Calendar.green, Tokens.Calendar.hue("task"))
        assertEquals(Tokens.Calendar.cyan, Tokens.Calendar.hue("reminder"))
        assertEquals(Tokens.Calendar.amber, Tokens.Calendar.hue("snooze"))
        assertEquals(Tokens.Calendar.pink, Tokens.Calendar.hue("note"))
        assertEquals(Tokens.Calendar.pink, Tokens.Calendar.hue("note_date"))
        assertEquals(Tokens.Calendar.indigo, Tokens.Calendar.hue("event"))
        assertEquals(Tokens.Calendar.indigo, Tokens.Calendar.hue("unknown"))
    }

    @Test
    fun eventColorsMatchCalendarColorsContractOrderAndHexes() {
        val expected =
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
        assertEquals(expected, Tokens.Calendar.eventColors)
    }

    @Test
    fun hueFromHexProducesReadableMetaInkOnSurfaceInBothModes() {
        assertNull(Tokens.Calendar.hueFromHex("invalid"))
        assertNull(Tokens.Calendar.hueFromHex("#fff"))

        val hexes =
            Tokens.Calendar.eventColors.map { (_, rgb) -> String.format("#%06x", rgb) } +
                listOf("#000000", "#ffffff", "#f97316")

        for (hex in hexes) {
            val hue = Tokens.Calendar.hueFromHex(hex)
            assertNotNull("Expected hue for $hex", hue)
            val lightContrast = AdaptiveColor.contrast(hue!!.meta.light, hue.surface.light)
            val darkContrast = AdaptiveColor.contrast(hue.meta.dark, hue.surface.dark)
            assertTrue("light meta on surface for $hex is $lightContrast (< 4.5)", lightContrast >= 4.5)
            assertTrue("dark meta on surface for $hex is $darkContrast (< 4.5)", darkContrast >= 4.5)
        }
    }

    @Test
    fun hueFromHexNormalizesVariantsSharesCachedInstancesAndRejectsMalformedHex() {
        for (bad in listOf("", "   ", "#", "##123456", "#12345", "#1234567", "#12345g", "#12345G", "xyz123")) {
            assertNull("Expected null for '$bad'", Tokens.Calendar.hueFromHex(bad))
        }

        val lower = Tokens.Calendar.hueFromHex("#d50000")!!
        val upper = Tokens.Calendar.hueFromHex("#D50000")!!
        val bare = Tokens.Calendar.hueFromHex("  d50000 \t")!!
        assertSame(lower, upper)
        assertSame(lower, bare)

        val customA = Tokens.Calendar.hueFromHex("#1a2b3c")!!
        val customB = Tokens.Calendar.hueFromHex("1A2B3C")!!
        assertSame(customA, customB)
        assertEquals(0x1A_2B_3CL, customA.rail.light)
        assertEquals(0x1A_2B_3CL, customA.rail.dark)
    }
}
