package com.memrynote.app.features.reminders

import android.content.Context
import com.memrynote.app.R
import com.memrynote.app.seams.ArmedNotification
import com.memrynote.app.seams.NotificationCategory
import com.memrynote.app.seams.NotificationChannelId
import com.memrynote.app.seams.NotificationTap
import com.memrynote.core.UpcomingCalendarAlert
import java.time.Instant
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.util.Locale
import kotlin.math.abs
import kotlin.math.ceil
import kotlin.math.roundToInt

@Suppress("TooManyFunctions")
interface ReminderNotificationStrings {
    val defaultTitle: String
    val journalTitle: String
    val testTitle: String
    val testBody: String
    val calendarFallbackTitle: String
    val calendarStartingNow: String
    val calendarInProgress: String
    val calendarAllDayToday: String
    val calendarAllDayUpcoming: String
    val inboxReviewBody: String
    val inboxTestTitle: String
    val inboxTestBody: String

    fun journalBody(longDate: String): String

    fun due(label: String): String

    fun dueDateTime(day: String, hour: String): String

    fun contextJoin(first: String, second: String): String

    fun bodyForTargetType(targetType: String): String

    fun calendarStartsInMinutes(minutes: Int): String

    fun calendarStartsInHours(hours: Int): String

    fun calendarStartsInDays(days: Int): String

    fun inboxReviewTitle(count: Int): String

    fun inboxSnoozeTitle(count: Int): String

    fun inboxSnoozeBody(count: Int): String
}

@Suppress("TooManyFunctions")
class AndroidReminderNotificationStrings(private val context: Context) : ReminderNotificationStrings {
    override val defaultTitle: String
        get() = context.getString(R.string.reminders_notification_default)

    override val journalTitle: String
        get() = context.getString(R.string.reminders_notification_journal_title)

    override val testTitle: String
        get() = context.getString(R.string.reminders_notification_test_title)

    override val testBody: String
        get() = context.getString(R.string.reminders_notification_test_body)

    override val calendarFallbackTitle: String
        get() = context.getString(R.string.reminders_calendar_fallback_title)

    override val calendarStartingNow: String
        get() = context.getString(R.string.reminders_calendar_starting_now)

    override val calendarInProgress: String
        get() = context.getString(R.string.reminders_calendar_in_progress)

    override val calendarAllDayToday: String
        get() = context.getString(R.string.reminders_calendar_all_day_today)

    override val calendarAllDayUpcoming: String
        get() = context.getString(R.string.reminders_calendar_all_day_upcoming)

    override val inboxReviewBody: String
        get() = context.getString(R.string.reminders_inbox_review_body)

    override val inboxTestTitle: String
        get() = context.getString(R.string.reminders_inbox_test_title)

    override val inboxTestBody: String
        get() = context.getString(R.string.reminders_inbox_test_body)

    override fun journalBody(longDate: String): String =
        context.getString(R.string.reminders_notification_journal_body, longDate)

    override fun due(label: String): String = context.getString(R.string.reminders_notification_due, label)

    override fun dueDateTime(day: String, hour: String): String =
        context.getString(R.string.reminders_notification_due_date_time, day, hour)

    override fun contextJoin(first: String, second: String): String =
        context.getString(R.string.reminders_notification_context_join, first, second)

    override fun bodyForTargetType(targetType: String): String = when (targetType) {
        "task" -> context.getString(R.string.reminders_notification_body_task)
        "note" -> context.getString(R.string.reminders_notification_body_note)
        "journal" -> context.getString(R.string.reminders_notification_body_journal)
        "highlight" -> context.getString(R.string.reminders_notification_body_highlight)
        else -> context.getString(R.string.reminders_notification_body_default)
    }

    override fun calendarStartsInMinutes(minutes: Int): String =
        context.getString(R.string.reminders_calendar_starts_in_minutes, minutes)

    override fun calendarStartsInHours(hours: Int): String =
        context.resources.getQuantityString(R.plurals.reminders_calendar_starts_in_hours, hours, hours)

    override fun calendarStartsInDays(days: Int): String =
        context.resources.getQuantityString(R.plurals.reminders_calendar_starts_in_days, days, days)

    override fun inboxReviewTitle(count: Int): String =
        context.resources.getQuantityString(R.plurals.reminders_inbox_review_title, count, count)

    override fun inboxSnoozeTitle(count: Int): String =
        context.resources.getQuantityString(R.plurals.reminders_inbox_snooze_title, count, count)

    override fun inboxSnoozeBody(count: Int): String =
        context.resources.getQuantityString(R.plurals.reminders_inbox_snooze_body, count)
}

@Suppress("TooManyFunctions")
object EnglishReminderNotificationStrings : ReminderNotificationStrings {
    override val defaultTitle: String = "Reminder"
    override val journalTitle: String = "Journal reminder"
    override val testTitle: String = "Test reminder"
    override val testBody: String = "This is how your Memry reminder notifications will appear."
    override val calendarFallbackTitle: String = "Calendar"
    override val calendarStartingNow: String = "Starting now"
    override val calendarInProgress: String = "In progress"
    override val calendarAllDayToday: String = "All day today"
    override val calendarAllDayUpcoming: String = "All-day event"
    override val inboxReviewBody: String = "Process today’s captures in one calm pass."
    override val inboxTestTitle: String = "Time to review your inbox"
    override val inboxTestBody: String = "This is a test — your daily review reminders will look like this."

