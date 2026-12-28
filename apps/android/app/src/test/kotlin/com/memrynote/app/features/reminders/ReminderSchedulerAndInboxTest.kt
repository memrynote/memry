package com.memrynote.app.features.reminders

import com.memrynote.app.app.links.AppLink
import com.memrynote.app.app.links.AppLinks
import com.memrynote.app.core.Log
import com.memrynote.app.core.telemetry.Telemetry
import com.memrynote.app.core.telemetry.TelemetryQueueStore
import com.memrynote.app.seams.AndroidNotificationCenter
import com.memrynote.app.seams.ArmedNotification
import com.memrynote.app.seams.LocalNotificationCenter
import com.memrynote.app.seams.NotificationAccessChecking
import com.memrynote.app.seams.NotificationCategory
import com.memrynote.app.seams.NotificationChannelId
import com.memrynote.app.seams.NotificationTap
import com.memrynote.app.seams.ReminderAuthorization
import com.memrynote.core.DueReminderItem
import com.memrynote.core.InboxReviewSettings
import com.memrynote.core.ReminderItem
import com.memrynote.core.ReminderNotificationSettings
import com.memrynote.core.UpcomingCalendarAlert
import java.io.File
import java.time.Clock
import java.time.Instant
import java.time.ZoneOffset
import java.time.ZonedDateTime
import java.util.Locale
import kotlin.io.path.createTempDirectory
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.advanceTimeBy
import kotlinx.coroutines.test.advanceUntilIdle
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

internal class FakeNotificationCenter(
    var appEnabled: Boolean = true,
    var remindersChannelEnabled: Boolean = true,
    var inboxChannelEnabled: Boolean = true,
    var exactAllowed: Boolean = true
) : LocalNotificationCenter {
    val armedMap = LinkedHashMap<String, ArmedNotification>()
    val deliveredSet = LinkedHashSet<String>()
    val posted = ArrayList<ArmedNotification>()
    val removedDelivered = ArrayList<String>()

    override fun notificationsEnabled(channel: NotificationChannelId): Boolean = appEnabled &&
        when (channel) {
            NotificationChannelId.REMINDERS -> remindersChannelEnabled
            NotificationChannelId.INBOX -> inboxChannelEnabled
        }

    override fun appNotificationsEnabled(): Boolean = appEnabled

    override fun exactAlarmsAllowed(): Boolean = exactAllowed

    override suspend fun armed(): List<ArmedNotification> = armedMap.values.toList()

    override suspend fun deliveredIdentifiers(): List<String> = deliveredSet.toList()

    override suspend fun arm(notifications: List<ArmedNotification>, nowMs: Long) {
        for (entry in notifications) {
            if (entry.fireAtMs > nowMs) {
                armedMap[entry.identifier] = entry
            }
        }
    }

    override suspend fun cancel(identifiers: List<String>) {
        for (id in identifiers) {
            armedMap.remove(id)
        }
    }

    override fun removeDelivered(identifiers: List<String>) {
        removedDelivered.addAll(identifiers)
        deliveredSet.removeAll(identifiers.toSet())
    }

    override fun postNow(notification: ArmedNotification) {
        if (!notificationsEnabled(notification.channel)) return
        posted.add(notification)
        deliveredSet.add(notification.identifier)
    }
}

internal class FakeNotificationAccess(
    var current: ReminderAuthorization = ReminderAuthorization.ALLOWED,
    var grantOnRequest: Boolean = true
) : NotificationAccessChecking {
    var requestCalls = 0

    override fun status(): ReminderAuthorization = current

    override suspend fun request(): ReminderAuthorization {
        requestCalls += 1
        if (current == ReminderAuthorization.NOT_DETERMINED) {
            current = if (grantOnRequest) ReminderAuthorization.ALLOWED else ReminderAuthorization.DENIED
        }
        return current
    }
}

@OptIn(ExperimentalCoroutinesApi::class)
class ReminderSchedulerAndInboxTest {
    private val fixedInstant = Instant.parse("2026-09-24T10:00:00.000Z")
    private val fixedClock = Clock.fixed(fixedInstant, ZoneOffset.UTC)
    private val silentLog = Log.capturing { _, _ -> }

