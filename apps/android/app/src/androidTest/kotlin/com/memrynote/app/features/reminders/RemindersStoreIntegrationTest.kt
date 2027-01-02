package com.memrynote.app.features.reminders

import androidx.test.ext.junit.runners.AndroidJUnit4
import com.memrynote.app.core.CoreExecutor
import com.memrynote.app.core.ErrorMapping
import com.memrynote.app.core.ErrorStrings
import com.memrynote.app.core.Log
import com.memrynote.app.features.notes.CoreNotesReader
import com.memrynote.app.features.notes.CoreNotesWriter
import com.memrynote.app.features.notes.reminders.NoteRemindersStore
import com.memrynote.app.features.tasks.store.TaskDraft
import com.memrynote.app.seams.AndroidNotificationCenter
import com.memrynote.app.seams.ArmedNotification
import com.memrynote.app.seams.LocalNotificationCenter
import com.memrynote.app.seams.NotificationAccessChecking
import com.memrynote.app.seams.NotificationChannelId
import com.memrynote.app.seams.NotificationTap
import com.memrynote.app.seams.ReminderAuthorization
import com.memrynote.app.testing.ScratchVault
import com.memrynote.core.ProjectDraft
import com.memrynote.core.Vault
import java.io.File
import java.time.Clock
import java.time.Instant
import java.time.ZoneOffset
import java.util.Locale
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith

@RunWith(AndroidJUnit4::class)
class RemindersStoreIntegrationTest {
    @get:Rule
    val scratch = ScratchVault()

    internal class MemoryCenter : LocalNotificationCenter {
        val armed = LinkedHashMap<String, ArmedNotification>()
        val delivered = LinkedHashSet<String>()
        val removedDelivered = ArrayList<String>()

        override fun notificationsEnabled(channel: NotificationChannelId): Boolean = true

        override fun appNotificationsEnabled(): Boolean = true

        override fun exactAlarmsAllowed(): Boolean = true

        override suspend fun armed(): List<ArmedNotification> = armed.values.toList()

        override suspend fun deliveredIdentifiers(): List<String> = delivered.toList()

        override suspend fun arm(notifications: List<ArmedNotification>, nowMs: Long) {
            for (n in notifications) {
                if (n.fireAtMs > nowMs) armed[n.identifier] = n
            }
        }

        override suspend fun cancel(identifiers: List<String>) {
            for (id in identifiers) armed.remove(id)
        }

        override fun removeDelivered(identifiers: List<String>) {
            removedDelivered.addAll(identifiers)
            delivered.removeAll(identifiers.toSet())
        }

        override fun postNow(notification: ArmedNotification) {
            delivered.add(notification.identifier)
        }
    }

    internal class MemoryAccess(var current: ReminderAuthorization = ReminderAuthorization.ALLOWED) :
        NotificationAccessChecking {
        override fun status(): ReminderAuthorization = current

        override suspend fun request(): ReminderAuthorization = current
    }

    private fun testMapping(): ErrorMapping = ErrorMapping(
        strings = ErrorStrings { id, _ -> "res:$id" },
        log = Log.capturing { _, _ -> }
    )

    private fun taskInput(title: String, projectId: String) =
        TaskDraft(title = title, projectId = projectId).toInput(projectId)

