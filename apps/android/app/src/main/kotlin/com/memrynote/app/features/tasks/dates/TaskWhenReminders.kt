package com.memrynote.app.features.tasks.dates

import android.text.format.DateFormat
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalLocale
import androidx.compose.ui.res.pluralStringResource
import androidx.compose.ui.res.stringResource
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.memrynote.app.R
import com.memrynote.app.design.CascadingMenu
import com.memrynote.app.design.ErrorNotice
import com.memrynote.app.design.MemryIcons
import com.memrynote.app.design.Tokens
import com.memrynote.app.features.reminders.AndroidReminderPresetStrings
import com.memrynote.app.features.reminders.ReminderDateTimeFields
import com.memrynote.app.features.reminders.ReminderLimitNotices
import com.memrynote.app.features.reminders.ReminderOrigin
import com.memrynote.app.features.reminders.ReminderPickerMode
import com.memrynote.app.features.reminders.ReminderPickerSheet
import com.memrynote.app.features.reminders.ReminderPresets
import com.memrynote.app.features.reminders.ReminderTimeFormat
import com.memrynote.app.features.tasks.store.DraftReminder
import com.memrynote.app.features.tasks.store.TasksStore
import com.memrynote.app.features.tasks.store.activeReminders
import com.memrynote.app.features.tasks.store.addReminder
import com.memrynote.app.features.tasks.store.deleteReminder
import com.memrynote.app.features.tasks.store.dismissReminder
import com.memrynote.app.features.tasks.store.rescheduleReminder
import com.memrynote.app.features.tasks.store.snoozeReminder
import com.memrynote.core.ReminderItem
import java.time.Instant
import java.time.ZoneId

@Composable
internal fun activeTaskReminders(store: TasksStore, id: String?): List<ReminderItem> {
    val data by store.data.collectAsStateWithLifecycle()
    var reminders by remember(store, id) { mutableStateOf(emptyList<ReminderItem>()) }
    LaunchedEffect(store, id, data.version) {
        if (id != null) store.activeReminders(id)?.let { reminders = it }
    }
    return reminders
}

@Composable
internal fun reminderText(time: Instant): String {
    val context = LocalContext.current
    return ReminderPresets.text(
        time,
        Instant.now(),
        format = ReminderTimeFormat(LocalLocale.current.platformLocale, DateFormat.is24HourFormat(context)),
        strings = AndroidReminderPresetStrings(context)
    )
}

@Composable
internal fun reminderSummary(items: List<ReminderItem>, draft: DraftReminder?): String {
    val time = items.singleOrNull()?.effectiveTime() ?: draft?.instant
    return when {
        time != null -> reminderText(time)
        items.isEmpty() -> stringResource(R.string.tasks_when_none)
        else -> pluralStringResource(R.plurals.tasks_reminders_count, items.size, items.size)
    }
}

private fun ReminderItem.effectiveTime(): Instant? = ReminderPresets.instant(snoozedUntil ?: remindAt)

@Composable
internal fun TaskReminderPicker(store: TasksStore, id: String, mode: ReminderPickerMode, dismiss: () -> Unit) {
    ReminderPickerSheet(
        mode = mode,
        now = Instant.now(),
        onChoose = { time, note, origin ->
            dismiss()
            store.launchAction {
                when (mode) {
                    ReminderPickerMode.Add -> addReminder(
                        id,
                        DraftReminder(time.toEpochMilli(), (origin as? ReminderOrigin.Preset)?.id, note)
                    )

                    is ReminderPickerMode.Edit -> rescheduleReminder(mode.reminder.id, time)
                }
            }
        },
        onDismiss = dismiss
    )
}

