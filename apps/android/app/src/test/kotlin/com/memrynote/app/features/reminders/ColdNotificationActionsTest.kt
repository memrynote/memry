package com.memrynote.app.features.reminders

import com.memrynote.app.seams.AndroidNotificationCenter
import com.memrynote.app.seams.ArmedNotification
import com.memrynote.app.seams.LocalNotificationCenter
import com.memrynote.app.seams.NotificationAccessChecking
import com.memrynote.app.seams.NotificationCategory
import com.memrynote.app.seams.NotificationChannelId
import com.memrynote.app.seams.NotificationTap
import com.memrynote.app.seams.ReminderAuthorization
import java.io.File
import java.nio.file.Files
import java.time.Clock
import java.time.Instant
import java.time.ZoneOffset
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.runTest
import kotlinx.coroutines.withTimeoutOrNull
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

@OptIn(ExperimentalCoroutinesApi::class)
class ColdNotificationActionsTest {
    private val baseNow: Instant = Instant.parse("2026-09-24T12:00:00Z")

    private class FakeCenter : LocalNotificationCenter {
        val armed = LinkedHashMap<String, ArmedNotification>()
        val delivered = LinkedHashSet<String>()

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
            delivered.removeAll(identifiers.toSet())
        }

        override fun postNow(notification: ArmedNotification) {
            delivered.add(notification.identifier)
        }
    }

    private class FakeAccess(var current: ReminderAuthorization = ReminderAuthorization.ALLOWED) :
        NotificationAccessChecking {
        override fun status(): ReminderAuthorization = current

        override suspend fun request(): ReminderAuthorization = current
    }

    private class RecordingActionStore(
        override val vaultId: String,
        private val nowInstant: Instant,
        val actionable: MutableSet<String> = HashSet()
    ) : ReminderActionStore {
        val dismissed = ArrayList<String>()
        val snoozed = ArrayList<Pair<String, String>>()

        override fun now(): Instant = nowInstant

        override suspend fun isReminderActionable(reminderId: String): Boolean = reminderId in actionable

        override suspend fun dismissReminder(reminderId: String): Boolean {
            dismissed.add(reminderId)
            return true
        }

        override suspend fun snoozeReminder(reminderId: String, untilIso: String): Boolean {
            snoozed.add(reminderId to untilIso)
            return true
        }
    }

    @Test
    fun coldReminderSnoozeAndDismissDelegateToColdExecutorAndClearDelivered() = runTest {
        val dir = Files.createTempDirectory("cold-actions-test").toFile()
        try {
            val center = FakeCenter()
            val access = FakeAccess()
            val pending = PendingNotificationActions(File(dir, "pending.json"), StandardTestDispatcher(testScheduler))
            val applied = ArrayList<Pair<String, String>>()
            val executor =
                object : ColdVaultActionExecutor {
                    override suspend fun lastVaultId() = "vault-a"

                    override suspend fun applyReminderAction(item: PendingNotificationAction): ColdActionOutcome {
                        val (action, tap) = item
                        applied.add(action to tap.reminderId)
                        return ColdActionOutcome.APPLIED
                    }
                }
            val actions =
                ColdNotificationActions(
                    center = center,
                    access = access,
                    pending = pending,
                    coldExecutor = executor,
                    clock = Clock.fixed(baseNow, ZoneOffset.UTC)
                )
            val tap = NotificationTap.Reminder("rem-1", "task", "task-1", "vault-a")
            val primaryId = ReminderNotificationIds.reminderIdentifier("rem-1")
            val repeatId = ReminderNotificationIds.followUpIdentifier(primaryId, 1)
            center.delivered.add(primaryId)
            center.armed[repeatId] =
                ArmedNotification(
                    identifier = repeatId,
                    channel = NotificationChannelId.REMINDERS,
                    title = "Pay rent",
                    body = "Task reminder",
                    fireAtMs = baseNow.plusSeconds(600).toEpochMilli(),
                    tap = tap,
                    category = NotificationCategory.REMINDER
                )

            actions.handle(
                action = AndroidNotificationCenter.ACTION_SNOOZE_REMINDER,
                tap = tap,
                sourceNotification = null,
                openVault = { null }
            )

            assertTrue(center.delivered.isEmpty())
            assertTrue(center.armed.isEmpty())
            assertEquals(listOf(AndroidNotificationCenter.ACTION_SNOOZE_REMINDER to "rem-1"), applied)
            assertTrue(pending.readAll().isEmpty())
        } finally {
            dir.deleteRecursively()
        }
    }

    @Test
    fun deferredColdActionQueuesAndReplaysOnlyForMatchingVaultWhenOpened() = runTest {
        val dir = Files.createTempDirectory("cold-defer-test").toFile()
        try {
            val center = FakeCenter()
            val access = FakeAccess()
            val pending = PendingNotificationActions(File(dir, "pending.json"), StandardTestDispatcher(testScheduler))
            var current = "vault-a"
            val deferringExecutor =
                object : ColdVaultActionExecutor {
                    override suspend fun lastVaultId() = current

                    override suspend fun applyReminderAction(item: PendingNotificationAction) =
                        ColdActionOutcome.DEFERRED
                }
            val actions =
                ColdNotificationActions(
                    center = center,
                    access = access,
                    pending = pending,
                    coldExecutor = deferringExecutor,
                    clock = Clock.fixed(baseNow, ZoneOffset.UTC)
                )
            val tapA = NotificationTap.Reminder("rem-a", "task", "task-a", "vault-a")
            val tapB = NotificationTap.Reminder("rem-b", "note", "note-b", "vault-b")

            actions.handle(AndroidNotificationCenter.ACTION_SNOOZE_REMINDER, tapA, null) { null }
            current = "vault-b"
            actions.handle(AndroidNotificationCenter.ACTION_DISMISS, tapB, null) { null }
            assertEquals(2, pending.readAll().size)

            val storeA = RecordingActionStore("vault-a", baseNow, mutableSetOf("rem-a"))
            actions.drainPendingForVault("vault-a", storeA, scheduler = null)

            assertEquals(listOf("rem-a" to ReminderPresets.iso(baseNow.plusSeconds(15 * 60))), storeA.snoozed)
            assertEquals(listOf("rem-b"), pending.readAll().map { it.tap.reminderId })

            // Stale reminder on vault-b is not dismissed on replay.
            val storeB = RecordingActionStore("vault-b", baseNow, mutableSetOf())
            actions.drainPendingForVault("vault-b", storeB, scheduler = null)
            assertTrue(storeB.dismissed.isEmpty())
            assertTrue(pending.readAll().isEmpty())
        } finally {
            dir.deleteRecursively()
        }
    }

    @Test
    fun interruptedReplayKeepsOnlyUnfinishedActionsAndRetryDoesNotMoveSnooze() = runTest {
        val dir = Files.createTempDirectory("cold-retry-test").toFile()
        try {
            val pending = PendingNotificationActions(File(dir, "pending.json"), StandardTestDispatcher(testScheduler))
            val actions = ColdNotificationActions(
                FakeCenter(),
                FakeAccess(),
                pending,
                object : ColdVaultActionExecutor {
                    override suspend fun lastVaultId() = "vault"

                    override suspend fun applyReminderAction(item: PendingNotificationAction) =
                        ColdActionOutcome.DEFERRED
                },
                Clock.fixed(baseNow, ZoneOffset.UTC)
            )
            for (id in listOf("first", "second")) {
                val tap = NotificationTap.Reminder(id, "task", "target", "vault")
                actions.handle(AndroidNotificationCenter.ACTION_SNOOZE_REMINDER, tap, null) { null }
            }
            val store = RecordingActionStore("vault", baseNow.plusSeconds(60), mutableSetOf("first", "second"))
            val interrupted = object : ReminderActionStore by store {
                override suspend fun isReminderActionable(reminderId: String): Boolean {
                    if (reminderId == "second") throw CancellationException()
                    return true
                }
            }
            try {
                actions.drainPendingForVault("vault", interrupted, null)
            } catch (_: CancellationException) {
                assertEquals(listOf("second"), pending.readAll().map { it.tap.reminderId })
            }
            actions.drainPendingForVault("vault", store, null)
            val until = ReminderPresets.iso(baseNow.plusSeconds(15 * 60))
            assertEquals(listOf("first" to until, "second" to until), store.snoozed)
            assertTrue(pending.readAll().isEmpty())
        } finally {
            dir.deleteRecursively()
        }
    }

    @Test
    fun blockedReplayCannotPreventAnotherDismissalFromBeingSaved() = runTest {
        val dir = Files.createTempDirectory("blocked-replay").toFile()
        val pending = PendingNotificationActions(File(dir, "pending.json"), StandardTestDispatcher(testScheduler))
        val entered = CompletableDeferred<Unit>()
        val resume = CompletableDeferred<Unit>()
        val calls = mutableListOf<String>()
        val actions = ColdNotificationActions(
            FakeCenter(),
            FakeAccess(),
            pending,
            object : ColdVaultActionExecutor {
                override suspend fun lastVaultId() = "vault"

                override suspend fun applyReminderAction(item: PendingNotificationAction) = ColdActionOutcome.DEFERRED
            }
        )
        val store = object : ReminderActionStore by RecordingActionStore("vault", baseNow) {
            override suspend fun isReminderActionable(reminderId: String) = true

            override suspend fun dismissReminder(reminderId: String): Boolean {
                calls.add(reminderId)
                entered.complete(Unit)
                resume.await()
                return true
            }
        }
        suspend fun dismiss(id: String) {
            val tap = NotificationTap.Reminder(id, "task", id, "vault")
            actions.handle(AndroidNotificationCenter.ACTION_DISMISS, tap, null) { null }
        }
        try {
            dismiss("one")
            val replay = launch { actions.drainPendingForVault("vault", store, null) }
            entered.await()
            withTimeoutOrNull(8_000) { dismiss("two") }
            assertEquals(listOf("one"), calls)
            resume.complete(Unit)
            replay.join()
            actions.drainPendingForVault("vault", store, null)
            actions.drainPendingForVault("vault", store, null)
            assertEquals(listOf("one", "two"), calls)
            assertTrue(pending.readAll().isEmpty())
        } finally {
            resume.complete(Unit)
            dir.deleteRecursively()
        }
    }

    @Test
    fun coldCalendarSnoozeRearmsWhenBeforeEndAndSkipsWhenPastEnd() = runTest {
        val dir = Files.createTempDirectory("cold-cal-test").toFile()
        try {
            val center = FakeCenter()
            val access = FakeAccess(ReminderAuthorization.ALLOWED)
            val pending = PendingNotificationActions(File(dir, "pending.json"), StandardTestDispatcher(testScheduler))
            val noopExecutor =
                object : ColdVaultActionExecutor {
                    override suspend fun lastVaultId() = "vault-a"

                    override suspend fun applyReminderAction(item: PendingNotificationAction) =
                        ColdActionOutcome.APPLIED
                }
            val actions =
                ColdNotificationActions(
                    center = center,
                    access = access,
                    pending = pending,
                    coldExecutor = noopExecutor,
                    clock = Clock.fixed(baseNow, ZoneOffset.UTC)
                )

            val activeTap =
                NotificationTap.CalendarAlert(
                    alertId = "cal-1",
                    eventId = "ev-1",
                    dayKey = "2026-09-24",
                    vaultId = "vault-a",
                    endAtMs = baseNow.plusSeconds(30 * 60).toEpochMilli()
                )
            val source =
                ArmedNotification(
                    identifier = ReminderNotificationIds.calendarIdentifier("cal-1"),
                    channel = NotificationChannelId.REMINDERS,
                    title = "Standup",
                    body = "Starting now",
                    fireAtMs = baseNow.toEpochMilli(),
                    tap = activeTap,
                    category = NotificationCategory.CALENDAR_ALERT
                )
            center.delivered.add(source.identifier)

            actions.handle(AndroidNotificationCenter.ACTION_SNOOZE_CALENDAR, activeTap, source) { null }

            val snoozeId = ReminderNotificationIds.calendarSnoozeIdentifier("cal-1")
            assertTrue(snoozeId in center.armed)
            assertEquals(baseNow.plusSeconds(5 * 60).toEpochMilli(), center.armed[snoozeId]?.fireAtMs)
            assertTrue(center.delivered.isEmpty())

            // Past event end time: snooze cancels existing without re-arming.
            val endedTap = activeTap.copy(alertId = "cal-ended", endAtMs = baseNow.plusSeconds(60).toEpochMilli())
            val endedSource =
                source.copy(
                    identifier = ReminderNotificationIds.calendarIdentifier("cal-ended"),
                    tap = endedTap
                )
            actions.handle(AndroidNotificationCenter.ACTION_SNOOZE_CALENDAR, endedTap, endedSource) { null }
            assertTrue(ReminderNotificationIds.calendarSnoozeIdentifier("cal-ended") !in center.armed)
        } finally {
            dir.deleteRecursively()
        }
    }

    @Test
    fun vaultScopedClearPreservesOtherVaultNotifications() = runTest {
        val center = FakeCenter()
        val access = FakeAccess(ReminderAuthorization.ALLOWED)
        val futureMs = baseNow.plusSeconds(3600).toEpochMilli()
        val remA = reminderArmed("a", "vault-a", futureMs)
        val remB = reminderArmed("b", "vault-b", futureMs)
        val inboxA = inboxArmed(InboxNotificationIds.REVIEW, "vault-a", futureMs)
        val inboxB = inboxArmed(InboxNotificationIds.snoozeIdentifier(100), "vault-b", futureMs)
        listOf(remA, remB, inboxA, inboxB).forEach { center.armed[it.identifier] = it }

        val schedulerA =
            ReminderScheduler(
                due = { emptyList() },
                center = center,
                access = access,
                tasksOn = { true },
                clock = Clock.fixed(baseNow, ZoneOffset.UTC),
                scope = backgroundScope,
                vaultId = "vault-a"
            )
        val inboxNotifA =
            InboxNotifications(
                center = center,
                access = access,
                clock = Clock.fixed(baseNow, ZoneOffset.UTC),
                scope = backgroundScope,
                vaultId = "vault-a"
            )

        schedulerA.clearAll(onlyThisVault = true)
        inboxNotifA.clearAll(onlyThisVault = true)

        assertEquals(setOf(remB.identifier, inboxB.identifier), center.armed.keys)
    }

    private fun reminderArmed(id: String, vaultId: String, fireAtMs: Long): ArmedNotification = ArmedNotification(
        identifier = ReminderNotificationIds.reminderIdentifier(id),
        channel = NotificationChannelId.REMINDERS,
        title = "Vault $vaultId",
        body = "Task reminder",
        fireAtMs = fireAtMs,
        tap = NotificationTap.Reminder(id, "task", "t-$id", vaultId)
    )

    private fun inboxArmed(id: String, vaultId: String, fireAtMs: Long): ArmedNotification = ArmedNotification(
        identifier = id,
        channel = NotificationChannelId.INBOX,
        title = "Inbox $vaultId",
        body = "Process",
        fireAtMs = fireAtMs,
        tap = NotificationTap.Inbox(vaultId)
    )
}
