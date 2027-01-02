package com.memrynote.app.features.tasks.detail

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.sizeIn
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalLocale
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import com.memrynote.app.R
import com.memrynote.app.design.MemryIcons
import com.memrynote.app.design.Tokens
import com.memrynote.app.features.tasks.store.TaskDates
import com.memrynote.app.features.tasks.store.TasksStore
import com.memrynote.app.features.tasks.store.detailUnarchive
import com.memrynote.app.features.tasks.store.requestDelete
import com.memrynote.app.features.tasks.store.requestDuplicate
import com.memrynote.app.features.tasks.store.requestParentPicker
import com.memrynote.app.features.tasks.store.rowCanBecomeSubtask
import com.memrynote.app.features.tasks.store.rowToggleArchive
import com.memrynote.app.features.tasks.store.subtasks
import com.memrynote.core.TaskItem

@Composable
fun TaskDetailFooter(task: TaskItem, store: TasksStore, onActivity: () -> Unit, modifier: Modifier = Modifier) {
    val locale = LocalLocale.current.platformLocale
    val now = store.clock()
    val parts = ArrayList<String>(3)
    task.createdAt?.let { created ->
        TaskDates.createdDate(created, zone = now.zone, locale = locale)?.let {
            parts.add(stringResource(R.string.tasks_detail_created_on, it))
        }
    }
    task.modifiedAt?.let { modified ->
        TaskDates.relativeEdited(modified, now = now)?.let {
            parts.add(stringResource(R.string.tasks_detail_edited_ago, it))
        }
    }
    task.archivedAt?.let { archived ->
        TaskDates.createdDate(archived, zone = now.zone, locale = locale)?.let {
            parts.add(stringResource(R.string.tasks_detail_archived_on, it))
        }
    }
    if (parts.isEmpty()) return
    Text(
        text = parts.joinToString(separator = " · "),
        style = Tokens.Typography.caption.style,
        color = Tokens.Text.tertiary.color,
        modifier = modifier.fillMaxWidth().clickable(
            onClickLabel = stringResource(R.string.tasks_activity_title),
            onClick = onActivity
        ).padding(vertical = Tokens.Space.medium).testTag("tasks.detail.footer")
    )
}

@Suppress("LongMethod")
@Composable
fun TaskDetailMenu(
    task: TaskItem,
    store: TasksStore,
    onActivity: () -> Unit,
    onDeleteRequested: (Boolean) -> Unit,
    modifier: Modifier = Modifier
) {
    var expanded by remember { mutableStateOf(false) }
    var showDeleteConfirm by rememberSaveable(task.id) { mutableStateOf(false) }
    val canMoveUnder = task.parentId != null || store.rowCanBecomeSubtask(task)

    Box(modifier = modifier) {
        IconButton(
            onClick = { expanded = true },
            modifier =
                Modifier
                    .sizeIn(minWidth = Tokens.Size.minimumHitArea, minHeight = Tokens.Size.minimumHitArea)
                    .testTag("tasks.detail.more")
        ) {
            Icon(
                imageVector = MemryIcons.moreVert,
                contentDescription = stringResource(R.string.tasks_more),
                tint = Tokens.Text.primary.color
            )
        }
        DropdownMenu(
            expanded = expanded,
            onDismissRequest = { expanded = false },
            containerColor = Tokens.Canvas.background.color
        ) {
            DropdownMenuItem(
                text = { Text(stringResource(R.string.tasks_activity_title)) },
                onClick = {
                    expanded = false
                    onActivity()
                },
                modifier = Modifier.testTag("tasks.detail.menu.activity")
            )
            DropdownMenuItem(
                text = { Text(stringResource(R.string.tasks_row_duplicate)) },
                leadingIcon = { Icon(MemryIcons.duplicate, contentDescription = null) },
                onClick = {
                    expanded = false
                    store.launchAction { requestDuplicate(task) }
                },
                modifier = Modifier.testTag("tasks.detail.menu.duplicate")
            )
            if (canMoveUnder) {
                DropdownMenuItem(
                    text = { Text(stringResource(R.string.tasks_tree_move_under)) },
                    leadingIcon = { Icon(MemryIcons.subdirectoryArrowRight, contentDescription = null) },
                    onClick = {
                        expanded = false
                        store.requestParentPicker(task)
                    },
                    modifier = Modifier.testTag("tasks.detail.menu.moveUnder")
                )
            }
            DropdownMenuItem(
                text = {
                    Text(
                        stringResource(
                            if (task.archivedAt == null) R.string.tasks_row_archive else R.string.tasks_row_unarchive
                        )
                    )
                },
                leadingIcon = {
                    Icon(
                        imageVector = if (task.archivedAt == null) MemryIcons.archive else MemryIcons.unarchive,
                        contentDescription = null
                    )
                },
                onClick = {
                    expanded = false
                    store.launchAction {
                        if (task.archivedAt == null) {
                            rowToggleArchive(task)
                        } else {
                            detailUnarchive(task)
                        }
                    }
                },
                modifier = Modifier.testTag("tasks.detail.menu.archive")
            )
            HorizontalDivider(color = Tokens.Line.border.color)
            DropdownMenuItem(
                text = {
                    Text(
                        text = stringResource(R.string.tasks_row_delete),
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
                    if (task.parentId == null && store.subtasks(task.id).isNotEmpty()) {
                        store.launchAction { requestDelete(task) }
                    } else {
                        showDeleteConfirm = true
                    }
                },
                modifier = Modifier.testTag("tasks.detail.menu.delete")
            )
        }
    }

    if (showDeleteConfirm) {
        AlertDialog(
            onDismissRequest = { showDeleteConfirm = false },
            containerColor = Tokens.Canvas.background.color,
            title = { Text(stringResource(R.string.tasks_detail_delete_question)) },
            text = { Text(stringResource(R.string.tasks_detail_delete_confirm_body, task.title)) },
            confirmButton = {
                TextButton(
                    onClick = {
                        showDeleteConfirm = false
                        onDeleteRequested(true)
                        store.launchAction {
                            requestDelete(task)
                            if (data.value.items[task.id] != null) {
                                onDeleteRequested(false)
                            }
                        }
                    },
                    modifier = Modifier.testTag("tasks.detail.delete.confirm")
                ) {
                    Text(
                        text = stringResource(R.string.tasks_detail_delete_confirm),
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