    private fun due(id: String, offsetMs: Long = 300_000L): DueReminderItem {
        val fireAtMs = fixedInstant.toEpochMilli() + offsetMs
        val iso = ReminderPresets.iso(Instant.ofEpochMilli(fireAtMs))
        return DueReminderItem(
            reminder =
                ReminderItem(
                    id = id,
                    targetType = "task",
                    targetId = "task-$id",
                    remindAt = iso,
                    title = null,
                    note = "private",
                    status = "pending",
                    snoozedUntil = null
                ),
            fireAt = iso,
            fireAtMs = fireAtMs,
            targetTitle = "Task $id",
            targetExists = true,
            targetCompleted = false,
            targetDueDate = null,
            targetDueTime = null,
            targetProject = null
        )
    }

    @Suppress("LongMethod")
    @Test
    fun refillHonorsSyncedNotificationSwitchPreservesInboxAndDebouncesRapidCalls() = runTest {
        val center = FakeNotificationCenter()
        val access = FakeNotificationAccess(ReminderAuthorization.ALLOWED)
        center.armedMap[InboxNotificationIds.REVIEW] =
            ArmedNotification(
                identifier = InboxNotificationIds.REVIEW,
                channel = NotificationChannelId.INBOX,
                title = "Time to review 2 items",
                body = "Process today’s captures in one calm pass.",
                fireAtMs = fixedInstant.toEpochMilli() + 3_600_000L,
                tap = NotificationTap.Inbox("v1"),
                localTime = "18:00"
            )
        center.armedMap["memry.reminder.stale"] =
            ArmedNotification(
                identifier = "memry.reminder.stale",
                channel = NotificationChannelId.REMINDERS,
                title = "Old",
                body = "Task reminder",
                fireAtMs = fixedInstant.toEpochMilli() + 60_000L,
                tap = NotificationTap.Reminder("stale", "task", "t-old", "v1"),
                category = NotificationCategory.REMINDER
            )

        var settings = ReminderNotificationSettings(notificationsEnabled = true, repeatIntervalMinutes = 10u)
        var dueReads = 0
        val scheduler =
            ReminderScheduler(
                due = {
                    dueReads += 1
                    listOf(due("r1"))
                },
                center = center,
                access = access,
                tasksOn = { true },
                clock = fixedClock,
                scope = this,
                vaultId = "v1",
                settings = object : ReminderSettingsSource {
                    override suspend fun reminderNotifications(): ReminderNotificationSettings = settings
                },
                localeProvider = { Locale.US },
                zoneProvider = { ZoneOffset.UTC },
                log = silentLog
            )

        // Three rapid scheduleRefill calls collapse into a single refill.
        scheduler.scheduleRefill()
        scheduler.scheduleRefill()
        scheduler.scheduleRefill()
        advanceTimeBy(ReminderScheduler.REFILL_DEBOUNCE_MS + 50L)
        advanceUntilIdle()

        assertEquals(1, dueReads)
        assertTrue(InboxNotificationIds.REVIEW in center.armedMap)
        assertFalse("memry.reminder.stale" in center.armedMap)
        assertEquals(
            setOf(
                InboxNotificationIds.REVIEW,
                "memry.reminder.r1",
                "memry.reminder.r1.r1",
                "memry.reminder.r1.r2",
                "memry.reminder.r1.r3"
            ),
            center.armedMap.keys
        )

        // Forget cancels primary + all follow-ups and removes delivered banners.
        center.deliveredSet.add("memry.reminder.r1")
        scheduler.forget("r1")
        advanceUntilIdle()
        assertEquals(setOf(InboxNotificationIds.REVIEW), center.armedMap.keys)
        assertTrue(center.removedDelivered.containsAll(ReminderNotificationIds.allReminderIdentifiers("r1")))

        // Turning synced notifications off schedules nothing and clears managed entries while leaving Inbox intact.
        scheduler.refill()
        assertTrue("memry.reminder.r1" in center.armedMap)
        settings = ReminderNotificationSettings(notificationsEnabled = false, repeatIntervalMinutes = 10u)
        scheduler.refill()
        assertEquals(setOf(InboxNotificationIds.REVIEW), center.armedMap.keys)
        assertTrue(scheduler.scheduled.value.isEmpty())
    }

