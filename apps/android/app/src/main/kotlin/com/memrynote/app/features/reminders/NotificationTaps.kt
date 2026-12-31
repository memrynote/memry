package com.memrynote.app.features.reminders

import com.memrynote.app.app.links.AppLink
import com.memrynote.app.app.links.AppLinks
import com.memrynote.app.app.shell.ShellNavigator
import com.memrynote.app.app.shell.VaultTab
import com.memrynote.app.seams.AndroidNotificationCenter
import com.memrynote.app.seams.ArmedNotification
import com.memrynote.app.seams.LocalNotificationCenter
import com.memrynote.app.seams.NotificationAccessChecking
import com.memrynote.app.seams.NotificationCategory
import com.memrynote.app.seams.NotificationChannelId
import com.memrynote.app.seams.NotificationTap
import com.memrynote.app.seams.ReminderAuthorization
import java.time.Instant

interface ReminderActionStore {
    val vaultId: String

    fun now(): Instant

    suspend fun isReminderActionable(reminderId: String): Boolean?

    suspend fun dismissReminder(reminderId: String): Boolean

    suspend fun snoozeReminder(reminderId: String, untilIso: String): Boolean
}

object NotificationResponseRouter {
    private const val REMINDER_SNOOZE_SECONDS = 15L * 60L
    private const val CALENDAR_SNOOZE_MINUTES = 5
    private const val CALENDAR_SNOOZE_MS = CALENDAR_SNOOZE_MINUTES * 60_000L

    fun toAppLink(tap: NotificationTap): AppLink? = when (tap) {
        is NotificationTap.Reminder -> reminderAppLink(tap)

        is NotificationTap.CalendarAlert ->
            AppLink(
                destination =
                    AppLink.Destination.Calendar(
                        date = tap.dayKey.takeIf { it.isNotEmpty() && AppLink.isValidDateKey(it) },
                        event = tap.routeEventId
                    ),
                vaultId = tap.vaultId
            )

        is NotificationTap.Inbox ->
            AppLink(destination = AppLink.Destination.Inbox, vaultId = tap.vaultId)
    }

    suspend fun handleTap(
        tap: NotificationTap,
        scheduler: ReminderScheduler?,
        center: LocalNotificationCenter,
        appLinks: AppLinks
    ) {
        when (tap) {
            is NotificationTap.Reminder -> {
                if (tap.reminderId == ReminderScheduler.TEST_REMINDER_ID) return
                if (tap.reminderId.isNotEmpty()) {
                    if (scheduler != null) {
                        scheduler.forget(tap.reminderId)
                    } else {
                        val ids = ReminderNotificationIds.allReminderIdentifiers(tap.reminderId)
                        center.cancel(ids)
                        center.removeDelivered(ids)
                    }
                }
            }

            is NotificationTap.CalendarAlert -> {
                if (scheduler != null) {
                    scheduler.forgetCalendarAlert(tap.alertId)
                } else {
                    val ids = ReminderNotificationIds.allCalendarIdentifiers(tap.alertId)
                    center.cancel(ids)
                    center.removeDelivered(ids)
                }
            }

            is NotificationTap.Inbox -> Unit
        }
        toAppLink(tap)?.let(appLinks::request)
    }

    suspend fun handleAction(
        action: String,
        tap: NotificationTap,
        store: ReminderActionStore?,
        scheduler: ReminderScheduler?,
        center: LocalNotificationCenter
    ) {
        when (tap) {
            is NotificationTap.Reminder -> handleReminderAction(action, tap, store, scheduler, center)
            is NotificationTap.CalendarAlert -> handleCalendarAction(action, tap, scheduler, center)
            is NotificationTap.Inbox -> Unit
        }
    }

    suspend fun applyReminderAction(
        action: String,
        tap: NotificationTap.Reminder,
        store: ReminderActionStore?,
        center: LocalNotificationCenter,
        requestedAt: Instant? = null
    ): Boolean? {
        if (tap.reminderId == ReminderScheduler.TEST_REMINDER_ID || tap.reminderId.isEmpty()) return false
        val ids = ReminderNotificationIds.allReminderIdentifiers(tap.reminderId)
        center.cancel(ids)
        center.removeDelivered(ids)
        val activeStore = store?.takeIf { tap.vaultId == null || tap.vaultId == it.vaultId }
        return when (activeStore?.isReminderActionable(tap.reminderId)) {
            null -> if (activeStore == null) false else null

            false -> false

            true -> when (action) {
                AndroidNotificationCenter.ACTION_DISMISS -> activeStore.dismissReminder(tap.reminderId).takeIf { it }

                AndroidNotificationCenter.ACTION_SNOOZE_REMINDER -> {
                    val until = (requestedAt ?: activeStore.now()).plusSeconds(REMINDER_SNOOZE_SECONDS)
                    activeStore.snoozeReminder(tap.reminderId, ReminderPresets.iso(until)).takeIf { it }
                }

                else -> false
            }
        }
    }

