package com.memrynote.app.features.notes

import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import com.memrynote.app.design.AccentColor
import com.memrynote.core.InlineRun
import com.memrynote.core.NoteListDetail
import java.time.ZoneOffset
import java.time.ZonedDateTime
import java.util.Locale
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class NoteRowDetailTest {
    private val accent = AccentColor.palette(AccentColor.DEFAULT_HEX)
    private val zone = ZoneOffset.UTC
    private val now = ZonedDateTime.of(2026, 6, 15, 14, 30, 0, 0, zone).toInstant()

    @Test
    fun capsTagsAtTwoRendersMarksAndProducesZeroLinkAnnotations() {
        val detail =
            NoteListDetail(
                noteId = "n1",
                tags = listOf("design", "android", "extra-third"),
                preview =
                    listOf(
                        InlineRun(text = "Read ", marks = emptyList(), target = null, markAttrs = emptyMap()),
                        InlineRun(text = "bold", marks = listOf("bold"), target = null, markAttrs = emptyMap()),
                        InlineRun(text = " ", marks = emptyList(), target = null, markAttrs = emptyMap()),
                        InlineRun(
                            text = "docs",
                            marks = listOf("link"),
                            target = "https://memrynote.com",
                            markAttrs = emptyMap()
                        ),
                        InlineRun(
                            text = " and see [[Work/Plan|the plan]] #launch",
                            marks = emptyList(),
                            target = null,
                            markAttrs = emptyMap()
                        )
                    )
            )
        val rendered = NoteRowDetail.from(
            detail,
            dark = false,
            accent = accent,
            now = now,
            zoneId = zone,
            locale = Locale.US
        )

        assertEquals(listOf("design", "android"), rendered.tags)
        assertEquals("Read bold docs and see the plan #launch", rendered.plainPreview)
        // Row previews must never attach URL/link annotations that intercept row taps.
        assertTrue(rendered.preview.getLinkAnnotations(0, rendered.preview.length).isEmpty())
        assertTrue(rendered.preview.getStringAnnotations(0, rendered.preview.length).isEmpty())

        val boldSpan = rendered.preview.spanStyles.firstOrNull { it.item.fontWeight == FontWeight.Bold }
        assertNotNull("Bold mark must be styled", boldSpan)
        val wikiSpan =
            rendered.preview.spanStyles.firstOrNull {
                it.item.fontWeight == FontWeight.SemiBold && it.item.color == accent.ink.resolve(false)
            }
        assertNotNull("Literal wiki link must render in link ink", wikiSpan)
    }

    @Test
    fun codeRunKeepsWikiAndHashLiteralWithoutParsing() {
        val detail =
            NoteListDetail(
                noteId = "n1",
                tags = emptyList(),
                preview =
                    listOf(
                        InlineRun(
                            text = "[[Raw|Target]] #not-a-tag",
                            marks = listOf("code"),
                            target = null,
                            markAttrs = emptyMap()
                        )
                    )
            )
        val rendered = NoteRowDetail.from(
            detail,
            dark = false,
            accent = accent,
            now = now,
            zoneId = zone,
            locale = Locale.US
        )
        assertEquals("[[Raw|Target]] #not-a-tag", rendered.plainPreview)
        assertTrue(rendered.preview.spanStyles.any { it.item.fontFamily == FontFamily.Monospace })
    }

    @Test
    fun formatDateHandlesTodaySameYearPriorYearAndNull() {
        assertEquals("", NoteRowDetail.formatDate(null, now = now, zoneId = zone, locale = Locale.US))

        val todayMs = ZonedDateTime.of(2026, 6, 15, 9, 5, 0, 0, zone).toInstant().toEpochMilli()
        val todayFormatted = NoteRowDetail.formatDate(todayMs, now = now, zoneId = zone, locale = Locale.US)
        assertTrue("Expected short time for today, got '$todayFormatted'", todayFormatted.contains("9:05"))

        val sameYearMs = ZonedDateTime.of(2026, 3, 8, 12, 0, 0, 0, zone).toInstant().toEpochMilli()
        assertEquals("8 Mar", NoteRowDetail.formatDate(sameYearMs, now = now, zoneId = zone, locale = Locale.US))

        val priorYearMs = ZonedDateTime.of(2024, 11, 2, 12, 0, 0, 0, zone).toInstant().toEpochMilli()
        assertEquals("2 Nov 2024", NoteRowDetail.formatDate(priorYearMs, now = now, zoneId = zone, locale = Locale.US))
    }

    @Test
    fun cacheInvalidatesWhenRawDetailThemeOrAccentChanges() {
        val cache = NoteRowDetailCache()
        val raw1 =
            NoteListDetail(
                noteId = "n1",
                tags = listOf("one"),
                preview = listOf(
                    InlineRun(text = "v1 [[Link]]", marks = emptyList(), target = null, markAttrs = emptyMap())
                )
            )
        assertTrue(cache.replace(listOf(raw1)))
        assertEquals(false, cache.replace(listOf(raw1)))

        val light = cache.detail("n1", dark = false, accent = accent, now = now, zoneId = zone, locale = Locale.US)
        val dark = cache.detail("n1", dark = true, accent = accent, now = now, zoneId = zone, locale = Locale.US)
        assertNotNull(light)
        assertNotNull(dark)
        assertNotEquals(light!!.preview.spanStyles, dark!!.preview.spanStyles)

        assertTrue(cache.replace(emptyList()))
        assertNull(cache.detail("n1", dark = false, accent = accent, now = now, zoneId = zone, locale = Locale.US))
    }
}
