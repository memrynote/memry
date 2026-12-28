package com.memrynote.app.features.notes.page

import com.memrynote.app.core.ErrorMapping
import com.memrynote.app.core.ErrorStrings
import com.memrynote.app.core.Log
import com.memrynote.app.features.notes.NotesWriting
import com.memrynote.core.Block
import com.memrynote.core.InlineRun
import com.memrynote.core.NoteSummary
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class NoteFindAndActionsTest {
    private fun testMapping(): ErrorMapping = ErrorMapping(
        strings = ErrorStrings { id, _ -> "err:$id" },
        log = Log.capturing { _, _ -> }
    )

    private fun block(id: String, text: String, kind: String = "paragraph"): Block = Block(
        id = id,
        kind = kind,
        depth = 0u,
        props = emptyList(),
        inline = listOf(InlineRun(text = text, marks = emptyList(), target = null, markAttrs = emptyMap()))
    )

    @Test
    fun noteFindMatchesCaseInsensitivelyAcrossInlineRuns() {
        val multiRun =
            Block(
                id = "b2",
                kind = "paragraph",
                depth = 0u,
                props = emptyList(),
                inline =
                    listOf(
                        InlineRun(text = "Alpha ", marks = emptyList(), target = null, markAttrs = emptyMap()),
                        InlineRun(text = "Needle", marks = listOf("bold"), target = null, markAttrs = emptyMap()),
                        InlineRun(text = " tail", marks = emptyList(), target = null, markAttrs = emptyMap())
                    )
            )
        val blocks = listOf(block("b0", "Nothing here"), block("b1", "NEEDLE at start"), multiRun)

        assertTrue(NoteFind.matches("   ", blocks).isEmpty())
        val matches = NoteFind.matches("  needle ", blocks)
        assertEquals(listOf(1, 2), matches.map { it.blockIndex })
        assertEquals(listOf("b1", "b2"), matches.map { it.blockId })
        assertEquals("Alpha Needle tail", matches[1].line)
    }

    @Test
    fun searchFindRequestsHandsOffOncePerMatchingTarget() {
        val requests = SearchFindRequests()
        requests.open(FindTarget.Note("n1"), "  query  ")
        assertNull(requests.take(FindTarget.Note("n2")))
        assertNull(requests.take(FindTarget.JournalDay("2026-06-15")))
        assertEquals("query", requests.take(FindTarget.Note("n1")))
        assertNull(requests.take(FindTarget.Note("n1")))

        requests.open(FindTarget.Note("n1"), "   ")
        assertNull(requests.pending.value)
    }

    @Test
    fun searchFindOpeningWaitsBeforeReadAndResolvesFirstMatchOrTop() {
        assertEquals(SearchFindOpening.Waiting, SearchFindOpening.resolve("x", emptyList(), read = false))
        assertEquals(SearchFindOpening.Top, SearchFindOpening.resolve("x", emptyList(), read = true))
        val blocks = listOf(block("b0", "one"), block("b1", "two match"))
        assertEquals(
            SearchFindOpening.Find(query = "match", blockIndex = 1),
            SearchFindOpening.resolve("match", blocks, read = true)
        )
        assertEquals(SearchFindOpening.Top, SearchFindOpening.resolve("absent", blocks, read = true))
    }

    @Test
    fun wikiTargetsSplitPathKeysMatchingAndHeadingLookup() {
        assertEquals(WikiTargetParts("Plan", null), WikiTargets.split("Plan"))
        assertEquals(WikiTargetParts("Plan", "Goals"), WikiTargets.split("Plan#Goals"))
        assertEquals(WikiTargetParts("Work/Plan", "Deep"), WikiTargets.split("Work/Plan#Top#Deep"))

        assertNull(WikiTargets.pathKey("Plain"))
        assertEquals("work/plan", WikiTargets.pathKey("/Work/Plan.md"))
        val summary = NoteSummary("n1", "Plan", "/Work/", null, null, 0L, 0L, emptyList())
        assertEquals("work/plan", WikiTargets.pathKey(summary))

        val titles = setOf("dune")
        val paths = setOf("work/plan")
        assertTrue(WikiTargets.names("Dune", titles, paths))
        assertTrue(WikiTargets.names("Work/Plan#Section", titles, paths))
        assertFalse(WikiTargets.names("Other/Plan", titles, paths))

        val blocks = listOf(block("p0", "Goals", kind = "paragraph"), block("h1", "  Goals  ", kind = "heading"))
        assertEquals(1, WikiTargets.headingIndex("goals", blocks))
        assertNull(WikiTargets.headingIndex("   ", blocks))
        assertNull(WikiTargets.headingIndex("missing", blocks))

        assertEquals("2026-06-15", JournalLink.dateFromWikiTarget("2026-06-15"))
        assertEquals("2026-06-15", JournalLink.dateFromWikiTarget("j2026-06-15"))
        assertNull(JournalLink.dateFromWikiTarget("2026-02-30"))
        assertNull(JournalLink.dateFromJournalId("2026-06-15"))
    }

    @Test
    fun notePageActionsRunsWritesSignalsSyncAndSurfacesFailures() = runTest {
        var syncCalls = 0
        var vaultChanges = 0
        val writer = FakeWriter()
        val actions =
            NotePageActions(
                noteId = "n1",
                writer = writer,
                requestSync = { syncCalls += 1 },
                onVaultChanged = { vaultChanges += 1 },
                mapping = ::testMapping,
                scope = backgroundScope,
                storageLog = Log.capturing { _, _ -> }
            )

        assertTrue(actions.canWrite)
        actions.loadFavorite()
        assertFalse(actions.isFavorite.value)
        assertTrue(actions.toggleFavorite())
        assertTrue(actions.isFavorite.value)

        actions.loadFullWidth()
        assertEquals(false, actions.fullWidth.value)
        assertTrue(actions.toggleFullWidth(currentlyFull = false))
        assertEquals(true, actions.fullWidth.value)

        assertTrue(actions.rename("Renamed"))
        assertEquals("Renamed", writer.renamedTitle)
        assertTrue(actions.move("Work"))
        assertEquals("Work", writer.movedFolder)
        assertTrue(actions.setIcon("icon:StarIcon", "amber"))
        assertEquals("icon:StarIcon", writer.iconSet)
        assertEquals("copy-1", actions.duplicate("Copy"))
        assertTrue(actions.delete())
        assertTrue(actions.deleted.value)
        assertEquals(7, syncCalls)
        assertEquals(7, vaultChanges)

        writer.failNext = IllegalStateException("disk full")
        assertFalse(actions.rename("Will fail"))
        assertNotNull(actions.failure)
        actions.dismissFailure()
        assertNull(actions.failure)
    }

    @Suppress("TooManyFunctions")
    private class FakeWriter : NotesWriting {
        var failNext: Throwable? = null
        var bookmarked = false
        var width: Boolean? = false
        var renamedTitle: String? = null
        var movedFolder: String? = null
        var iconSet: String? = null

        private fun checkFail() {
            val error = failNext
            failNext = null
            if (error != null) throw error
        }

        override suspend fun create(title: String, folderPath: String?): String = "new"

        override suspend fun rename(id: String, title: String) {
            checkFail()
            renamedTitle = title
        }

        override suspend fun move(id: String, folderPath: String?) {
            checkFail()
            movedFolder = folderPath
        }

        override suspend fun delete(id: String) {
            checkFail()
        }

        override suspend fun createFromTemplate(templateId: String, title: String, folderPath: String?): String = "t"

        override suspend fun createFolder(path: String) = Unit

        override suspend fun setFolderIcon(path: String, icon: String?, iconColor: String?) = Unit

        override suspend fun renameFolder(path: String, newName: String) = Unit

        override suspend fun moveFolder(path: String, newParent: String?) = Unit

        override suspend fun deleteFolder(path: String) = Unit

        override suspend fun duplicate(id: String, title: String): String {
            checkFail()
            return "copy-1"
        }

        override suspend fun isBookmarked(itemType: String, itemId: String): Boolean = bookmarked

        override suspend fun toggleBookmark(itemType: String, itemId: String): Boolean {
            checkFail()
            bookmarked = !bookmarked
            return bookmarked
        }

        override suspend fun setIcon(id: String, icon: String?, iconColor: String?) {
            checkFail()
            iconSet = icon
        }

        override suspend fun setTags(id: String, tags: List<String>) = Unit

        override suspend fun fullWidth(id: String): Boolean? = width

        override suspend fun setFullWidth(id: String, fullWidth: Boolean) {
            checkFail()
            width = fullWidth
        }
    }
}
