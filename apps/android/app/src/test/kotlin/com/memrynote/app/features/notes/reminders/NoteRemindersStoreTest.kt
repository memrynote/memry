package com.memrynote.app.features.notes.reminders

import com.memrynote.app.core.ErrorMapping
import com.memrynote.app.core.ErrorStrings
import com.memrynote.app.core.Log
import com.memrynote.app.core.telemetry.Telemetry
import com.memrynote.app.core.telemetry.TelemetryEventName
import com.memrynote.app.core.telemetry.TelemetryQueueStore
import com.memrynote.app.core.telemetry.TelemetrySurface
import com.memrynote.app.features.notes.NotesReading
import com.memrynote.app.features.notes.NotesWriting
import com.memrynote.app.features.reminders.FakeNotificationAccess
import com.memrynote.app.features.reminders.FakeNotificationCenter
import com.memrynote.app.features.reminders.ReminderNotificationIds
import com.memrynote.app.features.reminders.ReminderPresets
import com.memrynote.app.features.reminders.ReminderScheduler
import com.memrynote.app.seams.ReminderAuthorization
import com.memrynote.core.FolderSummary
import com.memrynote.core.NoteDetail
import com.memrynote.core.NoteSummary
import com.memrynote.core.ReminderSummary
import java.io.File
import java.time.Clock
import java.time.Instant
import java.time.ZoneOffset
import java.util.Locale
import kotlin.io.path.createTempDirectory
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.advanceTimeBy
import kotlinx.coroutines.test.advanceUntilIdle
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

@OptIn(ExperimentalCoroutinesApi::class)
class NoteRemindersStoreTest {
    private val silentLog = Log.capturing { _, _ -> }

    private fun testMapping(): ErrorMapping = ErrorMapping(
        strings = ErrorStrings { id, _ -> "res:$id" },
        log = silentLog
    )

    @Test
    fun noteInstantsFormatsValidIsoAndFallsBackForUnparsableText() {
        val label = NoteInstants.label("2026-09-24T15:30:00.000Z", zone = ZoneOffset.UTC, locale = Locale.US)
        assertTrue(label.contains("2026"))
        assertEquals(
            "not-a-timestamp",
            NoteInstants.label("not-a-timestamp", zone = ZoneOffset.UTC, locale = Locale.US)
        )
    }

