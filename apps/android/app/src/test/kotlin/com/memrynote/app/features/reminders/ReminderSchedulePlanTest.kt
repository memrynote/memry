package com.memrynote.app.features.reminders

import com.memrynote.app.seams.NotificationCategory
import com.memrynote.app.seams.NotificationTap
import com.memrynote.core.DueReminderItem
import com.memrynote.core.ReminderItem
import com.memrynote.core.UpcomingCalendarAlert
import java.time.Instant
import java.time.ZoneOffset
import java.util.Locale
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class ReminderSchedulePlanTest {
    private val nowMs = 1_790_000_000_000L

    private fun dueReminder(
        id: String,
        targetType: String = "task",
        targetId: String = "task-1",
        fireAtMs: Long = nowMs + 60_000L,
        reminderTitle: String? = null,
        reminderNote: String? = "SECRET PRIVATE REMINDER NOTE",
        targetTitle: String? = "Task $id",
        targetExists: Boolean = true,
        targetCompleted: Boolean = false,
        targetDueDate: String? = null,
        targetDueTime: String? = null,
        targetProject: String? = null
    ): DueReminderItem = DueReminderItem(
        reminder =
            ReminderItem(
                id = id,
                targetType = targetType,
                targetId = targetId,
                remindAt = ReminderPresets.iso(Instant.ofEpochMilli(fireAtMs)),
                title = reminderTitle,
                note = reminderNote,
                status = "pending",
                snoozedUntil = null
            ),
        fireAt = ReminderPresets.iso(Instant.ofEpochMilli(fireAtMs)),
        fireAtMs = fireAtMs,
        targetTitle = targetTitle,
        targetExists = targetExists,
        targetCompleted = targetCompleted,
        targetDueDate = targetDueDate,
        targetDueTime = targetDueTime,
        targetProject = targetProject
    )

    private fun calendarAlert(
        id: String,
        title: String = "Design review",
        startAtMs: Long,
        durationMinutes: Int = 30,
        minutesBefore: UInt = 15u,
        isAllDay: Boolean = false,
        sourceType: String = "event"
    ): UpcomingCalendarAlert {
        val endMs = startAtMs + durationMinutes * 60_000L
        val fireMs = startAtMs - minutesBefore.toLong() * 60_000L
        return UpcomingCalendarAlert(
            alertId = "$sourceType:$id:$startAtMs:$minutesBefore",
            sourceType = sourceType,
            eventId = id,
            title = title,
            startAt = ReminderPresets.iso(Instant.ofEpochMilli(startAtMs)),
            startAtMs = startAtMs,
            endAtMs = endMs,
            fireAtMs = fireMs,
            isAllDay = isAllDay,
            minutesBefore = minutesBefore
        )
    }

    @Test
    fun keepsNearestSixtyEligibleRemindersAndCountsBeyondWindow() {
        val items =
            (0 until 70).map { idx ->
                dueReminder(id = "rem_$idx", fireAtMs = nowMs + (idx + 1) * 60_000L, targetTitle = "Task $idx")
            } +
                listOf(
                    dueReminder(id = "past", fireAtMs = nowMs - 60_000L),
                    dueReminder(id = "missing", fireAtMs = nowMs + 1_000L, targetExists = false),
                    dueReminder(id = "done", fireAtMs = nowMs + 1_000L, targetCompleted = true)
                )

        val plan = ReminderSchedulePlan.make(due = items, nowMs = nowMs, locale = Locale.US, zone = ZoneOffset.UTC)

        assertEquals(ReminderSchedulePlan.WINDOW, plan.notifications.size)
        assertEquals("memry.reminder.rem_0", plan.notifications.first().identifier)
        assertEquals("memry.reminder.rem_59", plan.notifications.last().identifier)
        assertEquals(10, plan.beyondWindow)
        assertEquals("Task 0", plan.notifications.first().title)
        assertEquals(NotificationCategory.REMINDER, plan.notifications.first().category)
    }

    @Test
    fun repeatFollowUpsFillRemainingSlotsWithoutStarvingPrimaries() {
        val fiftyFive =
            (0 until 55).map { idx ->
                dueReminder(id = "rem-$idx", fireAtMs = nowMs + (idx + 1) * 300_000L)
            }
        val partial =
            ReminderSchedulePlan.make(
                due = fiftyFive,
                nowMs = nowMs,
                repeatIntervalMinutes = 10,
                locale = Locale.US,
                zone = ZoneOffset.UTC
            )
        val isFollowUp = { id: String -> id.endsWith(".r1") || id.endsWith(".r2") || id.endsWith(".r3") }
        assertEquals(60, partial.notifications.size)
        assertEquals(0, partial.beyondWindow)
        assertEquals(55, partial.notifications.count { !isFollowUp(it.identifier) })
        assertEquals(5, partial.notifications.count { isFollowUp(it.identifier) })

        val sixtyFive = (0 until 65).map { idx -> dueReminder(id = "s$idx", fireAtMs = nowMs + (idx + 1) * 300_000L) }
        val saturated =
            ReminderSchedulePlan.make(
                due = sixtyFive,
                nowMs = nowMs,
                repeatIntervalMinutes = 10,
                locale = Locale.US,
                zone = ZoneOffset.UTC
            )
        assertEquals(60, saturated.notifications.size)
        assertEquals(5, saturated.beyondWindow)
        assertTrue(saturated.notifications.none { isFollowUp(it.identifier) })
    }

    @Test
    fun calendarFollowUpsStopAtEventEndAndActiveRepeatsOnlyRetainPending() {
        // Event starts in 20m, ends at +30m, fires at +15m. Repeat 10m -> r1 at +25m kept, r2 at +35m dropped.
        val alert =
            calendarAlert(
                id = "short",
                startAtMs = nowMs + 20 * 60_000L,
                durationMinutes = 10,
                minutesBefore = 5u
            )
        val plan =
            ReminderSchedulePlan.make(
                due = emptyList(),
                calendarAlerts = listOf(alert),
                vaultId = "v1",
                nowMs = nowMs,
                repeatIntervalMinutes = 10,
                locale = Locale.US,
                zone = ZoneOffset.UTC
            )
        val base = ReminderNotificationIds.calendarIdentifier(alert.alertId)
        assertEquals(listOf(base, "$base.r1"), plan.notifications.map { it.identifier })

        // Active reminder whose primary fired 2m ago: only r2 is still pending -> r1 (cleared) must not be recreated.
        val fired = dueReminder(id = "fired", fireAtMs = nowMs - 2 * 60_000L)
        val firedBase = ReminderNotificationIds.reminderIdentifier("fired")
        val retained =
            ReminderSchedulePlan.make(
                due = listOf(fired),
                nowMs = nowMs,
                repeatIntervalMinutes = 10,
                pending = setOf("$firedBase.r2"),
                locale = Locale.US,
                zone = ZoneOffset.UTC
            )
        assertEquals(listOf("$firedBase.r2"), retained.notifications.map { it.identifier })
    }

    @Suppress("LongMethod")
    @Test
    fun notificationBodiesKeepDueAndProjectContextWhileNeverLeakingPrivateNotes() {
        val task =
            dueReminder(
                id = "t1",
                reminderTitle = "Heads up",
                reminderNote = "SUPER SECRET NOTE BODY",
                targetTitle = "Pay rent",
                targetDueDate = "2026-12-08",
                targetDueTime = "14:00",
                targetProject = "Home"
            )
        val journal =
            dueReminder(
                id = "j1",
                targetType = "journal",
                targetId = "2026-09-24",
                reminderTitle = "Private journal title",
                reminderNote = "Private journal entry text",
                targetTitle = "2026-09-24"
            )
        val note =
            dueReminder(
                id = "n1",
                targetType = "note",
                targetId = "note-1",
                reminderTitle = null,
                reminderNote = "Private note excerpt",
                targetTitle = "Quarterly plan"
            )
        val highlight =
            dueReminder(
                id = "h1",
                targetType = "highlight",
                targetId = "note-2",
                reminderNote = "Private highlight quote",
                targetTitle = "Book notes"
            )
        val unknown =
            dueReminder(
                id = "u1",
                targetType = "other",
                targetId = "x",
                reminderNote = "Private other text",
                targetTitle = null
            )

        val plan =
            ReminderSchedulePlan.make(
                due = listOf(task, journal, note, highlight, unknown),
                vaultId = "v1",
                nowMs = nowMs,
                locale = Locale.US,
                zone = ZoneOffset.UTC
            )
        val byId = plan.notifications.associateBy { (it.tap as NotificationTap.Reminder).reminderId }

        assertEquals("Pay rent", byId["t1"]?.title)
        assertEquals("Due Tue, Dec 8, 2:00 PM · Home", byId["t1"]?.body)
        assertFalse(byId["t1"]!!.body.contains("Heads up"))
        assertFalse(byId["t1"]!!.body.contains("SECRET"))

        assertEquals("Journal reminder", byId["j1"]?.title)
        assertEquals("Revisit Thursday, September 24", byId["j1"]?.body)
        assertFalse(byId["j1"]!!.body.contains("Private"))

        assertEquals("Quarterly plan", byId["n1"]?.title)
        assertEquals("Note reminder", byId["n1"]?.body)

        assertEquals("Book notes", byId["h1"]?.title)
        assertEquals("Highlight reminder", byId["h1"]?.body)

        assertEquals("Reminder", byId["u1"]?.title)
        assertEquals("Reminder due", byId["u1"]?.body)

        for (notification in plan.notifications) {
            assertFalse(notification.body.contains("Private"))
            assertFalse(notification.body.contains("SECRET"))
        }
    }

    @Test
    fun dueLabelAndCalendarAlertFormattingMatchExpectedStrings() {
        assertEquals("Tue, Dec 8", ReminderSchedulePlan.dueLabel("2026-12-08", null, locale = Locale.US))
        assertEquals("Tue, Dec 8, 2:00 PM", ReminderSchedulePlan.dueLabel("2026-12-08", "14:00", locale = Locale.US))
        assertEquals(
            "Tue, Dec 8, 14:00",
            ReminderSchedulePlan.dueLabel("2026-12-08", "14:00", locale = Locale.US, is24Hour = true)
        )
        assertNull(ReminderSchedulePlan.dueLabel("not-a-date", null, locale = Locale.US))

        val startMs = 1_790_000_000_000L
        assertEquals(
            "Starting now",
            CalendarAlertFormat.body(false, startMs, startMs, EnglishReminderNotificationStrings)
        )
        assertEquals(
            "In progress",
            CalendarAlertFormat.body(false, startMs, startMs + 120_000L, EnglishReminderNotificationStrings)
        )
        assertEquals(
            "Starts in 15 min",
            CalendarAlertFormat.body(false, startMs, startMs - 15 * 60_000L, EnglishReminderNotificationStrings)
        )
        assertEquals(
            "Starts in 1 hour",
            CalendarAlertFormat.body(false, startMs, startMs - 60 * 60_000L, EnglishReminderNotificationStrings)
        )
        assertEquals(
            "Starts in 2 days",
            CalendarAlertFormat.body(false, startMs, startMs - 2 * 1440 * 60_000L, EnglishReminderNotificationStrings)
        )
        assertEquals(
            "All day today",
            CalendarAlertFormat.body(true, startMs, startMs, EnglishReminderNotificationStrings)
        )
    }
}
