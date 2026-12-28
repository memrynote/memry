package com.memrynote.app.features.notes

import com.memrynote.app.core.Log
import com.memrynote.app.core.text.NameOrder
import com.memrynote.app.design.AccentColor
import com.memrynote.core.BookmarkEntry
import com.memrynote.core.InlineRun
import com.memrynote.core.NoteListDetail
import com.memrynote.core.TagSummary
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.advanceUntilIdle
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

@OptIn(ExperimentalCoroutinesApi::class)
class VaultBrowseTest {
    private val accent = AccentColor.palette(AccentColor.DEFAULT_HEX)

    @Test
    fun loadTransitionsFromLoadingToEmptyWhenVaultHasNoFoldersOrNotes() = runTest {
        val reader = FakeNotesReader()
        val store = createStore(reader = reader, scope = this)

        assertEquals(BrowsePhase.Loading, store.phase.value)
        store.loadIfNeeded()
        assertEquals(BrowsePhase.Empty, store.phase.value)
        assertEquals(1, reader.listCalls)

        // loadIfNeeded is idempotent once loaded.
        store.loadIfNeeded()
        assertEquals(1, reader.listCalls)
    }

    @Test
    fun loadBuildsOutlineWithFoldersNotesBookmarksAndTags() = runTest {
        val reader =
            FakeNotesReader(
                folders = listOf(sampleFolder("work")),
                notes = listOf(sampleNote("n1", "Plan", folderPath = "work")),
                bookmarks =
                    listOf(
                        BookmarkEntry(
                            id = "b1",
                            itemType = "note",
                            itemId = "n1",
                            title = "Plan",
                            emoji = null,
                            iconColor = null,
                            journalDate = null,
                            position = 0L
                        )
                    ),
                tags = listOf(TagSummary(name = "work", noteCount = 1u, color = "blue"))
            )
        val store = createStore(reader = reader, scope = this)

        store.loadIfNeeded()
        val ready = store.phase.value as BrowsePhase.Ready
        assertEquals(1, ready.outline.roots.size)
        assertEquals(1, ready.outline.noteCount)
        assertEquals(1, store.bookmarks.value.size)
        assertEquals(1, store.tags.value.size)
        // Compact mode does not eagerly load note previews.
        assertEquals(0, reader.detailCalls)
    }

    @Test
    fun loadFailureEntersUnreadableAndAllowsRetry() = runTest {
        val reader = FakeNotesReader(throwOnList = IllegalStateException("corrupt"))
        val store = createStore(reader = reader, scope = this)

        store.loadIfNeeded()
        assertTrue(store.phase.value is BrowsePhase.Unreadable)

        // Unreadable clears hasLoaded so reload/loadIfNeeded can recover.
        reader.throwOnList = null
        reader.notes = listOf(sampleNote("n1", "Recovered"))
        store.loadIfNeeded()
        val ready = store.phase.value as BrowsePhase.Ready
        assertEquals(listOf("n1"), ready.outline.rootNotes.map { it.id })
    }

    @Test
    fun refreshUpdatesOutlineQuietlyAndIgnoresTransientErrors() = runTest {
        val reader = FakeNotesReader(notes = listOf(sampleNote("n1", "Initial")))
        val store = createStore(reader = reader, scope = this)

        store.loadIfNeeded()
        reader.notes = listOf(sampleNote("n1", "Updated Title"), sampleNote("n2", "Synced Note"))
        store.refresh()
        val ready = store.phase.value as BrowsePhase.Ready
        assertEquals(listOf("Updated Title", "Synced Note"), ready.outline.rootNotes.map { it.title })

        // Transient refresh failure keeps current outline instead of flashing Unreadable.
        reader.throwOnList = IllegalStateException("busy")
        store.refresh()
        assertTrue(store.phase.value is BrowsePhase.Ready)
        assertEquals(2, (store.phase.value as BrowsePhase.Ready).outline.noteCount)
    }

