package com.memrynote.app.features.tasks.subtasks

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.pluralStringResource
import androidx.compose.ui.res.stringResource
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.memrynote.app.R
import com.memrynote.app.design.Tokens
import com.memrynote.app.features.tasks.dates.repeatSummary
import com.memrynote.app.features.tasks.store.TasksPrompt
import com.memrynote.app.features.tasks.store.TasksStore
import com.memrynote.app.features.tasks.store.applyEdits
import com.memrynote.app.features.tasks.store.completeParent
import com.memrynote.app.features.tasks.store.completeParentAfterSubtasks
import com.memrynote.app.features.tasks.store.deleteParent
import com.memrynote.app.features.tasks.store.duplicateTask
import com.memrynote.app.features.tasks.store.keepParentOpen
import com.memrynote.app.features.tasks.store.openSubtasks
import com.memrynote.app.features.tasks.store.stopRepeating
import com.memrynote.app.features.tasks.store.subtasks

private const val MAX_PREVIEW_SUBTASKS = 3

@Composable
private fun RepeatQuestion(
    title: Int,
    message: String,
    choices: List<Int>,
    dismiss: () -> Unit,
    choose: (Boolean) -> Unit
) {
    AlertDialog(
        onDismissRequest = dismiss,
        title = { Text(stringResource(title)) },
        text = {
            Column {
                Text(message)
                for (choice in choices) {
                    TextButton(onClick = {
                        dismiss()
                        choose(choice == choices.first())
                    }) { Text(stringResource(choice)) }
                }
            }
        },
        confirmButton = {
            TextButton(onClick = dismiss) { Text(stringResource(R.string.tasks_row_cancel)) }
        }
    )
}

@Suppress("LongMethod", "CyclomaticComplexMethod")
@Composable
fun TasksPrompts(store: TasksStore, onDeleteParentConfirmed: ((String) -> Unit)? = null) {
    val active by store.prompt.collectAsStateWithLifecycle()
    val data by store.data.collectAsStateWithLifecycle()

    fun dismissIfUnchanged(expected: TasksPrompt) {
        if (store.prompt.value == expected) {
            store.prompt.value = null
        }
    }

    when (val prompt = active) {
        null -> Unit

        is TasksPrompt.EditRepeating -> RepeatQuestion(
            title = R.string.tasks_repeat_edit,
            message = stringResource(R.string.tasks_repeat_message),
            choices = listOf(R.string.tasks_repeat_one, R.string.tasks_repeat_future),
            dismiss = { dismissIfUnchanged(prompt) }
        ) { first -> store.launchAction { applyEdits(prompt.taskId, prompt.edits, onlyThis = first) } }

        is TasksPrompt.StopRepeating -> {
            val task = data.items[prompt.taskId]
            RepeatQuestion(
                title = R.string.tasks_repeat_stop,
                message = listOfNotNull(task?.title, task?.repeat?.let { repeatSummary(it) }).joinToString(" · "),
                choices = listOf(R.string.tasks_repeat_keep, R.string.tasks_repeat_delete),
                dismiss = { dismissIfUnchanged(prompt) }
            ) { first -> store.launchAction { stopRepeating(prompt.taskId, delete = !first) } }
        }

        is TasksPrompt.CompleteParent -> {
            data.items[prompt.taskId]?.let { task ->
                val open = store.openSubtasks(task.id)
                CompleteParentDialog(
                    title = task.title,
                    openTitles = open.map { it.title },
                    onDismiss = { dismissIfUnchanged(prompt) },
                    onCompleteAll = { store.launchAction { completeParent(task.id, withSubtasks = true) } },
                    onCompleteParentOnly = { store.launchAction { completeParent(task.id, withSubtasks = false) } }
                )
            }
        }

        is TasksPrompt.AllSubtasksDone -> {
            data.items[prompt.parentId]?.let { parent ->
                val total = store.subtasks(parent.id).size
                AllSubtasksDoneDialog(
                    parentTitle = parent.title,
                    subtaskCount = total,
                    onDismiss = { dismissIfUnchanged(prompt) },
                    onCompleteParent = { store.launchAction { completeParentAfterSubtasks(parent.id) } },
                    onKeepOpen = { store.keepParentOpen() }
                )
            }
        }

        is TasksPrompt.DeleteParent -> {
            data.items[prompt.taskId]?.let { task ->
                val count = store.subtasks(task.id).size
                DeleteParentDialog(
                    title = task.title,
                    subtaskCount = count,
                    onDismiss = { dismissIfUnchanged(prompt) },
                    onDeleteAll = {
                        onDeleteParentConfirmed?.invoke(task.id)
                        store.launchAction { deleteParent(task.id, keepSubtasks = false) }
                    },
                    onKeepSubtasks = {
                        onDeleteParentConfirmed?.invoke(task.id)
                        store.launchAction { deleteParent(task.id, keepSubtasks = true) }
                    }
                )
            }
        }

        is TasksPrompt.Duplicate -> {
            data.items[prompt.taskId]?.let { task ->
                val count = store.subtasks(task.id).size + 1
                DuplicatePromptDialog(
                    title = task.title,
                    totalWithSubtasks = count,
                    onDismiss = { dismissIfUnchanged(prompt) },
                    onDuplicateOnly = { store.launchAction { duplicateTask(task.id, withSubtasks = false) } },
                    onDuplicateAll = { store.launchAction { duplicateTask(task.id, withSubtasks = true) } }
                )
            }
        }

        is TasksPrompt.PickParent -> {
            data.items[prompt.taskId]?.let { task ->
                ParentPickerSheet(
                    task = task,
                    store = store,
                    onDismiss = { dismissIfUnchanged(prompt) }
                )
            }
        }
    }
}

