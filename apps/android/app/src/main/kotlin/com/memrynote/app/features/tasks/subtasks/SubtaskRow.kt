package com.memrynote.app.features.tasks.subtasks

import android.text.format.DateFormat
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.sizeIn
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.SwipeToDismissBox
import androidx.compose.material3.SwipeToDismissBoxValue
import androidx.compose.material3.Text
import androidx.compose.material3.rememberSwipeToDismissBoxState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.CustomAccessibilityAction
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.customActions
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextDecoration
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.memrynote.app.R
import com.memrynote.app.design.MemryIcons
import com.memrynote.app.design.ReorderItemScope
import com.memrynote.app.design.Tokens
import com.memrynote.app.features.tasks.store.TasksStore
import com.memrynote.app.features.tasks.store.dueLabel
import com.memrynote.app.features.tasks.store.moveSubtask
import com.memrynote.app.features.tasks.store.promoteToTask
import com.memrynote.app.features.tasks.store.requestComplete
import com.memrynote.app.features.tasks.store.requestDelete
import com.memrynote.app.features.tasks.store.rowStatus
import com.memrynote.app.features.tasks.ui.TaskDueBadge
import com.memrynote.app.features.tasks.ui.TaskPriorityIcon
import com.memrynote.app.features.tasks.ui.TaskStatusIcon
import com.memrynote.core.TaskItem

private const val DONE_ROW_ALPHA = 0.65f
private val SUBTASK_STATUS_SIZE = 18.dp