    override fun journalBody(longDate: String): String = "Revisit $longDate"

    override fun due(label: String): String = "Due $label"

    override fun dueDateTime(day: String, hour: String): String = "$day, $hour"

    override fun contextJoin(first: String, second: String): String = "$first · $second"

    override fun bodyForTargetType(targetType: String): String = when (targetType) {
        "task" -> "Task reminder"
        "note" -> "Note reminder"
        "journal" -> "Journal reminder"
        "highlight" -> "Highlight reminder"
        else -> "Reminder due"
    }

    override fun calendarStartsInMinutes(minutes: Int): String = "Starts in $minutes min"

    override fun calendarStartsInHours(hours: Int): String =
        if (hours == 1) "Starts in 1 hour" else "Starts in $hours hours"

    override fun calendarStartsInDays(days: Int): String = if (days == 1) "Starts in 1 day" else "Starts in $days days"

    override fun inboxReviewTitle(count: Int): String =
        if (count == 1) "Time to review 1 item" else "Time to review $count items"

    override fun inboxSnoozeTitle(count: Int): String = if (count == 1) "1 snoozed item" else "$count snoozed items"

    override fun inboxSnoozeBody(count: Int): String =
        if (count == 1) "Your snoozed item is ready for review" else "Your snoozed items are ready"
}

object CalendarAlertFormat {
    private const val MILLIS_PER_MINUTE = 60_000.0
    private const val MINUTES_PER_HOUR = 60
    private const val MINUTES_PER_DAY = 1_440
    private const val MINUTE_MS = 60_000L
    private val DAY_KEY_FORMATTER: DateTimeFormatter = DateTimeFormatter.ofPattern("yyyy-MM-dd", Locale.ROOT)

    fun body(isAllDay: Boolean, startAtMs: Long, fireAtMs: Long, strings: ReminderNotificationStrings): String {
        val diffMs = startAtMs - fireAtMs
        return if (isAllDay) {
            formatAllDay(diffMs, strings)
        } else {
            formatTimed(diffMs, strings)
        }
    }

    @Suppress("LongParameterList")
    fun notification(
        alert: UpcomingCalendarAlert,
        fireAtMs: Long,
        vaultId: String?,
        strings: ReminderNotificationStrings,
        zone: ZoneId = ZoneId.systemDefault(),
        followUpIndex: Int? = null,
        snoozed: Boolean = false
    ): ArmedNotification {
        val baseId = ReminderNotificationIds.calendarIdentifier(alert.alertId)
        val identifier =
            when {
                snoozed -> ReminderNotificationIds.calendarSnoozeIdentifier(alert.alertId)
                followUpIndex != null -> ReminderNotificationIds.followUpIdentifier(baseId, followUpIndex)
                else -> baseId
            }
        val dayKey = DAY_KEY_FORMATTER.format(Instant.ofEpochMilli(alert.startAtMs).atZone(zone).toLocalDate())
        val title = alert.title.trim().ifEmpty { strings.calendarFallbackTitle }
        return ArmedNotification(
            identifier = identifier,
            channel = NotificationChannelId.REMINDERS,
            title = title,
            body = body(alert.isAllDay, alert.startAtMs, fireAtMs, strings),
            fireAtMs = fireAtMs,
            tap =
                NotificationTap.CalendarAlert(
                    alertId = alert.alertId,
                    eventId = alert.eventId,
                    dayKey = dayKey,
                    vaultId = vaultId,
                    endAtMs = alert.endAtMs
                ),
            category = NotificationCategory.CALENDAR_ALERT
        )
    }

    private fun formatAllDay(diffMs: Long, strings: ReminderNotificationStrings): String {
        if (diffMs <= 0L) return strings.calendarAllDayToday
        val remainingMinutes = ceil(diffMs / MILLIS_PER_MINUTE).toInt()
        return when {
            remainingMinutes >= MINUTES_PER_DAY ->
                strings.calendarStartsInDays(maxOf(1, (remainingMinutes / MINUTES_PER_DAY.toDouble()).roundToInt()))

            remainingMinutes >= MINUTES_PER_HOUR ->
                strings.calendarStartsInHours(maxOf(1, (remainingMinutes / MINUTES_PER_HOUR.toDouble()).roundToInt()))

            else -> strings.calendarAllDayUpcoming
        }
    }

    private fun formatTimed(diffMs: Long, strings: ReminderNotificationStrings): String {
        if (diffMs <= 0L) {
            return if (abs(diffMs) < MINUTE_MS) strings.calendarStartingNow else strings.calendarInProgress
        }
        val remainingMinutes = ceil(diffMs / MILLIS_PER_MINUTE).toInt()
        return when {
            remainingMinutes >= MINUTES_PER_DAY && remainingMinutes % MINUTES_PER_DAY == 0 ->
                strings.calendarStartsInDays(remainingMinutes / MINUTES_PER_DAY)

            remainingMinutes >= MINUTES_PER_HOUR && remainingMinutes % MINUTES_PER_HOUR == 0 ->
                strings.calendarStartsInHours(remainingMinutes / MINUTES_PER_HOUR)

            else -> strings.calendarStartsInMinutes(maxOf(1, remainingMinutes))
        }
    }
}
