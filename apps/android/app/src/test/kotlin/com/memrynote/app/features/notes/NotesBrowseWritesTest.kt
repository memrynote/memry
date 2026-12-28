package com.memrynote.app.features.notes

import com.memrynote.app.core.Log
import com.memrynote.app.core.telemetry.Telemetry
import com.memrynote.app.core.telemetry.TelemetryContext
import com.memrynote.app.core.telemetry.TelemetryEvent
import com.memrynote.app.core.telemetry.TelemetryEventName
import com.memrynote.app.core.telemetry.TelemetryQueueStorage
import com.memrynote.app.core.text.NameOrder
import com.memrynote.app.features.sync.VaultFilling
import com.memrynote.app.features.sync.VaultRealtimeSession
import com.memrynote.app.features.sync.VaultSignals
import com.memrynote.core.AttachmentFetchSummary
import com.memrynote.core.AttachmentRedriveSummary
import com.memrynote.core.BodyDrainSummary
import com.memrynote.core.BodyFetchSummary
import com.memrynote.core.FirstSyncSummary
import com.memrynote.core.InboxAttachmentSyncSummary
import com.memrynote.core.InboxFileAttachment
import com.memrynote.core.NoteBody
import com.memrynote.core.Reachable
import com.memrynote.core.SyncPassSummary
import com.memrynote.core.SyncProgress
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.advanceUntilIdle
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

@OptIn(ExperimentalCoroutinesApi::class)
class NotesBrowseWritesTest {
    private class CapturingTelemetryQueue : TelemetryQueueStorage {
        val saved = ArrayList<TelemetryEvent>()

        override fun load(): List<TelemetryEvent> = emptyList()

        override fun save(events: List<TelemetryEvent>) {
            saved.clear()
            saved.addAll(events)
        }
    }

    private class StubFiller(private val onFetchBody: (String) -> Unit) : VaultFilling {
        override val signals: VaultSignals = VaultSignals()

        override suspend fun isFirstSyncComplete(): Boolean = true

        override suspend fun firstSync(progress: (SyncProgress) -> Unit): FirstSyncSummary =
            error("unused in export test")

        override suspend fun drainBodies(progress: (SyncProgress) -> Unit): BodyDrainSummary = error("unused")

        override suspend fun fetchNoteBody(noteId: String): BodyFetchSummary {
            onFetchBody(noteId)
            return BodyFetchSummary(updates = 1u, baselines = 0u, stopped = false)
        }

        override suspend fun fetchAttachment(attachmentId: String, reachable: Reachable): AttachmentFetchSummary =
            error("unused")

        override suspend fun fetchNoteManifests(noteId: String): UInt = 0u

        override suspend fun detachAttachment(noteId: String, attachmentId: String) = Unit

        override suspend fun redriveAttachments(reachable: Reachable): AttachmentRedriveSummary = error("unused")

        override suspend fun syncInboxAttachments(reachable: Reachable): InboxAttachmentSyncSummary = error("unused")

        override suspend fun attachInboxFile(
            itemId: String,
            noteId: String,
            filename: String,
            mimeType: String
        ): InboxFileAttachment = error("unused")

        override suspend fun syncNow(): SyncPassSummary = error("unused")

        override suspend fun pendingChanges(): UInt = 0u

        override fun realtime(onChanges: () -> Unit): VaultRealtimeSession? = null
    }

    @Test
    fun createNoteUsesNewNotesFolderDefaultEmitsTelemetryAndRequestsSync() = runTest {
        val dispatcher = StandardTestDispatcher(testScheduler)
        val queue = CapturingTelemetryQueue()
        val telemetry = Telemetry(store = queue, scope = this, dispatcher = dispatcher, log = Log.capturing { _, _ -> })
        telemetry.start(
            context =
                TelemetryContext(
                    installId = "i1",
                    sessionId = "s1",
                    appVersion = "0.1.0",
                    buildChannel = "debug",
                    locale = "en-US",
                    timezoneOffsetMinutes = 0,
                    arch = "arm64"
                ),
            allowed = true,
            enabled = true,
            previousVersion = null
        )

        var syncCalls = 0
        val reader = FakeNotesReader()
        val writer = FakeNotesWriter(nextCreatedId = "note-99")
        val store =
            NotesBrowseStore(
                reader = reader,
                writer = writer,
                requestSyncProvider = { syncCalls += 1 },
                newNotesFolderProvider = { "inbox" },
                mapping = { notesTestErrorMapping() },
                telemetry = NotesTelemetry(telemetry),
                scope = this,
                nameComparator = NameOrder.naturalJvm,
                storageLog = Log.capturing { _, _ -> }
            )

        val createdId = store.createNote(folderPath = null)
        assertEquals("note-99", createdId)
        assertEquals("inbox", writer.lastCreateFolder)
        assertEquals(1, syncCalls)

        store.deleteNote("note-99")
        assertEquals(2, syncCalls)
        advanceUntilIdle()
        val names = telemetry.pending().map { it.name }
        assertTrue(TelemetryEventName.NOTE_CREATED in names)
        assertTrue(TelemetryEventName.NOTE_DELETED in names)
    }