@Suppress("LongParameterList", "LongMethod", "CyclomaticComplexMethod")
@Composable
fun ReorderItemScope.SubtaskRow(
    subtask: TaskItem,
    parentId: String,
    index: Int,
    totalCount: Int,
    isDragging: Boolean,
    store: TasksStore,
    onOpen: () -> Unit,
    modifier: Modifier = Modifier
) {
    val context = LocalContext.current
    val haptic = LocalHapticFeedback.current
    val is24Hour = DateFormat.is24HourFormat(context)
    var menuExpanded by remember { mutableStateOf(false) }

    val statusType = store.rowStatus(subtask)?.statusType
    val statusColor = store.rowStatus(subtask)?.color?.let { Tokens.Palette.color(it) }
    val dueLabel = store.dueLabel(subtask, is24Hour = is24Hour)
    val canMoveUp = index > 0
    val canMoveDown = index < totalCount - 1

    val dismissState = rememberSwipeToDismissBoxState()
    var pendingReset by remember(subtask.id) { mutableStateOf(false) }
    LaunchedEffect(pendingReset) {
        if (pendingReset) {
            dismissState.reset()
            pendingReset = false
        }
    }

    val toggleLabel =
        if (subtask.isDone) {
            stringResource(R.string.tasks_row_reopen)
        } else {
            stringResource(R.string.tasks_row_complete)
        }
    val openLabel = stringResource(R.string.tasks_subtask_open)
    val promoteLabel = stringResource(R.string.tasks_subtask_promote)
    val moveUpLabel = stringResource(R.string.tasks_move_up)
    val moveDownLabel = stringResource(R.string.tasks_move_down)
    val deleteLabel = stringResource(R.string.tasks_row_delete)
    val rowDescription =
        if (subtask.isDone) {
            stringResource(R.string.tasks_subtask_row_label_done, subtask.title)
        } else {
            stringResource(R.string.tasks_subtask_row_label, subtask.title)
        }

    SwipeToDismissBox(
        state = dismissState,
        enableDismissFromStartToEnd = false,
        enableDismissFromEndToStart = true,
        onDismiss = { direction ->
            if (direction == SwipeToDismissBoxValue.EndToStart) {
                store.launchAction {
                    requestDelete(subtask)
                    pendingReset = true
                }
            }
        },
        backgroundContent = {
            Box(
                modifier =
                    Modifier
                        .fillMaxSize()
                        .background(Tokens.Interaction.destructive.color)
                        .padding(horizontal = Tokens.Space.screenInline),
                contentAlignment = Alignment.CenterEnd
            ) {
                Icon(
                    imageVector = MemryIcons.delete,
                    contentDescription = deleteLabel,
                    tint = Tokens.Tint.foreground.color
                )
            }
        },
        modifier = modifier
    ) {
        Box {
            val rowBackground =
                if (isDragging) Tokens.Canvas.surfaceActive.color else Tokens.Canvas.background.color
            Row(
                modifier =
                    Modifier
                        .fillMaxWidth()
                        .heightIn(min = Tokens.Size.minimumHitArea)
                        .background(rowBackground)
                        .reorderOnLongPress(onLongPressWithoutMove = { menuExpanded = true })
                        .semantics {
                            contentDescription = rowDescription
                            val actions = ArrayList<CustomAccessibilityAction>(6)
                            actions.add(
                                CustomAccessibilityAction(toggleLabel) {
                                    store.launchAction { requestComplete(subtask) }
                                    true
                                }
                            )
                            actions.add(
                                CustomAccessibilityAction(openLabel) {
                                    onOpen()
                                    true
                                }
                            )
                            actions.add(
                                CustomAccessibilityAction(promoteLabel) {
                                    store.launchAction { promoteToTask(subtask) }
                                    true
                                }
                            )
                            if (canMoveUp) {
                                actions.add(
                                    CustomAccessibilityAction(moveUpLabel) {
                                        store.launchAction { moveSubtask(subtask.id, parentId, offset = -1) }
                                        true
                                    }
                                )
                            }
                            if (canMoveDown) {
                                actions.add(
                                    CustomAccessibilityAction(moveDownLabel) {
                                        store.launchAction { moveSubtask(subtask.id, parentId, offset = 1) }
                                        true
                                    }
                                )
                            }
                            actions.add(
                                CustomAccessibilityAction(deleteLabel) {
                                    store.launchAction { requestDelete(subtask) }
                                    true
                                }
                            )
                            customActions = actions
                        }
                        .testTag("tasks.subtask.${subtask.id}"),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(Tokens.Space.tight)
            ) {
                IconButton(
                    onClick = {
                        if (!subtask.isDone) {
                            haptic.performHapticFeedback(HapticFeedbackType.Confirm)
                        }
                        store.launchAction { requestComplete(subtask) }
                    },
                    modifier =
                        Modifier
                            .sizeIn(
                                minWidth = Tokens.Size.minimumHitArea,
                                minHeight = Tokens.Size.minimumHitArea
                            )
                            .testTag("tasks.subtask.toggle.${subtask.id}")
                ) {
                    TaskStatusIcon(
                        statusType = statusType,
                        isDone = subtask.isDone,
                        color = statusColor,
                        size = SUBTASK_STATUS_SIZE
                    )
                }
                Row(
                    modifier =
                        Modifier
                            .weight(1f)
                            .heightIn(min = Tokens.Size.minimumHitArea)
                            .clickable(role = Role.Button, onClick = onOpen)
                            .padding(end = Tokens.Space.small)
                            .alpha(if (subtask.isDone) DONE_ROW_ALPHA else 1f),
                    horizontalArrangement = Arrangement.spacedBy(Tokens.Space.small),
                    verticalAlignment = Alignment.CenterVertically
                ) {
                    Text(
                        text = subtask.title,
                        style =
                            Tokens.Typography.body.style.copy(
                                textDecoration =
                                    if (subtask.isDone) TextDecoration.LineThrough else TextDecoration.None
                            ),
                        color = if (subtask.isDone) Tokens.Text.secondary.color else Tokens.Text.primary.color,
                        maxLines = 2,
                        overflow = TextOverflow.Ellipsis,
                        modifier = Modifier.weight(1f)
                    )
                    if (dueLabel != null) {
                        TaskDueBadge(label = dueLabel)
                    }
                    if (subtask.priority > 0L) {
                        TaskPriorityIcon(priority = subtask.priority)
                    }
                }
            }

            SubtaskContextMenu(
                expanded = menuExpanded,
                onDismiss = { menuExpanded = false },
                canMoveUp = canMoveUp,
                canMoveDown = canMoveDown,
                onOpen = onOpen,
                onPromote = { store.launchAction { promoteToTask(subtask) } },
                onMoveUp = { store.launchAction { moveSubtask(subtask.id, parentId, offset = -1) } },
                onMoveDown = { store.launchAction { moveSubtask(subtask.id, parentId, offset = 1) } },
                onDelete = { store.launchAction { requestDelete(subtask) } }
            )
        }
    }
}