    @Suppress("LongMethod")
    @Test
    fun dueWindowSkipsCompletedAndDeletedTargetsAndCompletionStopsRepeats() = runTest {
        val executor = CoreExecutor()
        val tasks = scratch.vault.tasks(scratch.secureStore)
        val settings = scratch.vault.settings(scratch.secureStore)
        val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)
        try {
            val projectId =
                tasks.createProject(
                    ProjectDraft(
                        name = "Agent Project",
                        description = null,
                        color = "#3b82f6",
                        icon = null,
                        statuses = null
                    )
                )
            val openId = tasks.create(taskInput("[agent] open", projectId)).created.first()
            val doneId = tasks.create(taskInput("[agent] done", projectId)).created.first()
            val goneId = tasks.create(taskInput("[agent] gone", projectId)).created.first()

            val futureIso = ReminderPresets.iso(Instant.now().plusSeconds(5 * 3600))
            val openRemId = tasks.addTaskReminder(openId, futureIso, null, "private note text")
            val doneRemId = tasks.addTaskReminder(doneId, futureIso, null, "private done note")
            tasks.addTaskReminder(goneId, futureIso, null, null)

            // Enable 10m repeat interval through synced settings.
            settings.setReminderNotifications(notificationsEnabled = true, repeatIntervalMinutes = 10u)

            val center = MemoryCenter()
            val access = MemoryAccess(ReminderAuthorization.ALLOWED)
            val settingsSource =
                CoreReminderSettingsSource(
                    vault = scratch.vault,
                    store = scratch.secureStore,
                    executor = executor,
                    mapping = ::testMapping
                )
            val scheduler =
                ReminderScheduler(
                    due = { executor.run { tasks.dueReminders(null) } },
                    center = center,
                    access = access,
                    tasksOn = { true },
                    clock = Clock.systemUTC(),
                    scope = scope,
                    vaultId = ScratchVault.VAULT_ID,
                    settings = settingsSource,
                    localeProvider = { Locale.US },
                    zoneProvider = { ZoneOffset.UTC }
                )

            // Before completion, done task has primary + 3 repeats armed.
            scheduler.refill()
            assertTrue(ReminderNotificationIds.reminderIdentifier(doneRemId) in center.armed)
            assertTrue(
                ReminderNotificationIds.followUpIdentifier(
                    ReminderNotificationIds.reminderIdentifier(doneRemId),
                    1
                ) in center.armed
            )

            // Complete doneId and delete goneId, then refill: only openId remains and NO repeats exist for doneId.
            tasks.complete(id = doneId, localNow = futureIso)
            tasks.delete(id = goneId, promoteSubtasks = false)
            scheduler.refill()

            val expectedOpenIds = ReminderNotificationIds.allReminderIdentifiers(openRemId).toSet()
            assertEquals(expectedOpenIds, center.armed.keys)
            val primary = center.armed[ReminderNotificationIds.reminderIdentifier(openRemId)]!!
            assertEquals("[agent] open", primary.title)
            assertEquals("Agent Project", primary.body)
            assertFalse(primary.body.contains("private note text"))
            assertEquals(NotificationTap.Reminder(openRemId, "task", openId, ScratchVault.VAULT_ID), primary.tap)

            // Turning synced notifications off clears everything.
            settings.setReminderNotifications(notificationsEnabled = false, repeatIntervalMinutes = 10u)
            scheduler.refill()
            assertTrue(center.armed.isEmpty())
        } finally {
            scope.cancel()
            settings.close()
            tasks.close()
        }
    }

    @Test
    fun refillReplacesStaleKeepsOtherPrefixesAndDeniedSchedulesNothing() = runTest {
        val executor = CoreExecutor()
        val tasks = scratch.vault.tasks(scratch.secureStore)
        val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)
        try {
            tasks.ensureInbox()
            val inboxId = tasks.projects(includeArchived = false).first { it.isInbox }.id
            val taskId = tasks.create(taskInput("[agent] refill", inboxId)).created.first()
            val futureIso = ReminderPresets.iso(Instant.now().plusSeconds(6 * 3600))
            val remId = tasks.addTaskReminder(taskId, futureIso, null, null)

            val center = MemoryCenter()
            center.armed["memry.reminder.stale"] =
                ArmedNotification(
                    identifier = "memry.reminder.stale",
                    channel = NotificationChannelId.REMINDERS,
                    title = "Stale",
                    body = "Task reminder",
                    fireAtMs = Instant.now().plusSeconds(3600).toEpochMilli(),
                    tap = NotificationTap.Reminder("stale", "task", "x", ScratchVault.VAULT_ID)
                )
            center.armed["memry.inbox.review"] =
                ArmedNotification(
                    identifier = "memry.inbox.review",
                    channel = NotificationChannelId.INBOX,
                    title = "Time to review 1 item",
                    body = "Process today’s captures in one calm pass.",
                    fireAtMs = Instant.now().plusSeconds(7200).toEpochMilli(),
                    tap = NotificationTap.Inbox(ScratchVault.VAULT_ID),
                    localTime = "18:00"
                )
            val access = MemoryAccess(ReminderAuthorization.ALLOWED)
            val scheduler =
                ReminderScheduler(
                    due = { executor.run { tasks.dueReminders(null) } },
                    center = center,
                    access = access,
                    tasksOn = { true },
                    clock = Clock.systemUTC(),
                    scope = scope,
                    vaultId = ScratchVault.VAULT_ID
                )

            scheduler.refill()
            assertEquals(
                setOf(ReminderNotificationIds.reminderIdentifier(remId), "memry.inbox.review"),
                center.armed.keys
            )

            // Denied permission clears managed notifications while leaving inbox untouched.
            access.current = ReminderAuthorization.DENIED
            scheduler.refill()
            assertEquals(setOf("memry.inbox.review"), center.armed.keys)
        } finally {
            scope.cancel()
            tasks.close()
        }
    }

    @Test
    fun noteReminderAddAndDismissRoundTripThroughCoreNotesWriter() = runTest {
        val executor = CoreExecutor()
        val reader = CoreNotesReader(scratch.vault, executor)
        val writer = CoreNotesWriter(scratch.vault, scratch.secureStore, executor)
        val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)
        try {
            val noteId = writer.create(title = "Meeting Notes", folderPath = null)
            val store =
                NoteRemindersStore(
                    noteId = noteId,
                    reader = reader,
                    writer = writer,
                    scheduler = null,
                    telemetry = null,
                    requestSync = {},
                    mapping = ::testMapping,
                    scope = scope
                )
            val fireAt = Instant.now().plusSeconds(4 * 3600)
            val remId = store.add(fireAt)
            assertNotNull(remId)
            val readBack = reader.reminders(noteId)
            assertEquals(1, readBack.size)
            assertEquals(remId, readBack.first().id)
            assertEquals(1, store.live.value.size)

            assertTrue(store.dismiss(remId!!))
            assertTrue(store.live.value.isEmpty())
            assertEquals("dismissed", reader.reminders(noteId).first().status)
        } finally {
            scope.cancel()
        }
    }

    @Suppress("LongMethod")
    @Test
    fun coldProcessSnoozeAndDismissUpdateCoreDatabaseAndRearmWindow() = runTest {
        val executor = CoreExecutor()
        val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)
        val center = MemoryCenter()
        val access = MemoryAccess(ReminderAuthorization.ALLOWED)
        val seedNow = Instant.now()
        val actionNow = seedNow.plusSeconds(120)
        val fixedClock = Clock.fixed(actionNow, ZoneOffset.UTC)
        val pendingFile = File(scratch.directory, "pending_actions.json")

        try {
            // Seed a task reminder while the vault is open, then close the handle to simulate cold process.
            val (taskId, remId) =
                scratch.vault.tasks(scratch.secureStore).use { tasks ->
                    tasks.ensureInbox()
                    val inboxId = tasks.projects(includeArchived = false).first { it.isInbox }.id
                    val tid = tasks.create(taskInput("[agent] cold snooze", inboxId)).created.first()
                    val remindIso = ReminderPresets.iso(seedNow.plusSeconds(60))
                    val rid = tasks.addTaskReminder(tid, remindIso, null, "secret body")
                    tid to rid
                }

            val coldExecutor =
                object : ColdVaultActionExecutor {
                    override suspend fun lastVaultId() = ScratchVault.VAULT_ID

                    override suspend fun applyReminderAction(item: PendingNotificationAction): ColdActionOutcome {
                        val (action, tap) = item
                        val vault = executor.run { Vault.open(ScratchVault.VAULT_ID, scratch.directory.path) }
                        vault.use { opened ->
                            val tasks = executor.run { opened.tasks(scratch.secureStore) }
                            tasks.use { handle ->
                                val store =
                                    object : ReminderActionStore {
                                        override val vaultId: String = ScratchVault.VAULT_ID

                                        override fun now(): Instant = fixedClock.instant()

                                        override suspend fun isReminderActionable(reminderId: String): Boolean =
                                            executor.run { handle.dueReminders(null) }.any {
                                                it.reminder.id == reminderId && it.targetExists && !it.targetCompleted
                                            }

                                        override suspend fun dismissReminder(reminderId: String): Boolean {
                                            executor.run { handle.dismissReminder(reminderId) }
                                            return true
                                        }

                                        override suspend fun snoozeReminder(
                                            reminderId: String,
                                            untilIso: String
                                        ): Boolean {
                                            executor.run { handle.snoozeReminder(reminderId, untilIso) }
                                            return true
                                        }
                                    }
                                val mutated =
                                    NotificationResponseRouter.applyReminderAction(action, tap, store, center)
                                if (requireNotNull(mutated)) {
                                    val scheduler =
                                        ReminderScheduler(
                                            due = { executor.run { handle.dueReminders(null) } },
                                            center = center,
                                            access = access,
                                            tasksOn = { true },
                                            clock = fixedClock,
                                            scope = scope,
                                            vaultId = ScratchVault.VAULT_ID
                                        )
                                    scheduler.refill()
                                }
                            }
                        }
                        return ColdActionOutcome.APPLIED
                    }
                }

            val coldActions =
                ColdNotificationActions(
                    center = center,
                    access = access,
                    pending = PendingNotificationActions(pendingFile),
                    coldExecutor = coldExecutor,
                    clock = fixedClock
                )
            val tap = NotificationTap.Reminder(remId, "task", taskId, ScratchVault.VAULT_ID)

            // Cold Snooze 15m with openVault == null updates SQLite and re-arms the snoozed alarm.
            coldActions.handle(AndroidNotificationCenter.ACTION_SNOOZE_REMINDER, tap, null) { null }
            val expectedSnoozeMs = actionNow.plusSeconds(15 * 60).toEpochMilli()
            val armed = center.armed[ReminderNotificationIds.reminderIdentifier(remId)]
            assertNotNull("Expected cold snooze to re-arm reminder", armed)
            assertTrue(
                "Expected snoozed fireAt near now+15m, got ${armed!!.fireAtMs}",
                kotlin.math.abs(armed.fireAtMs - expectedSnoozeMs) < 2_000L
            )
            assertFalse(armed.body.contains("secret body"))
            val afterSnooze = scratch.vault.tasks(scratch.secureStore).use { it.dueReminders(null) }
            val snoozedItem = afterSnooze.firstOrNull { it.reminder.id == remId }
            assertNotNull(snoozedItem)
            assertEquals("snoozed", snoozedItem!!.reminder.status)

            // Cold Dismiss with openVault == null dismisses in SQLite and clears the armed alarm.
            coldActions.handle(AndroidNotificationCenter.ACTION_DISMISS, tap, null) { null }
            assertTrue(center.armed.isEmpty())
            val afterDismiss = scratch.vault.tasks(scratch.secureStore).use { it.dueReminders(null) }
            assertTrue(afterDismiss.none { it.reminder.id == remId })
        } finally {
            scope.cancel()
        }
    }
}
