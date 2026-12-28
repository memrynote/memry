package com.memrynote.app.features.tasks.subtasks

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.sizeIn
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.RadioButton
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableLongStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.pluralStringResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import com.memrynote.app.R
import com.memrynote.app.core.resolve
import com.memrynote.app.design.MemryDefaults
import com.memrynote.app.design.MemryIcons
import com.memrynote.app.design.MemrySheet
import com.memrynote.app.design.Tokens
import com.memrynote.app.features.tasks.dates.TaskDateSheet
import com.memrynote.app.features.tasks.store.TaskListRules
import com.memrynote.app.features.tasks.store.TasksStore
import com.memrynote.app.features.tasks.store.completeAllSubtasks
import com.memrynote.app.features.tasks.store.deleteAllSubtasks
import com.memrynote.app.features.tasks.store.markAllSubtasksIncomplete
import com.memrynote.app.features.tasks.store.setDueForAllSubtasks
import com.memrynote.app.features.tasks.store.setPriorityForAllSubtasks
import com.memrynote.app.features.tasks.ui.TaskPriorityIcon
import com.memrynote.core.TaskItem

private val PRIORITY_CHOICES = listOf(4L, 3L, 2L, 1L, 0L)

@Suppress("LongMethod")
@Composable
fun SubtaskBulkMenu(parent: TaskItem, subtasks: List<TaskItem>, store: TasksStore, modifier: Modifier = Modifier) {
    val doneCount = subtasks.count { it.isDone }
    val openCount = subtasks.size - doneCount
    var expanded by remember { mutableStateOf(false) }
    var showDueSheet by remember { mutableStateOf(false) }
    var includeCompletedForDue by remember { mutableStateOf(false) }
    var showPrioritySheet by remember { mutableStateOf(false) }
    var showDeleteConfirm by remember { mutableStateOf(false) }

    Box(modifier = modifier) {
        IconButton(
            onClick = { expanded = true },
            modifier =
                Modifier
                    .sizeIn(minWidth = Tokens.Size.minimumHitArea, minHeight = Tokens.Size.minimumHitArea)
                    .testTag("tasks.subtasks.bulkMenu")
        ) {
            Icon(
                imageVector = MemryIcons.moreVert,
                contentDescription = stringResource(R.string.tasks_subtask_bulk_menu),
                tint = Tokens.Text.secondary.color
            )
        }
        DropdownMenu(
            expanded = expanded,
            onDismissRequest = { expanded = false },
            containerColor = Tokens.Canvas.background.color
        ) {
            if (openCount > 0) {
                DropdownMenuItem(
                    text = { Text(stringResource(R.string.tasks_subtask_complete_all)) },
                    leadingIcon = { Icon(MemryIcons.checkCircle, contentDescription = null) },
                    onClick = {
                        expanded = false
                        store.launchAction { completeAllSubtasks(parent.id) }
                    },
                    modifier = Modifier.testTag("tasks.subtasks.completeAll")
                )
            }
            if (doneCount > 0) {
                DropdownMenuItem(
                    text = { Text(stringResource(R.string.tasks_subtask_mark_all_incomplete)) },
                    leadingIcon = { Icon(MemryIcons.undo, contentDescription = null) },
                    onClick = {
                        expanded = false
                        store.launchAction { markAllSubtasksIncomplete(parent.id) }
                    },
                    modifier = Modifier.testTag("tasks.subtasks.incompleteAll")
                )
            }
            HorizontalDivider(color = Tokens.Line.border.color)
            DropdownMenuItem(
                text = { Text(stringResource(R.string.tasks_subtask_set_due_for_all)) },
                leadingIcon = { Icon(MemryIcons.calendar, contentDescription = null) },
                onClick = {
                    expanded = false
                    includeCompletedForDue = false
                    showDueSheet = true
                },
                modifier = Modifier.testTag("tasks.subtasks.setDueAll")
            )
            DropdownMenuItem(
                text = { Text(stringResource(R.string.tasks_subtask_set_priority_for_all)) },
                leadingIcon = { Icon(MemryIcons.flag, contentDescription = null) },
                onClick = {
                    expanded = false
                    showPrioritySheet = true
                },
                modifier = Modifier.testTag("tasks.subtasks.setPriorityAll")
            )
            HorizontalDivider(color = Tokens.Line.border.color)
            DropdownMenuItem(
                text = {
                    Text(
                        text = stringResource(R.string.tasks_subtask_delete_all_action),
                        color = Tokens.Interaction.destructive.color
                    )
                },
                leadingIcon = {
                    Icon(
                        imageVector = MemryIcons.delete,
                        contentDescription = null,
                        tint = Tokens.Interaction.destructive.color
                    )
                },
                onClick = {
                    expanded = false
                    showDeleteConfirm = true
                },
                modifier = Modifier.testTag("tasks.subtasks.deleteAll")
            )
        }
    }

    if (showDueSheet) {
        TaskDateSheet(
            title = stringResource(R.string.tasks_subtask_set_due_for_all),
            date = null,
            time = null,
            allowsTime = false,
            store = store,
            onDismiss = { showDueSheet = false },
            onCommit = { pickedDate, _ ->
                val include = includeCompletedForDue
                store.launchAction { setDueForAllSubtasks(parent.id, pickedDate, include) }
            },
            footer =
                if (doneCount > 0) {
                    {
                        IncludeCompletedSwitchRow(
                            doneCount = doneCount,
                            checked = includeCompletedForDue,
                            onCheckedChange = { includeCompletedForDue = it }
                        )
                    }
                } else {
                    null
                }
        )
    }

    if (showPrioritySheet) {
        BulkPrioritySheet(
            parentTitle = parent.title,
            totalCount = subtasks.size,
            doneCount = doneCount,
            onDismiss = { showPrioritySheet = false },
            onApply = { priority, includeCompleted ->
                showPrioritySheet = false
                store.launchAction {
                    setPriorityForAllSubtasks(parent.id, priority, includeCompleted)
                }
            }
        )
    }

    if (showDeleteConfirm) {
        val countNoun = pluralStringResource(R.plurals.tasks_subtask_noun, subtasks.size, subtasks.size)
        AlertDialog(
            onDismissRequest = { showDeleteConfirm = false },
            containerColor = Tokens.Canvas.background.color,
            title = { Text(stringResource(R.string.tasks_subtask_delete_all_title)) },
            text = { Text(stringResource(R.string.tasks_subtask_delete_all_message, countNoun, parent.title)) },
            confirmButton = {
                TextButton(
                    onClick = {
                        showDeleteConfirm = false
                        store.launchAction { deleteAllSubtasks(parent.id) }
                    },
                    modifier = Modifier.testTag("tasks.subtasks.deleteAll.confirm")
                ) {
                    Text(
                        text = stringResource(R.string.tasks_subtask_delete_all_confirm),
                        color = Tokens.Interaction.destructive.color
                    )
                }
            },
            dismissButton = {
                TextButton(onClick = { showDeleteConfirm = false }) {
                    Text(stringResource(R.string.tasks_row_cancel))
                }
            }
        )
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Suppress("LongMethod")
@Composable
private fun BulkPrioritySheet(
    parentTitle: String,
    totalCount: Int,
    doneCount: Int,
    onDismiss: () -> Unit,
    onApply: (priority: Long, includeCompleted: Boolean) -> Unit
) {
    var selected by remember { mutableLongStateOf(0L) }
    var includeCompleted by remember { mutableStateOf(false) }
    val countNoun = pluralStringResource(R.plurals.tasks_subtask_noun, totalCount, totalCount)

    MemrySheet(
        onDismissRequest = onDismiss,
        title = stringResource(R.string.tasks_subtask_set_priority_for_all),
        confirm = {
            TextButton(
                onClick = { onApply(selected, includeCompleted) },
                modifier =
                    Modifier
                        .sizeIn(minWidth = Tokens.Size.minimumHitArea, minHeight = Tokens.Size.minimumHitArea)
                        .testTag("tasks.subtasks.priority.apply")
            ) {
                Text(
                    text = stringResource(R.string.tasks_subtask_apply),
                    style = Tokens.Typography.label.style,
                    color = Tokens.Text.tint.color
                )
            }
        }
    ) {
        Column(
            modifier =
                Modifier
                    .fillMaxWidth()
                    .padding(horizontal = Tokens.Space.screenInline, vertical = Tokens.Space.small),
            verticalArrangement = Arrangement.spacedBy(Tokens.Space.small)
        ) {
            Text(
                text = stringResource(R.string.tasks_subtask_set_priority_message, countNoun, parentTitle),
                style = Tokens.Typography.supporting.style,
                color = Tokens.Text.secondary.color
            )
            for (level in PRIORITY_CHOICES) {
                val label = TaskListRules.priorityLabel(level).resolve()
                Row(
                    modifier =
                        Modifier
                            .fillMaxWidth()
                            .heightIn(min = Tokens.Size.minimumHitArea)
                            .clickable(role = Role.RadioButton) { selected = level }
                            .testTag("tasks.subtasks.priority.$level"),
                    horizontalArrangement = Arrangement.spacedBy(Tokens.Space.medium),
                    verticalAlignment = Alignment.CenterVertically
                ) {
                    RadioButton(
                        selected = selected == level,
                        onClick = null,
                        colors = MemryDefaults.radioButtonColors()
                    )
                    TaskPriorityIcon(priority = level, showEmpty = true)
                    Text(
                        text = label,
                        style = Tokens.Typography.body.style,
                        color = Tokens.Text.primary.color
                    )
                }
            }
            if (doneCount > 0) {
                HorizontalDivider(color = Tokens.Line.border.color)
                IncludeCompletedSwitchRow(
                    doneCount = doneCount,
                    checked = includeCompleted,
                    onCheckedChange = { includeCompleted = it }
                )
            }
        }
    }
}

@Composable
private fun IncludeCompletedSwitchRow(doneCount: Int, checked: Boolean, onCheckedChange: (Boolean) -> Unit) {
    Row(
        modifier =
            Modifier
                .fillMaxWidth()
                .heightIn(min = Tokens.Size.minimumHitArea)
                .clickable(role = Role.Switch) { onCheckedChange(!checked) },
        horizontalArrangement = Arrangement.spacedBy(Tokens.Space.small),
        verticalAlignment = Alignment.CenterVertically
    ) {
        Text(
            text = stringResource(R.string.tasks_subtask_also_apply_completed, doneCount),
            style = Tokens.Typography.supporting.style,
            color = Tokens.Text.primary.color,
            modifier = Modifier.weight(1f)
        )
        Switch(
            checked = checked,
            onCheckedChange = null,
            colors = MemryDefaults.switchColors()
        )
    }
}