@Composable
internal fun TaskRemindersSection(store: TasksStore, id: String, reminders: List<ReminderItem>) {
    var picker by remember(id) { mutableStateOf<ReminderPickerMode?>(null) }
    val failure by store.failure.collectAsStateWithLifecycle()
    val scheduler = store.scheduler
    val center = store.notificationCenter
    Column(Modifier.verticalScroll(rememberScrollState()).padding(Tokens.Space.screenInline)) {
        failure?.let { ErrorNotice(error = it) }
        for (item in reminders) {
            key(item.id) {
                Row(Modifier.fillMaxWidth()) {
                    Column(Modifier.weight(1f)) {
                        val time = item.effectiveTime()
                        val past = time?.isBefore(Instant.now()) == true
                        Text(
                            time?.let { reminderText(it) } ?: item.remindAt,
                            color = if (past) Tokens.Task.dueOverdue.color else Tokens.Text.primary.color
                        )
                        if (past) Text(stringResource(R.string.tasks_past_due))
                        if (item.status == "snoozed") Text(stringResource(R.string.tasks_snoozed))
                        item.note?.let { Text(it, maxLines = 3, style = Tokens.Typography.caption.style) }
                    }
                    ReminderActions(store, item.id) { picker = ReminderPickerMode.Edit(item) }
                }
            }
        }
        TextButton(onClick = { picker = ReminderPickerMode.Add }) { Text(stringResource(R.string.reminders_set_title)) }
        if (scheduler != null && center != null) ReminderLimitNotices(scheduler, reminders.isNotEmpty(), center)
    }
    picker?.let { TaskReminderPicker(store, id, it) { picker = null } }
}

@Composable
private fun ReminderActions(store: TasksStore, id: String, edit: () -> Unit) {
    var open by rememberSaveable { mutableStateOf(false) }
    val editLabel = stringResource(R.string.reminders_edit_title)
    val snooze = stringResource(R.string.tasks_snooze)
    val dismiss = stringResource(R.string.reminders_note_dismiss)
    val delete = stringResource(R.string.tasks_delete_reminder)
    val presets = ReminderPresets.snooze(Instant.now(), strings = AndroidReminderPresetStrings(LocalContext.current))
    IconButton(onClick = { open = true }) {
        Icon(MemryIcons.moreVert, stringResource(R.string.tasks_reminder_actions))
    }
    CascadingMenu(expanded = open, onDismiss = { open = false }) {
        page("root") {
            item(editLabel, onClick = edit)
            item(snooze, opens = "snooze")
            item(dismiss) {
                store.launchAction { dismissReminder(id) }
            }
            item(delete, destructive = true) {
                store.launchAction { deleteReminder(id) }
            }
        }
        page("snooze", snooze) {
            for (preset in presets) {
                item(preset.label, value = preset.detail) {
                    store.launchAction {
                        snoozeReminder(id, preset.instant)
                    }
                }
            }
        }
    }
}

@Composable
internal fun standardReminderPresets() =
    ReminderPresets.standard(Instant.now(), strings = AndroidReminderPresetStrings(LocalContext.current))

@Composable
internal fun DraftRemindersPage(draft: DraftReminder?, choose: (DraftReminder?) -> Unit) {
    val now = Instant.now()
    val zone = ZoneId.systemDefault()
    val presets = standardReminderPresets()
    var custom by rememberSaveable {
        mutableStateOf(draft?.at ?: ReminderPresets.inDays(1, 9, now.atZone(zone)).toInstant().toEpochMilli())
    }
    Column(Modifier.verticalScroll(rememberScrollState()).padding(Tokens.Space.screenInline)) {
        for (preset in presets) {
            TextButton(onClick = { choose(DraftReminder(preset.instant.toEpochMilli(), preset.id)) }) {
                Text(listOfNotNull(preset.label, preset.detail).joinToString(" · "))
            }
        }
        ReminderDateTimeFields(
            Instant.ofEpochMilli(custom).atZone(zone),
            { custom = it.toInstant().toEpochMilli() },
            now.atZone(zone).toLocalDate()
        )
        TextButton(onClick = { choose(DraftReminder(custom)) }, enabled = custom > now.toEpochMilli()) {
            Text(stringResource(R.string.reminders_set_title))
        }
        TextButton(onClick = { choose(null) }) { Text(stringResource(R.string.tasks_no_reminder)) }
    }
}
