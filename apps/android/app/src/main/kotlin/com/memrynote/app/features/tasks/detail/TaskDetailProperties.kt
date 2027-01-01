package com.memrynote.app.features.tasks.detail

import android.text.format.DateFormat
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalLocale
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.pluralStringResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import com.memrynote.app.R
import com.memrynote.app.core.resolve
import com.memrynote.app.design.MemryIcons
import com.memrynote.app.design.Tokens
import com.memrynote.app.features.reminders.ReminderPickerMode
import com.memrynote.app.features.tasks.dates.TaskReminderPicker
import com.memrynote.app.features.tasks.dates.TaskWhenActions
import com.memrynote.app.features.tasks.dates.TaskWhenMenuContent
import com.memrynote.app.features.tasks.dates.activeTaskReminders
import com.memrynote.app.features.tasks.store.TaskDueLabel
import com.memrynote.app.features.tasks.store.TaskListRules
import com.memrynote.app.features.tasks.store.TasksStore
import com.memrynote.app.features.tasks.store.addReminder
import com.memrynote.app.features.tasks.store.detailSetDue
import com.memrynote.app.features.tasks.store.detailSetPriority
import com.memrynote.app.features.tasks.store.detailSetStatus
import com.memrynote.app.features.tasks.store.rowCanBecomeSubtask
import com.memrynote.app.features.tasks.store.rowStatus
import com.memrynote.app.features.tasks.store.rowStatuses
import com.memrynote.app.features.tasks.ui.TaskPillLabel
import com.memrynote.app.features.tasks.ui.TaskPillTone
import com.memrynote.app.features.tasks.ui.TaskPriorityIcon
import com.memrynote.app.features.tasks.ui.TaskPropertyEmpty
import com.memrynote.app.features.tasks.ui.TaskPropertyRow
import com.memrynote.app.features.tasks.ui.TaskStatusIcon
import com.memrynote.app.features.tasks.ui.dueToneChipColor
import com.memrynote.core.TaskItem

private val PRIORITY_LEVELS = listOf(4L, 3L, 2L, 1L, 0L)

@Suppress("LongParameterList")
@Composable
fun TaskDetailProperties(
    task: TaskItem,
    store: TasksStore,
    onOpenStartDate: () -> Unit,
    onOpenWhenSheet: () -> Unit,
    onOpenTagsSheet: () -> Unit,
    onOpenRelatedPicker: () -> Unit,
    onOpenParent: (String) -> Unit,
    modifier: Modifier = Modifier
) {
    val context = LocalContext.current
    val locale = LocalLocale.current.platformLocale
    val is24Hour = DateFormat.is24HourFormat(context)

    Column(
        modifier = modifier.fillMaxWidth(),
        verticalArrangement = Arrangement.spacedBy(Tokens.Space.tight)
    ) {
        StatusPropertyRow(task = task, store = store)
        PriorityPropertyRow(task = task, store = store)
        StartDatePropertyRow(task = task, store = store, locale = locale, onClick = onOpenStartDate)
        val count = activeTaskReminders(store, task.id).size
        var adding by remember(task.id) { mutableStateOf(false) }
        DueDatePropertyRow(
            count = count,
            add = { adding = true },
            task = task,
            store = store,
            is24Hour = is24Hour,
            locale = locale,
            onOpenWhenSheet = onOpenWhenSheet
        )
        TaskPropertyRow(stringResource(R.string.reminders_note_menu_item), MemryIcons.notifications) {
            val trigger = Modifier.clickable { adding = true }.testTag("tasks.detail.reminder")
            if (count == 0) {
                TaskPropertyEmpty(trigger)
            } else {
                TaskPillLabel(
                    text = pluralStringResource(R.plurals.tasks_reminders_count, count, count),
                    modifier = trigger
                )
            }
        }
        if (adding) TaskReminderPicker(store, task.id, ReminderPickerMode.Add) { adding = false }
        ProjectPropertyRow(task = task, store = store)
        if (task.parentId != null || store.rowCanBecomeSubtask(task)) {
            ParentPropertyRow(task = task, store = store, onOpenParent = onOpenParent)
        }
        TagsPropertyRow(task = task, store = store, onOpenTagsSheet = onOpenTagsSheet)
        if (task.tags.isNotEmpty()) TaskDetailTagFields(store, task.id)
        TaskPropertyRow(
            title = stringResource(R.string.tasks_detail_linked),
            icon = MemryIcons.link
        ) {
            TaskPillLabel(
                text = stringResource(R.string.tasks_detail_link_item),
                modifier =
                    Modifier
                        .clickable(role = Role.Button, onClick = onOpenRelatedPicker)
                        .testTag("tasks.detail.linkItem")
            )
        }
    }
}