    @Test
    fun switchingToDetailedRowStyleLoadsDetailsAndBumpsRevisionOnChange() = runTest {
        val reader =
            FakeNotesReader(
                notes = listOf(sampleNote("n1", "Spec")),
                details =
                    listOf(
                        NoteListDetail(
                            noteId = "n1",
                            tags = listOf("design"),
                            preview = listOf(
                                InlineRun(
                                    text = "First line",
                                    marks = emptyList(),
                                    target = null,
                                    markAttrs = emptyMap()
                                )
                            )
                        )
                    )
            )
        val store = createStore(reader = reader, scope = this)
        store.loadIfNeeded()
        assertEquals(0, store.detailsRevision.value)
        assertNull(store.detail("n1", dark = false, accent = accent))

        store.setRowStyle(NoteRowStyle.DETAILED)
        advanceUntilIdle()
        assertEquals(1, store.detailsRevision.value)
        val detail = store.detail("n1", dark = false, accent = accent)
        assertNotNull(detail)
        assertEquals("First line", detail?.plainPreview)
        assertEquals(listOf("design"), detail?.tags)

        // Identical details do not bump revision again.
        store.loadDetails()
        assertEquals(1, store.detailsRevision.value)

        // Updated preview bumps revision and invalidates cached entry.
        reader.details =
            listOf(
                NoteListDetail(
                    noteId = "n1",
                    tags = listOf("design", "v2"),
                    preview = listOf(
                        InlineRun(text = "Edited preview", marks = emptyList(), target = null, markAttrs = emptyMap())
                    )
                )
            )
        store.loadDetails()
        assertEquals(2, store.detailsRevision.value)
        assertEquals("Edited preview", store.detail("n1", dark = false, accent = accent)?.plainPreview)
    }

    @Test
    fun requestSyncProviderResolvesLateClosureAtWriteTime() = runTest {
        var syncHandler: (() -> Unit)? = null
        var syncCalls = 0
        val reader = FakeNotesReader()
        val writer = FakeNotesWriter()
        val store =
            NotesBrowseStore(
                reader = reader,
                writer = writer,
                requestSyncProvider = { syncHandler?.invoke() },
                mapping = { notesTestErrorMapping() },
                scope = this,
                nameComparator = NameOrder.naturalJvm,
                storageLog = Log.capturing { _, _ -> }
            )

        // Attach sync handler AFTER store construction (matching VaultGraph lazy wiring).
        syncHandler = { syncCalls += 1 }
        store.createNote(folderPath = null, title = "Late Sync")
        assertEquals(1, syncCalls)
    }

    @Test
    fun refreshOrLoadLoadsFreshStoreAndNotifyVaultChangedLoadsDetailsOnce() = runTest {
        val reader =
            FakeNotesReader(
                folders = listOf(sampleFolder("work")),
                notes = listOf(sampleNote("n1", "Cold Note", folderPath = "work")),
                bookmarks =
                    listOf(
                        BookmarkEntry(
                            id = "b1",
                            itemType = "note",
                            itemId = "n1",
                            title = "Cold Note",
                            emoji = null,
                            iconColor = null,
                            journalDate = null,
                            position = 0L
                        )
                    ),
                tags = listOf(TagSummary(name = "work", noteCount = 1u, color = "blue")),
                details =
                    listOf(
                        NoteListDetail(
                            noteId = "n1",
                            tags = listOf("work"),
                            preview =
                                listOf(
                                    InlineRun(
                                        text = "Preview",
                                        marks = emptyList(),
                                        target = null,
                                        markAttrs = emptyMap()
                                    )
                                )
                        )
                    )
            )
        val prefs = InMemoryNotesBrowsePreferences().apply { setRowStyle(NoteRowStyle.DETAILED) }
        val store =
            NotesBrowseStore(
                reader = reader,
                writer = FakeNotesWriter(),
                mapping = { notesTestErrorMapping() },
                prefs = prefs,
                scope = this,
                nameComparator = NameOrder.naturalJvm,
                storageLog = Log.capturing { _, _ -> }
            )

        assertEquals(BrowsePhase.Loading, store.phase.value)
        store.refreshOrLoad()
        assertTrue(store.phase.value is BrowsePhase.Ready)
        assertEquals(1, store.bookmarks.value.size)
        assertEquals(1, store.tags.value.size)
        assertEquals(1, reader.detailCalls)

        store.notifyVaultChanged()
        advanceUntilIdle()
        assertEquals(2, reader.detailCalls)
    }

    private fun createStore(
        reader: FakeNotesReader,
        writer: FakeNotesWriter? = FakeNotesWriter(),
        scope: kotlinx.coroutines.CoroutineScope
    ): NotesBrowseStore = NotesBrowseStore(
        reader = reader,
        writer = writer,
        mapping = { notesTestErrorMapping() },
        scope = scope,
        nameComparator = NameOrder.naturalJvm,
        storageLog = Log.capturing { _, _ -> }
    )
}
