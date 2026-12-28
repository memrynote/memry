package com.memrynote.app.features.notes.page

import com.memrynote.app.core.ErrorMapping
import com.memrynote.app.core.ErrorStrings
import com.memrynote.app.core.Log
import com.memrynote.app.core.UserFacingError
import com.memrynote.app.features.notes.NoteRoute
import com.memrynote.app.features.notes.NotesReading
import com.memrynote.core.ApiException
import com.memrynote.core.BodyFetchSummary
import com.memrynote.core.FolderSummary
import com.memrynote.core.NoteBody
import com.memrynote.core.NoteDetail
import com.memrynote.core.NoteSummary
import com.memrynote.core.SyncException
import com.memrynote.core.TransportException
import java.util.concurrent.atomic.AtomicBoolean
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class NoteBodyFetchTest {
    private val route = NoteRoute(id = "note-outside-the-window")

    private fun testMapping(): ErrorMapping = ErrorMapping(
        strings = ErrorStrings { id, _ -> "Error $id" },
        log = Log.capturing { _, _ -> }
    )

    private class ScriptedNoteReader(
        val pulled: AtomicBoolean = AtomicBoolean(false),
        var bodyText: String = "the body arrived"
    ) : NotesReading {
        override suspend fun folders(): List<FolderSummary> = emptyList()

        override suspend fun list(): List<NoteSummary> = emptyList()

        override suspend fun read(id: String): NoteDetail = NoteDetail(
            summary =
                NoteSummary(
                    id = id,
                    title = "an older note",
                    folderPath = null,
                    emoji = null,
                    iconColor = null,
                    createdAt = null,
                    modifiedAt = null,
                    aliases = emptyList()
                ),
            body =
                if (pulled.get()) {
                    NoteBody(text = bodyText, present = true)
                } else {
                    NoteBody(text = "", present = false)
                }
        )
    }

    private class ScriptedBodyFiller(
        private val pulled: AtomicBoolean,
        private val failure: Throwable? = null,
        private val stopped: Boolean = false,
        private val onFetch: (() -> Unit)? = null
    ) : StubVaultFilling() {
        var fetches = 0

        override suspend fun fetchNoteBody(noteId: String): BodyFetchSummary {
            fetches += 1
            onFetch?.invoke()
            failure?.let { throw it }
            pulled.set(true)
            return BodyFetchSummary(updates = 2u, baselines = 1u, stopped = stopped)
        }
    }

    @Test
    fun windowedOutBodyIsNotAnEmptyNote() = runTest {
        val store =
            NotePageStore(
                route = route,
                reader = ScriptedNoteReader(),
                mapping = ::testMapping,
                scope = backgroundScope,
                storageLog = Log.capturing { _, _ -> },
                syncLog = Log.capturing { _, _ -> }
            )
        store.loadIfNeeded()
        assertEquals(NoteBodyPreview.NotPulled, store.preview)
        assertNotEquals(NoteBodyPreview.Empty, store.preview)
    }

    @Test
    fun fetchTurnsAbsentBodyIntoTextAndReloadAloneDoesNot() = runTest {
        val pulled = AtomicBoolean(false)
        val filler = ScriptedBodyFiller(pulled)
        val store =
            NotePageStore(
                route = route,
                reader = ScriptedNoteReader(pulled),
                filler = filler,
                mapping = ::testMapping,
                scope = backgroundScope,
                storageLog = Log.capturing { _, _ -> },
                syncLog = Log.capturing { _, _ -> }
            )
        store.loadIfNeeded()
        assertEquals(NoteBodyPreview.NotPulled, store.preview)
        store.reload()
        assertEquals(NoteBodyPreview.NotPulled, store.preview)
        assertEquals(0, filler.fetches)

        store.fetchBody()
        assertEquals(1, filler.fetches)
        assertEquals(NoteBodyPreview.Text("the body arrived"), store.preview)
        assertEquals(BodyFetch.Idle, store.fetch.value)
    }

    @Test
    fun openingWindowedOutNoteAutoFetchesOnRefreshFromRemote() = runTest {
        val pulled = AtomicBoolean(false)
        val filler = ScriptedBodyFiller(pulled)
        val store =
            NotePageStore(
                route = route,
                reader = ScriptedNoteReader(pulled),
                filler = filler,
                mapping = ::testMapping,
                scope = backgroundScope,
                storageLog = Log.capturing { _, _ -> },
                syncLog = Log.capturing { _, _ -> }
            )
        store.loadIfNeeded()
        store.refreshFromRemote()
        assertEquals(1, filler.fetches)
        assertEquals(NoteBodyPreview.Text("the body arrived"), store.preview)
        assertEquals(BodyFetch.Idle, store.fetch.value)
    }

    @Test
    fun bodyOnlyPeerEditPullsAndReloadsQuietlyWhileKeepingPageReady() = runTest {
        val pulled = AtomicBoolean(true)
        val reader = ScriptedNoteReader(pulled, bodyText = "v1")
        val filler = ScriptedBodyFiller(pulled, onFetch = { reader.bodyText = "v2 from peer" })
        val store =
            NotePageStore(
                route = route,
                reader = reader,
                filler = filler,
                mapping = ::testMapping,
                scope = backgroundScope,
                storageLog = Log.capturing { _, _ -> },
                syncLog = Log.capturing { _, _ -> }
            )
        store.loadIfNeeded()
        assertEquals(NoteBodyPreview.Text("v1"), store.preview)

        assertTrue(store.refreshFromRemote())
        assertEquals(1, filler.fetches)
        assertEquals(NoteBodyPreview.Text("v2 from peer"), store.preview)
        assertTrue(store.phase.value is NotePhase.Ready)
    }

    @Test
    fun cancelledCallerStillAllowsFetchToLandAndReload() = runTest {
        val pulled = AtomicBoolean(false)
        val gate = CompletableDeferred<Unit>()
        val slowFiller =
            object : StubVaultFilling() {
                override suspend fun fetchNoteBody(noteId: String): BodyFetchSummary {
                    gate.await()
                    pulled.set(true)
                    return BodyFetchSummary(updates = 1u, baselines = 0u, stopped = false)
                }
            }
        val store =
            NotePageStore(
                route = route,
                reader = ScriptedNoteReader(pulled),
                filler = slowFiller,
                mapping = ::testMapping,
                scope = backgroundScope,
                storageLog = Log.capturing { _, _ -> },
                syncLog = Log.capturing { _, _ -> }
            )
        store.loadIfNeeded()
        val caller = launch { store.fetchBody() }
        testScheduler.runCurrent()
        assertEquals(BodyFetch.Fetching, store.fetch.value)
        caller.cancel()
        gate.complete(Unit)
        testScheduler.runCurrent()

        assertEquals(NoteBodyPreview.Text("the body arrived"), store.preview)
        assertEquals(BodyFetch.Idle, store.fetch.value)
    }

    @Test
    fun noFillerOffersNoDownload() = runTest {
        val store =
            NotePageStore(
                route = route,
                reader = ScriptedNoteReader(),
                mapping = ::testMapping,
                scope = backgroundScope,
                storageLog = Log.capturing { _, _ -> },
                syncLog = Log.capturing { _, _ -> }
            )
        assertFalse(store.canFetchBody)
        store.fetchBody()
        assertEquals(BodyFetch.Idle, store.fetch.value)
    }

    @Test
    fun stoppedPullEntersIncompleteAndKeepsPartialText() = runTest {
        val pulled = AtomicBoolean(false)
        val store =
            NotePageStore(
                route = route,
                reader = ScriptedNoteReader(pulled),
                filler = ScriptedBodyFiller(pulled, stopped = true),
                mapping = ::testMapping,
                scope = backgroundScope,
                storageLog = Log.capturing { _, _ -> },
                syncLog = Log.capturing { _, _ -> }
            )
        store.loadIfNeeded()
        store.fetchBody()
        assertEquals(BodyFetch.Incomplete, store.fetch.value)
        assertEquals(NoteBodyPreview.Text("the body arrived"), store.preview)
    }

    @Test
    fun refusedUnknownNoteFetchIsPermanentAndTransientFailureIsRetryable() = runTest {
        val storePermanent =
            NotePageStore(
                route = route,
                reader = ScriptedNoteReader(),
                filler = ScriptedBodyFiller(AtomicBoolean(false), failure = SyncException.UnknownNote(route.id)),
                mapping = ::testMapping,
                scope = backgroundScope,
                storageLog = Log.capturing { _, _ -> },
                syncLog = Log.capturing { _, _ -> }
            )
        storePermanent.loadIfNeeded()
        storePermanent.fetchBody()
        val permanentFail = storePermanent.fetch.value as BodyFetch.Failed
        assertEquals(UserFacingError.Recourse.BLOCKED, permanentFail.error.recourse)
        assertEquals(NoteBodyPreview.NotPulled, storePermanent.preview)

        val storeTransient =
            NotePageStore(
                route = route,
                reader = ScriptedNoteReader(),
                filler =
                    ScriptedBodyFiller(
                        AtomicBoolean(false),
                        failure = SyncException.Api(ApiException.Transport(TransportException.Offline()))
                    ),
                mapping = ::testMapping,
                scope = backgroundScope,
                storageLog = Log.capturing { _, _ -> },
                syncLog = Log.capturing { _, _ -> }
            )
        storeTransient.loadIfNeeded()
        storeTransient.fetchBody()
        val transientFail = storeTransient.fetch.value as BodyFetch.Failed
        assertNotEquals(UserFacingError.Recourse.BLOCKED, transientFail.error.recourse)
    }

    @Test
    fun unpulledBodyLeavesBlocksUnreadUntilFetchLands() = runTest {
        val pulled = AtomicBoolean(false)
        val store =
            NotePageStore(
                route = route,
                reader = ScriptedNoteReader(pulled),
                filler = ScriptedBodyFiller(pulled),
                mapping = ::testMapping,
                scope = backgroundScope,
                storageLog = Log.capturing { _, _ -> },
                syncLog = Log.capturing { _, _ -> }
            )
        store.loadIfNeeded()
        assertFalse(store.blocksRead.value)

        store.fetchBody()
        assertTrue(store.blocksRead.value)
    }
}