@Composable
private fun StatusPropertyRow(task: TaskItem, store: TasksStore) {
    var expanded by remember { mutableStateOf(false) }
    val current = store.rowStatus(task)
    val statuses = store.rowStatuses(task)
    val label = current?.name ?: TaskListRules.statusTypeLabel(if (task.isDone) "done" else "todo").resolve()

    TaskPropertyRow(
        title = stringResource(R.string.tasks_detail_field_status),
        icon = MemryIcons.checkCircle
    ) {
        Box {
            TaskPillLabel(
                text = label,
                modifier =
                    Modifier
                        .clickable(role = Role.Button) { expanded = true }
                        .testTag("tasks.detail.status"),
                leading = {
                    TaskStatusIcon(
                        statusType = current?.statusType,
                        isDone = task.isDone,
                        color = current?.color?.let { Tokens.Palette.color(it) }
                    )
                }
            )
            DropdownMenu(
                expanded = expanded,
                onDismissRequest = { expanded = false },
                containerColor = Tokens.Canvas.background.color
            ) {
                for (status in statuses) {
                    DropdownMenuItem(
                        text = { Text(status.name) },
                        leadingIcon = {
                            TaskStatusIcon(
                                statusType = status.statusType,
                                isDone = status.statusType == "done",
                                color = Tokens.Palette.color(status.color)
                            )
                        },
                        trailingIcon =
                            if (status.id == task.statusId) {
                                { Icon(MemryIcons.check, contentDescription = null) }
                            } else {
                                null
                            },
                        onClick = {
                            expanded = false
                            store.launchAction { detailSetStatus(task, status.id) }
                        }
                    )
                }
            }
        }
    }
}

@Composable
private fun PriorityPropertyRow(task: TaskItem, store: TasksStore) {
    var expanded by remember { mutableStateOf(false) }
    val label = TaskListRules.priorityLabel(task.priority).resolve()
    val tone =
        if (task.priority > 0L) {
            TaskPillTone.Inked(Tokens.Task.priority(task.priority))
        } else {
            TaskPillTone.Neutral
        }

    TaskPropertyRow(
        title = stringResource(R.string.tasks_detail_field_priority),
        icon = MemryIcons.flag
    ) {
        Box {
            TaskPillLabel(
                text = label,
                tone = tone,
                modifier =
                    Modifier
                        .clickable(role = Role.Button) { expanded = true }
                        .testTag("tasks.detail.priority"),
                leading = { TaskPriorityIcon(priority = task.priority, showEmpty = true) }
            )
            DropdownMenu(
                expanded = expanded,
                onDismissRequest = { expanded = false },
                containerColor = Tokens.Canvas.background.color
            ) {
                for (level in PRIORITY_LEVELS) {
                    DropdownMenuItem(
                        text = { Text(TaskListRules.priorityLabel(level).resolve()) },
                        leadingIcon = { TaskPriorityIcon(priority = level, showEmpty = true) },
                        trailingIcon =
                            if (level == task.priority) {
                                { Icon(MemryIcons.check, contentDescription = null) }
                            } else {
                                null
                            },
                        onClick = {
                            expanded = false
                            store.launchAction { detailSetPriority(task, level) }
                        },
                        modifier = Modifier.testTag("tasks.detail.priority.$level")
                    )
                }
            }
        }
    }
}

