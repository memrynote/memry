@file:Suppress("MatchingDeclarationName")

package com.memrynote.app.features.tasks.store

import com.memrynote.app.R
import com.memrynote.app.core.UiText
import com.memrynote.app.features.reminders.ReminderPresets
import com.memrynote.core.ReminderItem
import com.memrynote.core.TasksInterface
import java.time.Instant
import kotlinx.serialization.Serializable

@Serializable
data class DraftReminder(val at: Long, val preset: String? = null, val note: String? = null) {
    val instant: Instant get() = Instant.ofEpochMilli(at)
}

suspend fun TasksStore.activeReminders(id: String): List<ReminderItem>? = read { tasks ->
    tasks.taskReminders(id, true).sortedBy { ReminderPresets.instant(it.snoozedUntil ?: it.remindAt) }
}

suspend fun TasksStore.addReminder(id: String, draft: DraftReminder, composing: Boolean = false): Boolean {
    val added = run {
        it.addTaskReminder(id, ReminderPresets.iso(draft.instant), null, draft.note?.trim()?.ifEmpty { null })
    } ?: return false
    telemetry?.reminderCreated(draft.preset)
    if (!composing) showPlainToast(UiText.Resource(R.string.tasks_reminder_set))
    scheduler?.forget(added)
    scheduler?.requestPermissionIfNeeded()
    scheduler?.scheduleRefill()
    return true
}

suspend fun TasksStore.rescheduleReminder(id: String, at: Instant) =
    changeReminder(id, R.string.tasks_reminder_updated) { it.updateReminder(id, ReminderPresets.iso(at), null) }

suspend fun TasksStore.snoozeReminder(id: String, until: Instant) =
    changeReminder(id, R.string.tasks_reminder_snoozed) { it.snoozeReminder(id, ReminderPresets.iso(until)) }

suspend fun TasksStore.dismissReminder(id: String) =
    changeReminder(id, R.string.tasks_reminder_dismissed) { it.dismissReminder(id) }

suspend fun TasksStore.deleteReminder(id: String) =
    changeReminder(id, R.string.tasks_reminder_deleted) { it.deleteReminder(id) }

private suspend fun TasksStore.changeReminder(id: String, message: Int, write: (TasksInterface) -> Unit) {
    run(write) ?: return
    if (message == R.string.tasks_reminder_deleted) telemetry?.reminderDeleted()
    showPlainToast(UiText.Resource(message))
    scheduler?.forget(id)
    scheduler?.scheduleRefill()
}