@Suppress("LongParameterList", "LongMethod")
@Composable
private fun SubtaskContextMenu(
    expanded: Boolean,
    onDismiss: () -> Unit,
    canMoveUp: Boolean,
    canMoveDown: Boolean,
    onOpen: () -> Unit,
    onPromote: () -> Unit,
    onMoveUp: () -> Unit,
    onMoveDown: () -> Unit,
    onDelete: () -> Unit
) {
    DropdownMenu(
        expanded = expanded,
        onDismissRequest = onDismiss,
        containerColor = Tokens.Canvas.background.color
    ) {
        DropdownMenuItem(
            text = {
                Text(
                    text = stringResource(R.string.tasks_subtask_open),
                    style = Tokens.Typography.body.style,
                    color = Tokens.Text.primary.color
                )
            },
            leadingIcon = {
                Icon(
                    imageVector = MemryIcons.arrowForward,
                    contentDescription = null,
                    tint = Tokens.Text.secondary.color
                )
            },
            onClick = {
                onDismiss()
                onOpen()
            }
        )
        DropdownMenuItem(
            text = {
                Text(
                    text = stringResource(R.string.tasks_subtask_promote),
                    style = Tokens.Typography.body.style,
                    color = Tokens.Text.primary.color
                )
            },
            leadingIcon = {
                Icon(
                    imageVector = MemryIcons.indentDecrease,
                    contentDescription = null,
                    tint = Tokens.Text.secondary.color
                )
            },
            onClick = {
                onDismiss()
                onPromote()
            }
        )
        if (canMoveUp) {
            DropdownMenuItem(
                text = {
                    Text(
                        text = stringResource(R.string.tasks_move_up),
                        style = Tokens.Typography.body.style,
                        color = Tokens.Text.primary.color
                    )
                },
                leadingIcon = {
                    Icon(
                        imageVector = MemryIcons.arrowUp,
                        contentDescription = null,
                        tint = Tokens.Text.secondary.color
                    )
                },
                onClick = {
                    onDismiss()
                    onMoveUp()
                }
            )
        }
        if (canMoveDown) {
            DropdownMenuItem(
                text = {
                    Text(
                        text = stringResource(R.string.tasks_move_down),
                        style = Tokens.Typography.body.style,
                        color = Tokens.Text.primary.color
                    )
                },
                leadingIcon = {
                    Icon(
                        imageVector = MemryIcons.arrowDown,
                        contentDescription = null,
                        tint = Tokens.Text.secondary.color
                    )
                },
                onClick = {
                    onDismiss()
                    onMoveDown()
                }
            )
        }
        HorizontalDivider(color = Tokens.Line.border.color)
        DropdownMenuItem(
            text = {
                Text(
                    text = stringResource(R.string.tasks_row_delete),
                    style = Tokens.Typography.body.style,
                    color = Tokens.Interaction.destructive.color
                )
            },
            leadingIcon = {
                Icon(
                    imageVector = MemryIcons.delete,
                    contentDescription = null,
                    tint = Tokens.Interaction.destructive.color,
                    modifier = Modifier.size(20.dp)
                )
            },
            onClick = {
                onDismiss()
                onDelete()
            }
        )
    }
}