    suspend fun snoozeCalendarCold(
        tap: NotificationTap.CalendarAlert,
        source: ArmedNotification?,
        center: LocalNotificationCenter,
        access: NotificationAccessChecking,
        nowMs: Long
    ): Boolean {
        val ids = ReminderNotificationIds.allCalendarIdentifiers(tap.alertId)
        center.cancel(ids)
        center.removeDelivered(ids)
        val fireAtMs = nowMs + CALENDAR_SNOOZE_MS
        val endAtMs = tap.endAtMs
        val canSnooze =
            source != null &&
                access.status() == ReminderAuthorization.ALLOWED &&
                (endAtMs == null || fireAtMs < endAtMs)
        val snoozeId = ReminderNotificationIds.calendarSnoozeIdentifier(tap.alertId)
        val evictions = if (canSnooze) calendarSnoozeEvictions(snoozeId, center.armed()) else null
        return if (source != null && evictions != null) {
            if (evictions.isNotEmpty()) {
                center.cancel(evictions)
            }
            val snoozed =
                ArmedNotification(
                    identifier = snoozeId,
                    channel = NotificationChannelId.REMINDERS,
                    title = source.title,
                    body = source.body,
                    fireAtMs = fireAtMs,
                    tap = tap,
                    category = NotificationCategory.CALENDAR_ALERT
                )
            center.arm(listOf(snoozed), nowMs)
            true
        } else {
            false
        }
    }

    private fun calendarSnoozeEvictions(snoozeId: String, armed: List<ArmedNotification>): List<String>? {
        val managed = armed.filter { ReminderNotificationIds.isManagedIdentifier(it.identifier) }
        val limit =
            NotificationRequestBudget.limit(
                reserving = ReminderSchedulePlan.WINDOW,
                otherRequests = armed.size - managed.size
            )
        val removable =
            managed
                .filter { entry ->
                    entry.identifier != snoozeId &&
                        entry.identifier != ReminderNotificationIds.TEST_IDENTIFIER &&
                        !entry.identifier.endsWith(ReminderNotificationIds.SNOOZE_SUFFIX)
                }
                .sortedWith(compareByDescending<ArmedNotification> { it.fireAtMs }.thenByDescending { it.identifier })
        return NotificationRequestBudget.evictions(
            identifier = snoozeId,
            pending = managed.map { it.identifier },
            limit = limit,
            candidates = removable.map { it.identifier }
        )
    }

    private suspend fun handleReminderAction(
        action: String,
        tap: NotificationTap.Reminder,
        store: ReminderActionStore?,
        scheduler: ReminderScheduler?,
        center: LocalNotificationCenter
    ) {
        if (applyReminderAction(action, tap, store, center) == true) {
            scheduler?.scheduleRefill()
        }
    }

    private suspend fun handleCalendarAction(
        action: String,
        tap: NotificationTap.CalendarAlert,
        scheduler: ReminderScheduler?,
        center: LocalNotificationCenter
    ) {
        val ids = ReminderNotificationIds.allCalendarIdentifiers(tap.alertId)
        center.cancel(ids)
        center.removeDelivered(ids)
        if (scheduler == null) return
        when (action) {
            AndroidNotificationCenter.ACTION_DISMISS -> scheduler.forgetCalendarAlert(tap.alertId)

            AndroidNotificationCenter.ACTION_SNOOZE_CALENDAR ->
                scheduler.snoozeCalendarAlert(tap, minutes = CALENDAR_SNOOZE_MINUTES)

            else -> Unit
        }
    }

    fun routeNotificationTap(tap: NotificationTap, nav: ShellNavigator) {
        when (tap) {
            is NotificationTap.Reminder -> {
                when (tap.targetType) {
                    "task" -> nav.openTask(tap.targetId)
                    "journal" -> nav.openJournalDay(tap.targetId)
                    "note", "note_date", "highlight" -> nav.openNote(tap.targetId)
                    else -> nav.select(VaultTab.NOTES)
                }
            }

            is NotificationTap.CalendarAlert -> nav.select(VaultTab.CALENDAR)

            is NotificationTap.Inbox -> nav.select(VaultTab.INBOX)
        }
    }

    private fun reminderAppLink(tap: NotificationTap.Reminder): AppLink? {
        if (tap.reminderId == ReminderScheduler.TEST_REMINDER_ID || tap.targetId.isEmpty()) return null
        val destination: AppLink.Destination =
            when (tap.targetType) {
                "task" -> AppLink.Destination.Task(tap.targetId)

                "journal" ->
                    if (AppLink.isValidDateKey(tap.targetId)) {
                        AppLink.Destination.JournalDay(tap.targetId)
                    } else {
                        AppLink.Destination.Notes
                    }

                "note", "note_date", "highlight" -> AppLink.Destination.Note(tap.targetId)

                else -> AppLink.Destination.Notes
            }
        return AppLink(destination = destination, vaultId = tap.vaultId)
    }
}