    @Suppress("LongMethod")
    @Test
    fun deniedPermissionArmsNothingAndInboxRespectsZeroReviewableAndSnoozeCap() = runTest {
        val center = FakeNotificationCenter()
        val deniedAccess = FakeNotificationAccess(ReminderAuthorization.DENIED)
        val scheduler =
            ReminderScheduler(
                due = { listOf(due("r1")) },
                center = center,
                access = deniedAccess,
                tasksOn = { true },
                clock = fixedClock,
                scope = this,
                vaultId = "v1",
                log = silentLog
            )
        scheduler.refill()
        assertTrue(center.armedMap.isEmpty())

        // Inbox notifications: zero reviewable skips nudge, four snooze minutes arm only nearest three.
        val allowedAccess = FakeNotificationAccess(ReminderAuthorization.ALLOWED)
        val inbox = InboxNotifications(center, allowedAccess, fixedClock, this, vaultId = "v1")
        val baseMs = fixedInstant.toEpochMilli()
        inbox.refresh(
            InboxNotificationState(
                review = InboxReviewSettings(enabled = true, time = "18:00"),
                reviewable = 0L,
                snoozedUntilMs =
                    listOf(
                        baseMs + 60_000L,
                        baseMs + 60_000L,
                        baseMs + 120_000L,
                        baseMs + 180_000L,
                        baseMs + 240_000L
                    )
            )
        )
        assertFalse(InboxNotificationIds.REVIEW in center.armedMap)
        assertEquals(3, center.armedMap.size)
        val firstMinute = (baseMs + 60_000L) / 60_000L
        assertEquals("2 snoozed items", center.armedMap[InboxNotificationIds.snoozeIdentifier(firstMinute)]?.title)

        // Reviewable > 0 schedules review nudge with localTime.
        inbox.refresh(
            InboxNotificationState(
                review = InboxReviewSettings(enabled = true, time = "18:00"),
                reviewable = 3L,
                snoozedUntilMs = emptyList()
            )
        )
        val review = center.armedMap[InboxNotificationIds.REVIEW]
        assertEquals("Time to review 3 items", review?.title)
        assertEquals("18:00", review?.localTime)

        // nextFire: today when strictly ahead, tomorrow when equal or behind, null when malformed.
        val now = ZonedDateTime.of(2026, 9, 24, 10, 0, 0, 0, ZoneOffset.UTC)
        assertEquals(
            ZonedDateTime.of(2026, 9, 24, 18, 0, 0, 0, ZoneOffset.UTC),
            InboxNotifications.nextFire("18:00", now)
        )
        assertEquals(
            ZonedDateTime.of(2026, 9, 25, 10, 0, 0, 0, ZoneOffset.UTC),
            InboxNotifications.nextFire("10:00", now)
        )
        assertNull(InboxNotifications.nextFire("not-a-time", now))

        // sendTest posts after 2s.
        assertTrue(inbox.sendTest())
        advanceTimeBy(InboxNotifications.TEST_DELAY_MS + 50L)
        advanceUntilIdle()
        assertEquals(InboxNotificationIds.TEST, center.posted.last().identifier)
    }

