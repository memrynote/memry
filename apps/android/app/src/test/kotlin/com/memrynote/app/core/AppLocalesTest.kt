package com.memrynote.app.core

import androidx.compose.ui.graphics.Color
import com.memrynote.app.app.links.AppLink
import com.memrynote.app.design.AccentColor
import java.time.LocalDate
import java.time.format.DateTimeFormatter
import java.util.Locale
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class AppLocalesTest {
    @Test
    fun listsAllThirtyTwoSyncedCodesWithUniqueValuesAndExpectedPlatformMappings() {
        assertEquals(32, AppLocales.all.size)
        assertEquals(32, AppLocales.supportedCodes.toSet().size)
        assertEquals(32, AppLocales.all.map { it.bcp47Tag }.toSet().size)
        assertEquals(32, AppLocales.all.map { it.nativeName }.toSet().size)
        assertTrue(AppLocales.all.all { it.nativeName.isNotBlank() })

        val en = requireNotNull(AppLocales.find("en"))
        assertEquals("en", en.bcp47Tag)
        assertNull(en.resourceQualifier)

        val no = requireNotNull(AppLocales.find("no"))
        assertEquals("no", no.syncedCode)
        assertEquals("nb", no.bcp47Tag)
        assertEquals("nb", no.resourceQualifier)

        val zhCn = requireNotNull(AppLocales.find("zh-CN"))
        assertEquals("zh-CN", zhCn.syncedCode)
        assertEquals("zh-Hans", zhCn.bcp47Tag)
        assertEquals("b+zh+Hans", zhCn.resourceQualifier)

        val zhTw = requireNotNull(AppLocales.find("zh-TW"))
        assertEquals("zh-TW", zhTw.syncedCode)
        assertEquals("zh-Hant", zhTw.bcp47Tag)
        assertEquals("b+zh+Hant", zhTw.resourceQualifier)

        val fil = requireNotNull(AppLocales.find("fil"))
        assertEquals("fil", fil.bcp47Tag)
        assertEquals("b+fil", fil.resourceQualifier)

        val he = requireNotNull(AppLocales.find("he"))
        assertEquals("he", he.bcp47Tag)
        assertEquals("iw", he.resourceQualifier)

        val id = requireNotNull(AppLocales.find("id"))
        assertEquals("id", id.bcp47Tag)
        assertEquals("in", id.resourceQualifier)

        assertNotEquals(AppLocales.localeFor("zh-CN"), AppLocales.localeFor("zh-TW"))
    }

    @Test
    fun leavesUnknownSyncedCodesUnmatchedAndFallsBackToEnglish() {
        assertNull(AppLocales.find(null))
        assertNull(AppLocales.find(""))
        assertNull(AppLocales.find("nb"))
        assertNull(AppLocales.find("xx-ZZ"))

        assertEquals("en", AppLocales.resolveOrFallback(null).syncedCode)
        assertEquals("en", AppLocales.resolveOrFallback("xx-ZZ").syncedCode)
        assertEquals(Locale.forLanguageTag("en"), AppLocales.localeFor("xx-ZZ"))
    }

    @Test
    fun persistedDatesHexColorsAndLinksAreIdenticalAcrossAllRepresentativeLocales() {
        val original = Locale.getDefault()
        val testLocales =
            listOf(
                Locale.forLanguageTag("en-US"),
                Locale.forLanguageTag("tr-TR"),
                Locale.forLanguageTag("ar-EG"),
                Locale.forLanguageTag("he-IL"),
                Locale.forLanguageTag("zh-Hans-CN"),
                Locale.forLanguageTag("zh-Hant-TW")
            )
        val expectedDate = "2026-09-24"
        val expectedHex = "#f97316"
        val accentColor = Color(0xFFF97316)

        try {
            for (locale in testLocales) {
                Locale.setDefault(locale)
                val isoDate = LocalDate.of(2026, 9, 24).format(DateTimeFormatter.ISO_LOCAL_DATE)
                assertEquals("ISO date under $locale", expectedDate, isoDate)
                assertEquals("hex color under $locale", expectedHex, AccentColor.hex(accentColor))
                assertEquals(
                    "deep link under $locale",
                    AppLink(AppLink.Destination.JournalToday),
                    AppLink.parse("MEMRY://JOURNAL/TODAY")
                )
            }
        } finally {
            Locale.setDefault(original)
        }
    }
}