@Composable
private fun StartDatePropertyRow(task: TaskItem, store: TasksStore, locale: java.util.Locale, onClick: () -> Unit) {
    val startText =
        task.startDate?.let { start ->
            TaskDueLabel.make(date = start, time = null, today = store.today(), isDone = false, locale = locale)
                ?.day
                ?.resolve() ?: start
        }
    val a11y =
        if (startText != null) {
            stringResource(R.string.tasks_detail_starts, startText)
        } else {
            stringResource(R.string.tasks_detail_change_start)
        }

    TaskPropertyRow(
        title = stringResource(R.string.tasks_detail_field_start_date),
        icon = MemryIcons.calendar
    ) {
        if (startText != null) {
            TaskPillLabel(
                text = startText,
                modifier =
                    Modifier
                        .clickable(role = Role.Button, onClick = onClick)
                        .semantics { contentDescription = a11y }
                        .testTag("tasks.detail.startDate")
            )
        } else {
            TaskPropertyEmpty(
                modifier =
                    Modifier
                        .clickable(role = Role.Button, onClick = onClick)
                        .semantics { contentDescription = a11y }
                        .testTag("tasks.detail.startDate")
            )
        }
    }
}

@Composable
@Suppress("LongParameterList", "LongMethod")
private fun DueDatePropertyRow(
    count: Int,
    add: () -> Unit,
    task: TaskItem,
    store: TasksStore,
    is24Hour: Boolean,
    locale: java.util.Locale,
    onOpenWhenSheet: () -> Unit
) {
    var expanded by remember { mutableStateOf(false) }
    val dueLabel =
        task.dueDate?.let { due ->
            TaskDueLabel.make(
                date = due,
                time = task.dueTime,
                today = store.today(),
                isDone = task.isDone,
                is24Hour = is24Hour,
                locale = locale
            )
        }
    val trailingIcons = listOfNotNull(
        MemryIcons.repeat.takeIf { task.isRepeating },
        MemryIcons.notifications.takeIf { count > 0 }
    )
    val reminderLabel = pluralStringResource(R.plurals.tasks_reminders_count, count, count)

    TaskPropertyRow(
        title = stringResource(R.string.tasks_detail_field_due_date),
        icon = MemryIcons.schedule
    ) {
        Box {
            if (dueLabel != null) {
                val day = dueLabel.day.resolve()
                val text = if (dueLabel.time != null) "$day ${dueLabel.time}" else day
                TaskPillLabel(
                    text = text,
                    tone = TaskPillTone.Inked(dueToneChipColor(dueLabel.tone)),
                    trailingIcons = trailingIcons,
                    modifier =
                        Modifier
                            .clickable(role = Role.Button) { expanded = true }
                            .semantics { if (count > 0) contentDescription = "$text, $reminderLabel" }
                            .testTag("tasks.detail.dueDate")
                )
            } else if (count > 0) {
                TaskPillLabel(
                    text = reminderLabel,
                    trailingIcons = trailingIcons,
                    modifier = Modifier.clickable { expanded = true }.testTag("tasks.detail.dueDate")
                )
            } else {
                TaskPropertyEmpty(
                    modifier =
                        Modifier
                            .clickable(role = Role.Button) { expanded = true }
                            .testTag("tasks.detail.dueDate")
                )
            }
            DropdownMenu(
                expanded = expanded,
                onDismissRequest = { expanded = false },
                containerColor = Tokens.Canvas.background.color
            ) {
                TaskWhenMenuContent(
                    store = store,
                    actions =
                        TaskWhenActions(
                            date = task.dueDate,
                            setDate = { date -> store.launchAction { detailSetDue(task, date, task.dueTime) } },
                            removeDate = { store.launchAction { detailSetDue(task, null, null) } },
                            setReminder = { store.launchAction { addReminder(task.id, it) } },
                            customReminder = add,
                            pickDateTime = onOpenWhenSheet
                        ),
                    onDismiss = { expanded = false }
                )
            }
        }
    }
}