    @Suppress("LongMethod")
    @Test
    fun tapRoutingAndStaleActionGuardsPreventRepeatsAndWrongVaultMutations() = runTest {
        val dir = createTempDirectory("notif-taps").toFile()
        try {
            val telemetry = Telemetry(store = TelemetryQueueStore(File(dir, "telemetry")), scope = this)
            val appLinks = AppLinks(telemetry = telemetry, log = silentLog)
            val center = FakeNotificationCenter()

            // Task tap maps to Task destination and cancels repeats.
            for (id in ReminderNotificationIds.allReminderIdentifiers("rem-1")) {
                center.armedMap[id] =
                    ArmedNotification(
                        id,
                        NotificationChannelId.REMINDERS,
                        "Task",
                        "Task reminder",
                        fixedInstant.toEpochMilli() + 60_000L,
                        NotificationTap.Reminder("rem-1", "task", "task-1", "v1"),
                        NotificationCategory.REMINDER
                    )
            }
            NotificationResponseRouter.handleTap(
                tap = NotificationTap.Reminder("rem-1", "task", "task-1", "v1"),
                scheduler = null,
                center = center,
                appLinks = appLinks
            )
            assertEquals(AppLink(AppLink.Destination.Task("task-1"), "v1"), appLinks.take())
            assertTrue(center.armedMap.isEmpty())

            // Note / highlight / journal / calendar external_event / inbox taps map to guarded AppLinks.
            assertEquals(
                AppLink(AppLink.Destination.Note("n1"), "v1"),
                NotificationResponseRouter.toAppLink(NotificationTap.Reminder("r", "note", "n1", "v1"))
            )
            assertEquals(
                AppLink(AppLink.Destination.Note("n2"), "v1"),
                NotificationResponseRouter.toAppLink(NotificationTap.Reminder("r", "highlight", "n2", "v1"))
            )
            assertEquals(
                AppLink(AppLink.Destination.JournalDay("2026-09-24"), "v1"),
                NotificationResponseRouter.toAppLink(NotificationTap.Reminder("r", "journal", "2026-09-24", "v1"))
            )
            assertEquals(
                AppLink(AppLink.Destination.Calendar("2026-09-24", "external_event:g-1"), "v1"),
                NotificationResponseRouter.toAppLink(
                    NotificationTap.CalendarAlert("external_event:g-1:1:15", "g-1", "2026-09-24", "v1")
                )
            )
            assertEquals(
                AppLink(AppLink.Destination.Inbox, "v1"),
                NotificationResponseRouter.toAppLink(NotificationTap.Inbox("v1"))
            )

            // Action guard: wrong vault or completed target cancels alarms but never mutates store.
            var dismissed = 0
            var snoozed = 0
            var actionable = true
            val store =
                object : ReminderActionStore {
                    override val vaultId: String = "v1"

                    override fun now(): Instant = fixedInstant

                    override suspend fun isReminderActionable(reminderId: String): Boolean = actionable

                    override suspend fun dismissReminder(reminderId: String): Boolean {
                        dismissed += 1
                        return true
                    }

                    override suspend fun snoozeReminder(reminderId: String, untilIso: String): Boolean {
                        snoozed += 1
                        return true
                    }
                }

            // Wrong vault -> no mutation.
            NotificationResponseRouter.handleAction(
                action = AndroidNotificationCenter.ACTION_DISMISS,
                tap = NotificationTap.Reminder("rem-2", "task", "t2", "v-other"),
                store = store,
                scheduler = null,
                center = center
            )
            assertEquals(0, dismissed)

            // Stale (completed/gone) target -> no snooze.
            actionable = false
            NotificationResponseRouter.handleAction(
                action = AndroidNotificationCenter.ACTION_SNOOZE_REMINDER,
                tap = NotificationTap.Reminder("rem-2", "task", "t2", "v1"),
                store = store,
                scheduler = null,
                center = center
            )
            assertEquals(0, snoozed)

            // Live target on matching vault -> snoozes +15m and dismisses cleanly.
            actionable = true
            NotificationResponseRouter.handleAction(
                action = AndroidNotificationCenter.ACTION_SNOOZE_REMINDER,
                tap = NotificationTap.Reminder("rem-2", "task", "t2", "v1"),
                store = store,
                scheduler = null,
                center = center
            )
            assertEquals(1, snoozed)

            // Calendar snooze guards past event end and wrong vault.
            val startMs = fixedInstant.toEpochMilli() + 600_000L
            val calAlert =
                UpcomingCalendarAlert(
                    alertId = "event:e1:$startMs:15",
                    sourceType = "event",
                    eventId = "e1",
                    title = "Standup",
                    startAt = ReminderPresets.iso(Instant.ofEpochMilli(startMs)),
                    startAtMs = startMs,
                    endAtMs = startMs + 1_800_000L,
                    fireAtMs = fixedInstant.toEpochMilli() - 60_000L,
                    isAllDay = false,
                    minutesBefore = 15u
                )
            val scheduler =
                ReminderScheduler(
                    due = { emptyList() },
                    center = center,
                    access = FakeNotificationAccess(ReminderAuthorization.ALLOWED),
                    tasksOn = { false },
                    clock = fixedClock,
                    scope = this,
                    vaultId = "v1",
                    zoneProvider = { ZoneOffset.UTC },
                    log = silentLog
                )
            scheduler.attachCalendar(
                object : CalendarAlertSource {
                    override val vaultId: String = "v1"

                    override fun isEnabled(): Boolean = true

                    override suspend fun activeAlerts(nowMs: Long, horizonMs: Long): List<UpcomingCalendarAlert> =
                        listOf(calAlert)
                }
            )
            scheduler.snoozeCalendarAlert(
                NotificationTap.CalendarAlert(calAlert.alertId, "e1", "2026-09-24", "v1"),
                minutes = 5
            )
            assertTrue(ReminderNotificationIds.calendarSnoozeIdentifier(calAlert.alertId) in center.armedMap)
        } finally {
            dir.deleteRecursively()
        }
    }
}
