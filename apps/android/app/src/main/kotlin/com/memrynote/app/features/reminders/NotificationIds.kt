package com.memrynote.app.features.reminders

object NotificationRequestBudget {
    const val TOTAL = 64
    const val INBOX = 4
    const val REMINDERS = TOTAL - INBOX

    fun limit(reserving: Int, otherRequests: Int): Int = minOf(reserving, maxOf(0, TOTAL - otherRequests))

    fun evictions(identifier: String, pending: List<String>, limit: Int, candidates: List<String>): List<String>? {
        val needed = maxOf(0, pending.size + (if (identifier in pending) 0 else 1) - limit)
        if (candidates.size < needed) return null
        return candidates.take(needed)
    }
}

object ReminderNotificationIds {
    const val REMINDER_PREFIX = "memry.reminder."
    const val CALENDAR_PREFIX = "memry.cal."
    const val TEST_IDENTIFIER = "memry.reminder.test"
    const val SNOOZE_SUFFIX = ".snooze"
    const val MAX_FOLLOW_UPS = 3
    const val HORIZON_DAYS = 14L
    const val HORIZON_MS = HORIZON_DAYS * 86_400_000L

    fun reminderIdentifier(reminderId: String): String = "$REMINDER_PREFIX$reminderId"

    fun calendarIdentifier(alertId: String): String = "$CALENDAR_PREFIX$alertId"

    fun followUpIdentifier(base: String, index: Int): String = "$base.r$index"

    fun calendarSnoozeIdentifier(alertId: String): String = "${calendarIdentifier(alertId)}$SNOOZE_SUFFIX"

    fun allReminderIdentifiers(reminderId: String): List<String> {
        val base = reminderIdentifier(reminderId)
        return buildList(1 + MAX_FOLLOW_UPS) {
            add(base)
            for (index in 1..MAX_FOLLOW_UPS) {
                add(followUpIdentifier(base, index))
            }
        }
    }

    fun allCalendarIdentifiers(alertId: String): List<String> {
        val base = calendarIdentifier(alertId)
        return buildList(2 + MAX_FOLLOW_UPS) {
            add(base)
            add(calendarSnoozeIdentifier(alertId))
            for (index in 1..MAX_FOLLOW_UPS) {
                add(followUpIdentifier(base, index))
            }
        }
    }

    fun isManagedIdentifier(identifier: String): Boolean =
        identifier.startsWith(REMINDER_PREFIX) || identifier.startsWith(CALENDAR_PREFIX)
}

object InboxNotificationIds {
    const val PREFIX = "memry.inbox."
    const val REVIEW = "${PREFIX}review"
    const val TEST = "${PREFIX}test"
    const val SNOOZE_PREFIX = "${PREFIX}snooze."
    const val SNOOZE_WINDOW = 3

    fun snoozeIdentifier(minute: Long): String = "$SNOOZE_PREFIX$minute"
}