    @Suppress("LongMethod")
    @Test
    fun addAndDismissSyncReloadRequestPermissionEmitTelemetryAndForget() = runTest {
        val dir = createTempDirectory("note-reminders").toFile()
        try {
            val queueStore = TelemetryQueueStore(File(dir, "telemetry"))
            val telemetry =
                Telemetry(
                    store = queueStore,
                    scope = backgroundScope,
                    dispatcher = StandardTestDispatcher(testScheduler)
                )
            telemetry.setAllowed(true)
            telemetry.setEnabled(true)

            val stored = ArrayList<ReminderSummary>()
            stored.add(
                ReminderSummary(
                    id = "dismissed-old",
                    targetType = "note",
                    targetId = "note-1",
                    remindAt = "2026-09-20T09:00:00.000Z",
                    title = null,
                    status = "dismissed",
                    snoozedUntil = null
                )
            )
            var syncRequests = 0
            val reader =
                object : NotesReading {
                    override suspend fun folders(): List<FolderSummary> = emptyList()

                    override suspend fun list(): List<NoteSummary> = emptyList()

                    override suspend fun read(id: String): NoteDetail? = null

                    override suspend fun reminders(noteId: String): List<ReminderSummary> = stored.toList()
                }
            val writer =
                object : NotesWriting {
                    override suspend fun create(title: String, folderPath: String?): String = ""

                    override suspend fun rename(id: String, title: String) = Unit

                    override suspend fun move(id: String, folderPath: String?) = Unit

                    override suspend fun delete(id: String) = Unit

                    override suspend fun createFromTemplate(
                        templateId: String,
                        title: String,
                        folderPath: String?
                    ): String = ""

                    override suspend fun createFolder(path: String) = Unit

                    override suspend fun setFolderIcon(path: String, icon: String?, iconColor: String?) = Unit

                    override suspend fun renameFolder(path: String, newName: String) = Unit

                    override suspend fun moveFolder(path: String, newParent: String?) = Unit

                    override suspend fun deleteFolder(path: String) = Unit

                    override suspend fun duplicate(id: String, title: String): String? = null

                    override suspend fun isBookmarked(itemType: String, itemId: String): Boolean = false

                    override suspend fun toggleBookmark(itemType: String, itemId: String): Boolean = false

                    override suspend fun setIcon(id: String, icon: String?, iconColor: String?) = Unit

                    override suspend fun setTags(id: String, tags: List<String>) = Unit

                    override suspend fun addReminder(noteId: String, remindAt: String, title: String?): String {
                        val id = "rem-note-1"
                        stored.add(
                            ReminderSummary(
                                id = id,
                                targetType = "note",
                                targetId = noteId,
                                remindAt = remindAt,
                                title = title,
                                status = "pending",
                                snoozedUntil = null
                            )
                        )
                        return id
                    }

                    override suspend fun dismissReminder(id: String) {
                        val idx = stored.indexOfFirst { it.id == id }
                        if (idx >= 0) {
                            stored[idx] = stored[idx].copy(status = "dismissed")
                        }
                    }
                }

            val center = FakeNotificationCenter()
            val access = FakeNotificationAccess(ReminderAuthorization.NOT_DETERMINED, grantOnRequest = true)
            val now = Instant.parse("2026-09-24T10:00:00.000Z")
            val scheduler =
                ReminderScheduler(
                    due = { emptyList() },
                    center = center,
                    access = access,
                    tasksOn = { true },
                    clock = Clock.fixed(now, ZoneOffset.UTC),
                    scope = this,
                    log = silentLog
                )

            val store =
                NoteRemindersStore(
                    noteId = "note-1",
                    reader = reader,
                    writer = writer,
                    scheduler = scheduler,
                    telemetry = telemetry,
                    requestSync = { syncRequests += 1 },
                    mapping = ::testMapping,
                    scope = backgroundScope,
                    storageLog = silentLog
                )

            store.load()
            assertTrue(store.live.value.isEmpty())

            val fireAt = now.plusSeconds(3_600)
            val id = store.add(fireAt)
            advanceTimeBy(ReminderScheduler.REFILL_DEBOUNCE_MS + 50L)
            advanceUntilIdle()
            telemetry.becameInactive()
            advanceUntilIdle()

            assertEquals("rem-note-1", id)
            assertEquals(1, syncRequests)
            assertEquals(1, access.requestCalls)
            assertEquals(1, store.live.value.size)
            assertEquals(ReminderPresets.iso(fireAt), store.live.value.first().remindAt)
            val events = queueStore.load()
            assertTrue(
                events.any {
                    it.name == TelemetryEventName.REMINDER_CREATED &&
                        it.surface == TelemetrySurface.NOTES &&
                        it.action == "created" &&
                        it.source == "custom"
                }
            )

            assertTrue(store.dismiss("rem-note-1"))
            advanceTimeBy(ReminderScheduler.REFILL_DEBOUNCE_MS + 50L)
            advanceUntilIdle()
            assertTrue(store.live.value.isEmpty())
            assertTrue(
                center.removedDelivered.containsAll(ReminderNotificationIds.allReminderIdentifiers("rem-note-1"))
            )
            assertNull(store.failure.value)
        } finally {
            dir.deleteRecursively()
        }
    }

    @Test
    fun loadFailureIsMappedToUserFacingError() = runTest {
        val reader =
            object : NotesReading {
                override suspend fun folders(): List<FolderSummary> = emptyList()

                override suspend fun list(): List<NoteSummary> = emptyList()

                override suspend fun read(id: String): NoteDetail? = null

                override suspend fun reminders(noteId: String): List<ReminderSummary> =
                    throw IllegalStateException("disk unreadable")
            }
        val store =
            NoteRemindersStore(
                noteId = "note-1",
                reader = reader,
                writer = null,
                scheduler = null,
                telemetry = null,
                requestSync = {},
                mapping = ::testMapping,
                scope = backgroundScope,
                storageLog = silentLog
            )
        store.load()
        assertNotNull(store.failure.value)
    }
}