    @Test
    fun deleteFolderTombstonesSubtreeNotesAndSkipsDeleteFolderForDerivedPath() = runTest {
        var syncCalls = 0
        val reader =
            FakeNotesReader(
                folders = emptyList(),
                notes =
                    listOf(
                        sampleNote("n1", "Root of Derived", folderPath = "derived"),
                        sampleNote("n2", "Nested", folderPath = "derived/sub")
                    )
            )
        val writer = FakeNotesWriter()
        val store =
            NotesBrowseStore(
                reader = reader,
                writer = writer,
                requestSyncProvider = { syncCalls += 1 },
                mapping = { notesTestErrorMapping() },
                scope = this,
                nameComparator = NameOrder.naturalJvm,
                storageLog = Log.capturing { _, _ -> }
            )

        store.loadIfNeeded()
        store.deleteFolder("derived")
        assertEquals(listOf("n1", "n2"), writer.deletedNotes)
        assertTrue("Derived folder has no folder config to delete", writer.deletedFolders.isEmpty())
        assertEquals(1, syncCalls)
    }

    @Test
    fun deleteConfiguredFolderDeletesConfigAndRecoversPartialFailureWithSyncAndReload() = runTest {
        var syncCalls = 0
        val reader =
            FakeNotesReader(
                folders = listOf(sampleFolder("work")),
                notes =
                    listOf(
                        sampleNote("ok", "Deleted First", folderPath = "work"),
                        sampleNote("boom", "Fails", folderPath = "work")
                    )
            )
        val writer = FakeNotesWriter(failOnDeleteIds = setOf("boom"))
        val store =
            NotesBrowseStore(
                reader = reader,
                writer = writer,
                requestSyncProvider = { syncCalls += 1 },
                mapping = { notesTestErrorMapping() },
                scope = this,
                nameComparator = NameOrder.naturalJvm,
                storageLog = Log.capturing { _, _ -> }
            )

        store.loadIfNeeded()
        val reloadsBefore = reader.listCalls
        store.deleteFolder("work")
        assertEquals(listOf("ok"), writer.deletedNotes)
        assertTrue(writer.deletedFolders.isEmpty())
        assertNotNull(store.writeFailure.value)
        assertEquals(1, syncCalls)
        assertEquals(reloadsBefore + 1, reader.listCalls)

        // When no note fails, configured folder itself is deleted.
        writer.failOnDeleteIds = emptySet()
        store.dismissWriteFailure()
        store.deleteFolder("work")
        assertNull(store.writeFailure.value)
        assertEquals(listOf("work"), writer.deletedFolders)
    }

    @Test
    fun blankFolderNameWritesNothingAndIconColorPassesThrough() = runTest {
        var syncCalls = 0
        val reader = FakeNotesReader(notes = listOf(sampleNote("n1", "Note")))
        val writer = FakeNotesWriter()
        val store =
            NotesBrowseStore(
                reader = reader,
                writer = writer,
                requestSyncProvider = { syncCalls += 1 },
                mapping = { notesTestErrorMapping() },
                scope = this,
                nameComparator = NameOrder.naturalJvm,
                storageLog = Log.capturing { _, _ -> }
            )

        assertNull(store.createFolder("   ", parent = null))
        assertTrue(writer.createdFolders.isEmpty())
        assertEquals(0, syncCalls)

        store.setNoteIcon("n1", icon = "icon:Home01Icon", iconColor = "teal")
        assertEquals(Triple("n1", "icon:Home01Icon", "teal"), writer.lastIconSet)

        store.setFolderIcon("work", icon = null, iconColor = null)
        assertEquals(Triple("work", null, null), writer.lastFolderIconSet)
        assertEquals(2, syncCalls)
    }

    @Test
    fun exportNotePullsMissingBodyThroughFillerBeforeReturningContents() = runTest {
        val reader =
            FakeNotesReader(
                notes = listOf(sampleNote("n1", "Remote Note")),
                bodies = hashMapOf("n1" to NoteBody(text = "", present = false))
            )
        val fetched = ArrayList<String>()
        val filler =
            StubFiller { id ->
                fetched.add(id)
                reader.bodies[id] = NoteBody(text = "Pulled body", present = true)
            }
        val store =
            NotesBrowseStore(
                reader = reader,
                writer = FakeNotesWriter(),
                filler = filler,
                mapping = { notesTestErrorMapping() },
                scope = this,
                nameComparator = NameOrder.naturalJvm,
                storageLog = Log.capturing { _, _ -> }
            )

        val export = store.exportNote("n1")
        assertEquals(listOf("n1"), fetched)
        assertEquals("Remote Note\n\nPulled body", export?.contents)
    }
}
