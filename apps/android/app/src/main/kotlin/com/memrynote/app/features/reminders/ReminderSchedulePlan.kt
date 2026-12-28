package com.memrynote.app.features.reminders

import com.memrynote.app.seams.ArmedNotification
import com.memrynote.app.seams.NotificationCategory
import com.memrynote.app.seams.NotificationChannelId
import com.memrynote.app.seams.NotificationTap
import com.memrynote.core.DueReminderItem
import com.memrynote.core.UpcomingCalendarAlert
import java.time.DateTimeException
import java.time.LocalDate
import java.time.LocalDateTime
import java.time.LocalTime
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.util.Locale

data class ReminderSchedulePlan(val notifications: List<ArmedNotification>, val beyondWindow: Int) {
    private data class PlannedPrimary(
        val notification: ArmedNotification,
        val endAtMs: Long?,
        val calendarAlert: UpcomingCalendarAlert?
    )

    companion object {
        const val WINDOW = NotificationRequestBudget.REMINDERS
        private const val MILLIS_PER_MINUTE = 60_000L
        private const val MAX_HOUR = 23
        private const val MAX_MINUTE = 59
        private const val DATE_PARTS = 3
        private const val TIME_PARTS = 2

        @Suppress("LongParameterList")
        fun make(
            due: List<DueReminderItem>,
            calendarAlerts: List<UpcomingCalendarAlert> = emptyList(),
            vaultId: String? = null,
            nowMs: Long,
            repeatIntervalMinutes: Int? = null,
            pending: Set<String> = emptySet(),
            strings: ReminderNotificationStrings = EnglishReminderNotificationStrings,
            locale: Locale = Locale.getDefault(),
            zone: ZoneId = ZoneId.systemDefault(),
            is24Hour: Boolean = false,
            window: Int = WINDOW
        ): ReminderSchedulePlan {
            if (window <= 0) {
                return ReminderSchedulePlan(notifications = emptyList(), beyondWindow = 0)
            }
            val unique = buildUniquePrimaries(due, calendarAlerts, vaultId, nowMs, strings, locale, zone, is24Hour)
            val future = unique.filter { it.notification.fireAtMs > nowMs }
            val selectedPrimaries = future.take(window)
            val beyond = maxOf(0, future.size - window)
            val scheduled = ArrayList<ArmedNotification>(window)
            for (entry in selectedPrimaries) {
                scheduled.add(entry.notification)
            }
            if (repeatIntervalMinutes != null && repeatIntervalMinutes > 0 && scheduled.size < window) {
                val active = unique.filter { it.notification.fireAtMs <= nowMs }
                val followUps =
                    buildFollowUps(
                        entries = selectedPrimaries + active,
                        nowMs = nowMs,
                        intervalMs = repeatIntervalMinutes * MILLIS_PER_MINUTE,
                        pending = pending,
                        vaultId = vaultId,
                        strings = strings,
                        zone = zone
                    )
                scheduled.addAll(followUps.take(window - scheduled.size))
            }
            return ReminderSchedulePlan(notifications = scheduled, beyondWindow = beyond)
        }

        @Suppress("LongParameterList")
        private fun buildUniquePrimaries(
            due: List<DueReminderItem>,
            calendarAlerts: List<UpcomingCalendarAlert>,
            vaultId: String?,
            nowMs: Long,
            strings: ReminderNotificationStrings,
            locale: Locale,
            zone: ZoneId,
            is24Hour: Boolean
        ): List<PlannedPrimary> {
            val primaries = ArrayList<PlannedPrimary>(due.size + calendarAlerts.size)
            for (item in due) {
                if (item.targetExists && !item.targetCompleted) {
                    val (title, body) = text(item, strings, locale, is24Hour)
                    primaries.add(
                        PlannedPrimary(
                            notification =
                                ArmedNotification(
                                    identifier = ReminderNotificationIds.reminderIdentifier(item.reminder.id),
                                    channel = NotificationChannelId.REMINDERS,
                                    title = title,
                                    body = body,
                                    fireAtMs = item.fireAtMs,
                                    tap =
                                        NotificationTap.Reminder(
                                            reminderId = item.reminder.id,
                                            targetType = item.reminder.targetType,
                                            targetId = item.reminder.targetId,
                                            vaultId = vaultId
                                        ),
                                    category = NotificationCategory.REMINDER
                                ),
                            endAtMs = null,
                            calendarAlert = null
                        )
                    )
                }
            }
            for (alert in calendarAlerts) {
                if (alert.endAtMs > nowMs) {
                    primaries.add(
                        PlannedPrimary(
                            notification =
                                CalendarAlertFormat.notification(
                                    alert = alert,
                                    fireAtMs = alert.fireAtMs,
                                    vaultId = vaultId,
                                    strings = strings,
                                    zone = zone
                                ),
                            endAtMs = alert.endAtMs,
                            calendarAlert = alert
                        )
                    )
                }
            }
            primaries.sortWith(
                compareBy<PlannedPrimary> { it.notification.fireAtMs }.thenBy { it.notification.identifier }
            )
            val seen = HashSet<String>(primaries.size)
            return primaries.filter { seen.add(it.notification.identifier) }
        }

        @Suppress("LongParameterList")
        private fun buildFollowUps(
            entries: List<PlannedPrimary>,
            nowMs: Long,
            intervalMs: Long,
            pending: Set<String>,
            vaultId: String?,
            strings: ReminderNotificationStrings,
            zone: ZoneId
        ): List<ArmedNotification> {
            val followUps = ArrayList<ArmedNotification>()
            for (entry in entries) {
                for (index in 1..ReminderNotificationIds.MAX_FOLLOW_UPS) {
                    val repeatFireMs = entry.notification.fireAtMs + intervalMs * index
                    val withinEvent = entry.endAtMs == null || repeatFireMs < entry.endAtMs
                    val id = ReminderNotificationIds.followUpIdentifier(entry.notification.identifier, index)
                    val eligible =
                        withinEvent &&
                            repeatFireMs > nowMs &&
                            (entry.notification.fireAtMs > nowMs || id in pending)
                    if (eligible) {
                        val alert = entry.calendarAlert
                        val followUp =
                            if (alert != null) {
                                CalendarAlertFormat.notification(
                                    alert = alert,
                                    fireAtMs = repeatFireMs,
                                    vaultId = vaultId,
                                    strings = strings,
                                    zone = zone,
                                    followUpIndex = index
                                )
                            } else {
                                entry.notification.copy(identifier = id, fireAtMs = repeatFireMs)
                            }
                        followUps.add(followUp)
                    }
                }
            }
            followUps.sortWith(compareBy<ArmedNotification> { it.fireAtMs }.thenBy { it.identifier })
            return followUps
        }

        internal fun text(
            item: DueReminderItem,
            strings: ReminderNotificationStrings,
            locale: Locale,
            is24Hour: Boolean
        ): Pair<String, String> {
            val journalLongDate =
                if (item.reminder.targetType == "journal") {
                    journalLongDate(item.reminder.targetId, locale)
                } else {
                    null
                }
            return if (journalLongDate != null) {
                strings.journalTitle to strings.journalBody(journalLongDate)
            } else {
                val title =
                    nonEmpty(item.targetTitle)
                        ?: nonEmpty(item.reminder.title)
                        ?: strings.defaultTitle
                val dueText =
                    nonEmpty(item.targetDueDate)?.let { date ->
                        dueLabel(date, nonEmpty(item.targetDueTime), strings, locale, is24Hour)?.let(strings::due)
                    }
                val project = nonEmpty(item.targetProject)
                val body =
                    when {
                        dueText != null && project != null -> strings.contextJoin(dueText, project)
                        dueText != null -> dueText
                        project != null -> project
                        else -> strings.bodyForTargetType(item.reminder.targetType)
                    }
                title to body
            }
        }

        fun dueLabel(
            date: String,
            time: String?,
            strings: ReminderNotificationStrings = EnglishReminderNotificationStrings,
            locale: Locale = Locale.getDefault(),
            is24Hour: Boolean = false
        ): String? {
            val localDate = parseIsoDate(date)
            return if (localDate == null) {
                null
            } else {
                val day = DateTimeFormatter.ofPattern("EEE, MMM d", locale).format(localDate)
                val localTime = parseHourMinute(time)
                if (localTime == null) {
                    day
                } else {
                    val timePattern = if (is24Hour) "HH:mm" else "h:mm a"
                    val hour =
                        DateTimeFormatter.ofPattern(timePattern, locale).format(LocalDateTime.of(localDate, localTime))
                    strings.dueDateTime(day, hour)
                }
            }
        }

        fun journalLongDate(dateKey: String, locale: Locale = Locale.ENGLISH): String? =
            parseIsoDate(dateKey)?.let { DateTimeFormatter.ofPattern("EEEE, MMMM d", locale).format(it) }

        private fun parseIsoDate(raw: String): LocalDate? {
            val parts = raw.split('-')
            val year = if (parts.size == DATE_PARTS) parts[0].toIntOrNull() else null
            val month = if (parts.size == DATE_PARTS) parts[1].toIntOrNull() else null
            val day = if (parts.size == DATE_PARTS) parts[2].toIntOrNull() else null
            return if (year != null && month != null && day != null) {
                try {
                    LocalDate.of(year, month, day)
                } catch (_: DateTimeException) {
                    null
                }
            } else {
                null
            }
        }

        private fun parseHourMinute(raw: String?): LocalTime? {
            val parts = raw?.split(':')?.takeIf { it.size == TIME_PARTS }
            val hour = parts?.get(0)?.toIntOrNull()?.takeIf { it in 0..MAX_HOUR }
            val minute = parts?.get(1)?.toIntOrNull()?.takeIf { it in 0..MAX_MINUTE }
            return if (hour != null && minute != null) {
                LocalTime.of(hour, minute)
            } else {
                null
            }
        }

        private fun nonEmpty(value: String?): String? = value?.takeIf { it.isNotEmpty() }
    }
}
