package com.memrynote.app.features.notes

import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.style.TextDecoration
import com.memrynote.app.core.Log
import com.memrynote.app.features.notes.blocks.ReadwiseMarker
import com.memrynote.app.features.notes.links.BacklinkEntry
import com.memrynote.app.features.notes.links.MentionLinker
import com.memrynote.app.features.notes.links.NoteConnectionsStore
import com.memrynote.app.features.notes.links.UnlinkedMentionLocator
import com.memrynote.app.features.notes.page.WikiDestination
import com.memrynote.app.features.notes.review.ReviewMarks
import com.memrynote.app.features.search.VaultSearching
import com.memrynote.app.features.tasks.store.TaskDates
import com.memrynote.core.BacklinkOrder
import com.memrynote.core.BacklinkRow
import com.memrynote.core.Block
import com.memrynote.core.CommentKind
import com.memrynote.core.InlineRun
import com.memrynote.core.ReviewComment
import com.memrynote.core.UnlinkedMention
import java.util.Locale
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class NoteConnectionsTest {
    private fun block(vararg runs: InlineRun) = Block("b", "paragraph", 0u, emptyList(), runs.toList())

    private fun run(text: String, vararg marks: String) = InlineRun(text, marks.toList(), emptyMap(), null)

    @Test
    fun journalsUseValidDatesInOrderAndPropertiesPointToSourceNotes() {
        val row = BacklinkRow("j2024-02-29", "2025-12-31", "journal", "2026-01-01", "Target", false, 0L)
        assertEquals(WikiDestination.JournalDay("2026-01-01"), BacklinkEntry.of(row).destination)
        assertEquals("2025-12-31", BacklinkEntry.of(row.copy(sourceDate = "2025-02-29")).title)
        assertEquals("2024-02-29", BacklinkEntry.of(row.copy(sourceDate = null, sourceTitle = "Day")).title)
        val property = BacklinkEntry.of(row.copy(sourceKind = "note", sourceTitle = "Source", viaProperty = true))
        assertEquals("Target → Source", property.title)
        assertEquals(WikiDestination.Note(NoteRoute(row.sourceId)), property.destination)
    }

    @Test
    fun wholeWordsSpanMarksButNotNodesAndOffsetsCountUtf8() {
        val body = block(
            run("🌱 "),
            run("東", "bold"),
            run("京"),
            run("東京", "wikiLink"),
            run("東京"),
            run("x 東京_ ²東京 東京")
        )
        val spots = UnlinkedMentionLocator.spots("東京", listOf(body))
        assertEquals(listOf(5 to 11, 42 to 48), spots.map { it.start to it.end })
        assertTrue(
            UnlinkedMentionLocator.spots("東京", listOf(block(run("東"), run("", "inlineImage"), run("京")))).isEmpty()
        )
    }

    @Test
    fun refusingAnOutdatedMentionOrFailedWriteNeverRemovesTheSource() = runTest {
        val source = UnlinkedMention("src", "Other", "note", null, listOf("one", "one"))
        val search = object : VaultSearching {
            override suspend fun linksTo(targetId: String, order: BacklinkOrder) = emptyList<BacklinkRow>()
            override suspend fun reindex() = Unit
            override suspend fun unlinkedMentions(targetId: String) =
                listOf(source, source.copy(sourceKind = "journal"))
        }
        var body = "one"
        val reader = object : NotesReading by FakeNotesReader() {
            override suspend fun blocks(id: String) = listOf(block(run(body)))
        }
        val store = NoteConnectionsStore("id", reader, { notesTestErrorMapping() }, Log.capturing { _, _ -> })
        store.loadBacklinks(null)
        assertEquals(emptyList<BacklinkEntry>(), store.backlinks.value.rows)
        store.toggle()
        store.loadMentions(search, true)
        val stale = store.mentions.value.rows.first()
        val forbidden = MentionLinker { throw AssertionError("unexpected edit") }
        assertFalse(store.link(stale, 1, "One", forbidden))
        assertTrue(store.mentions.value.changed)
        assertFalse(store.link(store.mentions.value.rows.last(), 0, "One", forbidden))
        body = "one one"
        store.loadMentions(search, true)
        val fresh = store.mentions.value.rows.first()
        assertFalse(store.link(fresh, 0, "One") { error("write failed") })
        assertTrue(store.mentions.value.failure != null)
        assertEquals(fresh, store.mentions.value.rows.first())
        val started = CompletableDeferred<Int>()
        val finish = CompletableDeferred<Boolean>()
        val action = launch {
            assertTrue(
                store.link(fresh, 1, "One") {
                    started.complete(it.spot.start)
                    finish.await()
                }
            )
        }
        assertEquals(4, started.await())
        assertFalse(store.link(fresh, 0, "One", forbidden))
        finish.complete(true)
        action.join()
        assertFalse(store.mentions.value.pending)
        store.toggle()
        assertFalse(store.mentions.value.changed)
        assertNull(store.mentions.value.failure)
    }

    @Test
    fun reviewStylesUseLiveUtf16RangesAndNeverGuessRepeatedWords() {
        val live = "🌱 東京 bold docs α. 東京"
        for (kind in CommentKind.entries) {
            val mark =
                ReviewComment("m", kind, "**bold** [docs](ref) [[target|α]]", 96u, 100u, "_before_", null, null, null)
            val resolved = ReviewMarks.resolved(listOf(mark, mark.copy(visibleText = "東京")), live)
            assertEquals("before", resolved.first().originalText)
            val spans = ReviewMarks.apply(
                ReviewMarks.unambiguous(resolved, live),
                AnnotatedString(live),
                false
            ).spanStyles
            val span = spans.single()
            assertEquals("bold docs α", live.substring(span.start, span.end))
            val decoration = when (kind) {
                CommentKind.ADDITION -> null
                CommentKind.DELETION -> TextDecoration.LineThrough
                CommentKind.COMMENT, CommentKind.SUBSTITUTION -> TextDecoration.Underline
            }
            assertEquals(decoration, span.item.textDecoration)
        }
        assertEquals("a_b * b", ReviewMarks.shownText("a_b * **b"))
        assertEquals("see docs now", ReviewMarks.shownText("see docs](https://x) now"))
        assertEquals("bold", ReviewMarks.shownText("<u>**bold**</u>"))
        assertEquals("code_*", ReviewMarks.shownText("`code_*`"))
    }

    @Test
    fun onlyStandaloneReadwiseMarkersReplaceTheirParagraphs() {
        for (marker in ReadwiseMarker.entries) {
            val attrs = mapOf("htmlComment.source" to "<!-- ${marker.nameInFile} updated -->")
            val node = run("", "htmlComment").copy(markAttrs = attrs)
            assertEquals(marker, ReadwiseMarker.of(block(run(" "), node)))
            assertNull(ReadwiseMarker.of(block(node, run("text"))))
            assertNull(ReadwiseMarker.of(block(node, node)))
        }
    }

    @Test
    fun linkedTaskUsesTheCalendarDayWithoutTimeZoneConversion() {
        assertEquals("Feb 29", TaskDates.shortDate("2024-02-29T23:00:00-07:00", Locale.US))
        assertEquals("2025-02-29", TaskDates.shortDate("2025-02-29", Locale.US))
    }
}