@Composable
private fun CompleteParentDialog(
    title: String,
    openTitles: List<String>,
    onDismiss: () -> Unit,
    onCompleteAll: () -> Unit,
    onCompleteParentOnly: () -> Unit
) {
    val header =
        pluralStringResource(
            R.plurals.tasks_subtask_complete_parent_header,
            openTitles.size,
            title,
            openTitles.size
        )
    val extra = (openTitles.size - MAX_PREVIEW_SUBTASKS).coerceAtLeast(0)
    val bullets = openTitles.take(MAX_PREVIEW_SUBTASKS).joinToString(separator = "\n") { "• $it" }
    val moreLine = if (extra > 0) "\n" + pluralStringResource(R.plurals.tasks_subtask_and_more, extra, extra) else ""
    val body = "$header\n$bullets$moreLine\n\n${stringResource(R.string.tasks_subtask_what_to_do)}"

    AlertDialog(
        onDismissRequest = onDismiss,
        containerColor = Tokens.Canvas.background.color,
        title = { Text(stringResource(R.string.tasks_subtask_complete_parent_title)) },
        text = {
            Column(verticalArrangement = Arrangement.spacedBy(Tokens.Space.small)) {
                Text(text = body, style = Tokens.Typography.supporting.style, color = Tokens.Text.secondary.color)
                TextButton(
                    onClick = onCompleteAll,
                    modifier =
                        Modifier
                            .fillMaxWidth()
                            .heightIn(min = Tokens.Size.minimumHitArea)
                            .testTag("tasks.prompt.completeAll")
                ) {
                    Text(stringResource(R.string.tasks_subtask_complete_parent_all))
                }
                TextButton(
                    onClick = onCompleteParentOnly,
                    modifier =
                        Modifier
                            .fillMaxWidth()
                            .heightIn(min = Tokens.Size.minimumHitArea)
                            .testTag("tasks.prompt.completeParentOnly")
                ) {
                    Text(stringResource(R.string.tasks_subtask_complete_parent_only))
                }
            }
        },
        confirmButton = {},
        dismissButton = {
            TextButton(onClick = onDismiss) {
                Text(stringResource(R.string.tasks_row_cancel))
            }
        }
    )
}

@Composable
private fun AllSubtasksDoneDialog(
    parentTitle: String,
    subtaskCount: Int,
    onDismiss: () -> Unit,
    onCompleteParent: () -> Unit,
    onKeepOpen: () -> Unit
) {
    val noun = pluralStringResource(R.plurals.tasks_subtask_noun, subtaskCount, subtaskCount)
    AlertDialog(
        onDismissRequest = onDismiss,
        containerColor = Tokens.Canvas.background.color,
        title = { Text(stringResource(R.string.tasks_subtask_all_complete_title)) },
        text = {
            Text(
                text = stringResource(R.string.tasks_subtask_all_done_message, parentTitle, noun),
                style = Tokens.Typography.supporting.style,
                color = Tokens.Text.secondary.color
            )
        },
        confirmButton = {
            TextButton(
                onClick = onCompleteParent,
                modifier = Modifier.testTag("tasks.prompt.completeParentNow")
            ) {
                Text(stringResource(R.string.tasks_subtask_complete_parent_now))
            }
        },
        dismissButton = {
            TextButton(
                onClick = onKeepOpen,
                modifier = Modifier.testTag("tasks.prompt.keepParentOpen")
            ) {
                Text(stringResource(R.string.tasks_subtask_keep_parent_open))
            }
        }
    )
}

