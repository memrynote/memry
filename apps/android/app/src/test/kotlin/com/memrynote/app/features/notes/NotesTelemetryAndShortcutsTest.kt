package com.memrynote.app.features.notes

import com.memrynote.core.BookmarkEntry
import java.util.Locale
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class NotesTelemetryAndShortcutsTest {
    @Test
    fun telemetryThrottlesWithinFiveMinutesAndCapsMapSize() {
        var clock = 1_000L
        val telemetry = NotesTelemetry(telemetry = null, nowMs = { clock })

        assertTrue(telemetry.shouldEmit("note_updated:a"))
        assertFalse(telemetry.shouldEmit("note_updated:a"))

        clock += NotesTelemetry.WINDOW_MS - 1
        assertFalse(telemetry.shouldEmit("note_updated:a"))

        clock += 1
        assertTrue(telemetry.shouldEmit("note_updated:a"))

        // Exceeding MAX_KEYS trims stale entries and caps growth without crashing.
        for (i in 0..NotesTelemetry.MAX_KEYS + 5) {
            assertTrue(telemetry.shouldEmit("k:$i"))
        }
        assertFalse(telemetry.shouldEmit("k:${NotesTelemetry.MAX_KEYS + 5}"))
    }

    @Test
    fun bookmarkDisplayFormatsJournalDatesTagsAndFallbackTitles() {
        val journal =
            BookmarkEntry(
                id = "b1",
                itemType = "journal",
                itemId = "2026-06-15",
                title = "ignored",
                emoji = null,
                iconColor = null,
                journalDate = "2026-06-15",
                position = 0L
            )
        assertEquals("June 15, 2026", BookmarkDisplay.title(journal, Locale.US))

        val unparsableJournal = journal.copy(journalDate = "not-a-date")
        assertEquals("not-a-date", BookmarkDisplay.title(unparsableJournal, Locale.US))

        val tagBookmark =
            BookmarkEntry(
                id = "b2",
                itemType = "tag",
                itemId = "roadmap",
                title = null,
                emoji = null,
                iconColor = null,
                journalDate = null,
                position = 1L
            )
        assertEquals("#roadmap", BookmarkDisplay.title(tagBookmark, Locale.US))

        val untitledNote =
            BookmarkEntry(
                id = "b3",
                itemType = "note",
                itemId = "n3",
                title = null,
                emoji = null,
                iconColor = null,
                journalDate = null,
                position = 2L
            )
        assertEquals("", BookmarkDisplay.title(untitledNote, Locale.US))
    }
}
