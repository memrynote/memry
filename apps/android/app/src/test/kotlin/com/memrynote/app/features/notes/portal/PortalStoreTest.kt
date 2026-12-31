package com.memrynote.app.features.notes.portal

import com.memrynote.app.core.Log
import com.memrynote.app.features.notes.FakeNotesReader
import com.memrynote.app.features.notes.NotesReading
import com.memrynote.app.features.notes.sampleNote
import com.memrynote.app.features.sync.FakeVaultFilling
import com.memrynote.core.Block
import com.memrynote.core.BlockAttachment
import com.memrynote.core.BlockProp
import com.memrynote.core.BodyFetchSummary
import com.memrynote.core.NoteBody
import com.memrynote.core.NoteDetail
import com.memrynote.core.PortalSlice
import com.memrynote.core.PortalStatus
import com.memrynote.core.TableContent
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.runTest
import kotlinx.coroutines.withContext
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class PortalStoreTest {
    private val log = Log.capturing { _, _ -> }
    private val filler = FakeVaultFilling()
    private val fence = """{ "note":"source", "future": [1, 2] }"""
    private val table = TableContent("t1", emptyList(), 0u, 0u, emptyList())
    private var title = "Local"
    private var slice = PortalSlice(PortalStatus.OK, emptyList())
    private var failRead = false
    private val reader =
        object : NotesReading by FakeNotesReader() {
            override suspend fun read(id: String): NoteDetail {
                assertEquals("source", id)
                return NoteDetail(sampleNote(id, title), NoteBody("", true))
            }

            override suspend fun portalSlice(id: String, definitionJson: String): PortalSlice {
                assertEquals("source", id)
                assertEquals(fence, definitionJson)
                check(!failRead)
                return slice
            }

            override suspend fun table(id: String, blockId: String): TableContent {
                assertEquals("source", id)
                assertEquals("t1", blockId)
                return table
            }

            override suspend fun attachmentForBlock(id: String, url: String): BlockAttachment {
                assertEquals("source", id)
                assertEquals("photo.png", url)
                return BlockAttachment.Unknown
            }
        }

    private fun store(text: String = fence, host: String = "host") =
        PortalStore(reader, filler, text, PortalAncestry().withHost(host), log, log)

    @Test
    fun pullsBeforeReadingAndBindsTablesAndImagesToSource() = runTest {
        val blocks =
            listOf(
                Block("t1", "table", 0u, emptyList(), emptyList()),
                Block("i1", "image", 0u, listOf(BlockProp("url", "photo.png")), emptyList())
            )
        filler.fetchNoteBodyFn = { id ->
            assertEquals("source", id)
            title = "Remote"
            slice = PortalSlice(PortalStatus.OK, blocks)
            BodyFetchSummary(1u, 0u, false)
        }
        val portal = store()
        portal.load(0)
        val result = portal.phase.value as PortalPhase.Ready
        assertEquals("Remote", result.title)
        assertEquals(blocks, result.blocks)
        assertEquals(mapOf("t1" to table), result.tables)
        assertEquals(mapOf("photo.png" to BlockAttachment.Unknown), result.attachments)
    }

    @Test
    fun offlineKeepsLocalCopyUntilCoreReportsMissingOrInvalid() = runTest {
        filler.fetchNoteBodyFn = { error("offline") }
        val portal = store()
        portal.load(0)
        assertEquals("Local", (portal.phase.value as PortalPhase.Ready).title)
        slice = PortalSlice(PortalStatus.MISSING_BLOCK, emptyList())
        portal.load(1)
        assertEquals(PortalPhase.Stopped(PortalState.MISSING_BLOCK, "Local"), portal.phase.value)
        slice = PortalSlice(PortalStatus.MISSING_NOTE, emptyList())
        portal.load(2)
        assertEquals(PortalPhase.Stopped(PortalState.MISSING_NOTE), portal.phase.value)
        slice = PortalSlice(PortalStatus.INVALID, emptyList())
        portal.load(3)
        assertEquals(PortalPhase.Stopped(PortalState.INVALID), portal.phase.value)
        failRead = true
        portal.load(4)
        assertEquals(PortalPhase.Stopped(PortalState.FAILED), portal.phase.value)
    }

    @Test
    fun refusalOnlyReadsTitleAndSearchDoesNotRead() = runTest {
        filler.fetchNoteBodyFn = { throw AssertionError("unexpected pull") }
        failRead = true
        val refused = store(host = "source")
        refused.load(0)
        assertEquals(PortalPhase.Stopped(PortalState.CYCLE, "Local"), refused.phase.value)
        val search = store("""{"search":{"tag":"bio"}}""")
        search.load(0)
        assertEquals(PortalPhase.Stopped(PortalState.SEARCH), search.phase.value)
    }

    @Test
    fun cancelledNonCancellablePullCannotReplaceNewerMissingState() = runTest {
        val portal = store()
        portal.load(0)
        val gate = CompletableDeferred<Unit>()
        filler.fetchNoteBodyFn = {
            withContext(NonCancellable) { gate.await() }
            BodyFetchSummary(1u, 0u, false)
        }
        val old = launch(start = CoroutineStart.UNDISPATCHED) { portal.load(1) }
        old.cancel()
        assertTrue(portal.phase.value is PortalPhase.Ready)
        filler.fetchNoteBodyFn = { BodyFetchSummary(0u, 0u, false) }
        slice = PortalSlice(PortalStatus.MISSING_NOTE, emptyList())
        portal.load(2)
        slice = PortalSlice(PortalStatus.OK, emptyList())
        gate.complete(Unit)
        old.join()
        assertEquals(PortalPhase.Stopped(PortalState.MISSING_NOTE), portal.phase.value)
    }

    @Test
    fun lateBodyLandingRereadsWithoutAnotherPull() = runTest {
        var pulls = 0
        filler.fetchNoteBodyFn = {
            pulls++
            BodyFetchSummary(0u, 0u, false)
        }
        val portal = store()
        val job = launch(start = CoroutineStart.UNDISPATCHED) { portal.observe(0) }
        assertEquals("Local", (portal.phase.value as PortalPhase.Ready).title)
        title = "After drain"
        filler.signals.emitBodyLanded()
        testScheduler.runCurrent()
        assertEquals("After drain", (portal.phase.value as PortalPhase.Ready).title)
        assertEquals(1, pulls)
        job.cancel()
    }
}