@Composable
private fun DeleteParentDialog(
    title: String,
    subtaskCount: Int,
    onDismiss: () -> Unit,
    onDeleteAll: () -> Unit,
    onKeepSubtasks: () -> Unit
) {
    val noun = pluralStringResource(R.plurals.tasks_subtask_noun, subtaskCount, subtaskCount)
    val body =
        stringResource(
            R.string.tasks_subtask_delete_parent_message,
            title,
            noun,
            stringResource(R.string.tasks_subtask_what_to_do)
        )
    AlertDialog(
        onDismissRequest = onDismiss,
        containerColor = Tokens.Canvas.background.color,
        title = { Text(stringResource(R.string.tasks_subtask_delete_parent_title)) },
        text = {
            Column(verticalArrangement = Arrangement.spacedBy(Tokens.Space.small)) {
                Text(text = body, style = Tokens.Typography.supporting.style, color = Tokens.Text.secondary.color)
                TextButton(
                    onClick = onDeleteAll,
                    modifier =
                        Modifier
                            .fillMaxWidth()
                            .heightIn(min = Tokens.Size.minimumHitArea)
                            .testTag("tasks.prompt.deleteAll")
                ) {
                    Text(
                        text = stringResource(R.string.tasks_subtask_delete_parent_all),
                        color = Tokens.Interaction.destructive.color
                    )
                }
                TextButton(
                    onClick = onKeepSubtasks,
                    modifier =
                        Modifier
                            .fillMaxWidth()
                            .heightIn(min = Tokens.Size.minimumHitArea)
                            .testTag("tasks.prompt.deleteKeepSubtasks")
                ) {
                    Text(stringResource(R.string.tasks_subtask_delete_parent_keep))
                }
            }
        },
        confirmButton = {},
        dismissButton = {
            TextButton(onClick = onDismiss) {
                Text(stringResource(R.string.tasks_row_cancel))
            }
        }
    )
}

@Composable
private fun DuplicatePromptDialog(
    title: String,
    totalWithSubtasks: Int,
    onDismiss: () -> Unit,
    onDuplicateOnly: () -> Unit,
    onDuplicateAll: () -> Unit
) {
    AlertDialog(
        onDismissRequest = onDismiss,
        containerColor = Tokens.Canvas.background.color,
        title = { Text(stringResource(R.string.tasks_row_duplicate_title)) },
        text = {
            Column(verticalArrangement = Arrangement.spacedBy(Tokens.Space.small)) {
                Text(
                    text = stringResource(R.string.tasks_row_duplicate_message, title),
                    style = Tokens.Typography.supporting.style,
                    color = Tokens.Text.secondary.color
                )
                TextButton(
                    onClick = onDuplicateOnly,
                    modifier =
                        Modifier
                            .fillMaxWidth()
                            .heightIn(min = Tokens.Size.minimumHitArea)
                            .testTag("tasks.prompt.duplicateOnly")
                ) {
                    Text(stringResource(R.string.tasks_row_duplicate))
                }
                TextButton(
                    onClick = onDuplicateAll,
                    modifier =
                        Modifier
                            .fillMaxWidth()
                            .heightIn(min = Tokens.Size.minimumHitArea)
                            .testTag("tasks.prompt.duplicateWithSubtasks")
                ) {
                    Text(
                        pluralStringResource(
                            R.plurals.tasks_row_duplicate_with_items,
                            totalWithSubtasks,
                            totalWithSubtasks
                        )
                    )
                }
            }
        },
        confirmButton = {},
        dismissButton = {
            TextButton(onClick = onDismiss) {
                Text(stringResource(R.string.tasks_row_cancel))
            }
        }
    )
}
