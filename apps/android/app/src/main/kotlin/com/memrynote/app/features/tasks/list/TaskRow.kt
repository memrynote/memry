package com.memrynote.app.features.tasks.list

import android.text.format.DateFormat
import androidx.compose.foundation.ExperimentalFoundationApi
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.combinedClickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.sizeIn
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.RadioButton
import androidx.compose.material3.SwipeToDismissBox
import androidx.compose.material3.SwipeToDismissBoxValue
import androidx.compose.material3.Text
import androidx.compose.material3.rememberSwipeToDismissBoxState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.CustomAccessibilityAction
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.customActions
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextDecoration
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.memrynote.app.R
import com.memrynote.app.design.MemryIcons
import com.memrynote.app.design.ReorderItemScope
import com.memrynote.app.design.Tokens
import com.memrynote.app.features.tasks.store.TaskMeta
import com.memrynote.app.features.tasks.store.TaskRescheduleOption
import com.memrynote.app.features.tasks.store.TasksStore
import com.memrynote.app.features.tasks.store.isDateWindow
import com.memrynote.app.features.tasks.store.listPath
import com.memrynote.app.features.tasks.store.meta
import com.memrynote.app.features.tasks.store.pushesBranch
import com.memrynote.app.features.tasks.store.requestComplete
import com.memrynote.app.features.tasks.store.requestDelete
import com.memrynote.app.features.tasks.store.rowReschedule
import com.memrynote.app.features.tasks.store.rowStatus
import com.memrynote.app.features.tasks.store.rowSubtaskCounts
import com.memrynote.app.features.tasks.ui.TaskMetaLine
import com.memrynote.app.features.tasks.ui.TaskPriorityIcon
import com.memrynote.app.features.tasks.ui.TaskStatusIcon
import com.memrynote.core.TaskItem
import kotlinx.coroutines.launch

private val INDENT_PER_DEPTH = 24.dp
private const val DONE_ALPHA = 0.60f
private const val LARGE_FONT_THRESHOLD = 1.3f
private const val NORMAL_TITLE_MAX_LINES = 3
private const val LARGE_TITLE_MAX_LINES = 6
private val BRANCH_CHEVRON_SIZE = 14.dp

@OptIn(ExperimentalFoundationApi::class)
@Suppress("LongParameterList", "LongMethod", "CyclomaticComplexMethod")
@Composable
fun TaskRow(
    task: TaskItem,
    depth: Int,
    store: TasksStore,
    showsProject: Boolean,
    omitsDueDay: Boolean,
    onOpenTask: (String) -> Unit,
    onOpenBranch: (String) -> Unit,
    onOpenPathTask: (parentId: String, taskId: String) -> Unit,
    modifier: Modifier = Modifier,
    selection: TaskSelection? = null,
    drag: ReorderItemScope? = null,
    moves: List<CustomAccessibilityAction> = emptyList()
) {
    val context = LocalContext.current
    val haptic = LocalHapticFeedback.current
    val uiScope = rememberCoroutineScope()
    val is24Hour = DateFormat.is24HourFormat(context)
    val fontScale = LocalDensity.current.fontScale
    var showSheet by remember { mutableStateOf(false) }

    val selecting = selection?.selecting == true
    val checked = selection?.ids?.contains(task.id) == true
    val sheet = { if (!selecting) showSheet = true }
    val handle = drag?.run { Modifier.reorderOnLongPress(sheet) } ?: Modifier
    val status = store.rowStatus(task)
    val statusColor = status?.color?.let { Tokens.Palette.color(it) }
    val showBranchChip = !selecting && store.pushesBranch(task.id, depth = depth)
    val (subtasksDone, subtasksTotal) = store.rowSubtaskCounts(task)
    val meta =
        store.meta(
            task = task,
            context =
                TaskMeta.Context(
                    showsProject = showsProject,
                    omitsDay = omitsDueDay,
                    omitsSubtasks = showBranchChip
                ),
            is24Hour = is24Hour
        )
    val pathParts = if (store.isDateWindow && task.parentId != null) store.listPath(task) else null
    val dismissState = rememberSwipeToDismissBoxState()

    val toggleLabel =
        if (task.isDone) stringResource(R.string.tasks_row_reopen) else stringResource(R.string.tasks_row_complete)
    val deleteLabel = stringResource(R.string.tasks_row_delete)
    val tomorrowLabel = stringResource(R.string.tasks_row_reschedule_tomorrow)
    val openBranchLabel = stringResource(R.string.tasks_tree_open_branch)
    val completedSuffix = stringResource(R.string.tasks_row_completed_suffix)
    val rowA11y = if (task.isDone) "${task.title}, $completedSuffix" else task.title

    SwipeToDismissBox(
        state = dismissState,
        enableDismissFromStartToEnd = !selecting,
        enableDismissFromEndToStart = !selecting,
        onDismiss = { direction ->
            when (direction) {
                SwipeToDismissBoxValue.StartToEnd -> {
                    if (!task.isDone) {
                        haptic.performHapticFeedback(HapticFeedbackType.Confirm)
                    }
                    store.launchAction { requestComplete(task) }
                    uiScope.launch { dismissState.reset() }
                }

                SwipeToDismissBoxValue.EndToStart -> {
                    store.launchAction { requestDelete(task) }
                    uiScope.launch { dismissState.reset() }
                }

                SwipeToDismissBoxValue.Settled -> Unit
            }
        },
        backgroundContent = {
            val direction = dismissState.dismissDirection
            val isCompleteSwipe = direction == SwipeToDismissBoxValue.StartToEnd
            val bg =
                when (direction) {
                    SwipeToDismissBoxValue.StartToEnd -> Tokens.Task.complete.color
                    SwipeToDismissBoxValue.EndToStart -> Tokens.Interaction.destructive.color
                    SwipeToDismissBoxValue.Settled -> Tokens.Canvas.background.color
                }
            Box(
                modifier =
                    Modifier
                        .fillMaxSize()
                        .background(bg)
                        .padding(horizontal = Tokens.Space.screenInline),
                contentAlignment = if (isCompleteSwipe) Alignment.CenterStart else Alignment.CenterEnd
            ) {
                if (direction != SwipeToDismissBoxValue.Settled) {
                    Icon(
                        imageVector = if (isCompleteSwipe) MemryIcons.checkCircle else MemryIcons.delete,
                        contentDescription = if (isCompleteSwipe) toggleLabel else deleteLabel,
                        tint = Tokens.Tint.foreground.color
                    )
                }
            }
        },
        modifier = modifier
    ) {
        Row(
            modifier =
                Modifier
                    .fillMaxWidth()
                    .background(Tokens.Canvas.background.color)
                    .then(handle)
                    .combinedClickable(
                        onClick = { if (selecting) selection.toggle(task.id) else onOpenTask(task.id) },
                        onLongClick = if (drag == null) sheet else null
                    )
                    .padding(
                        start = Tokens.Space.screenInline + INDENT_PER_DEPTH * depth - Tokens.Space.small,
                        end = Tokens.Space.screenInline,
                        top = Tokens.Space.tight,
                        bottom = Tokens.Space.tight
                    )
                    .semantics {
                        contentDescription = rowA11y
                        if (selecting) {
                            selected = checked
                            customActions = moves
                            return@semantics
                        }
                        val actions = ArrayList<CustomAccessibilityAction>(4)
                        actions.add(
                            CustomAccessibilityAction(toggleLabel) {
                                store.launchAction { requestComplete(task) }
                                true
                            }
                        )
                        actions.add(
                            CustomAccessibilityAction(tomorrowLabel) {
                                store.launchAction { rowReschedule(task, TaskRescheduleOption.TOMORROW) }
                                true
                            }
                        )
                        if (showBranchChip) {
                            actions.add(
                                CustomAccessibilityAction(openBranchLabel) {
                                    onOpenBranch(task.id)
                                    true
                                }
                            )
                        }
                        actions.add(
                            CustomAccessibilityAction(deleteLabel) {
                                store.launchAction { requestDelete(task) }
                                true
                            }
                        )
                        customActions = actions + moves
                    }
                    .testTag("tasks.row.${task.id}"),
            horizontalArrangement = Arrangement.spacedBy(Tokens.Space.tight),
            verticalAlignment = Alignment.Top
        ) {
            if (selecting) {
                Box(Modifier.size(Tokens.Size.minimumHitArea), contentAlignment = Alignment.Center) {
                    if (checked) {
                        Icon(
                            MemryIcons.check,
                            contentDescription = null,
                            modifier = Modifier.background(
                                Tokens.Tint.base.color,
                                CircleShape
                            ).padding(Tokens.Space.tight),
                            tint = Tokens.Tint.foreground.color
                        )
                    } else {
                        RadioButton(false, onClick = null)
                    }
                }
            } else {
                IconButton(
                    onClick = {
                        if (!task.isDone) {
                            haptic.performHapticFeedback(HapticFeedbackType.Confirm)
                        }
                        store.launchAction { requestComplete(task) }
                    },
                    modifier =
                        Modifier
                            .sizeIn(minWidth = Tokens.Size.minimumHitArea, minHeight = Tokens.Size.minimumHitArea)
                            .testTag("tasks.row.toggle.${task.id}")
                ) {
                    TaskStatusIcon(
                        statusType = status?.statusType,
                        isDone = task.isDone,
                        color = statusColor
                    )
                }
            }

            Column(
                modifier =
                    Modifier
                        .weight(1f)
                        .padding(top = Tokens.Space.small)
                        .alpha(if (task.isDone) DONE_ALPHA else 1f),
                verticalArrangement = Arrangement.spacedBy(Tokens.Space.tight)
            ) {
                if (!selecting && pathParts != null && task.parentId != null) {
                    val pathText = pathParts.joinToString(separator = " › ")
                    val pathA11y = stringResource(R.string.tasks_row_open_path, pathText)
                    Text(
                        text = pathText,
                        style = Tokens.Typography.caption.style,
                        color = Tokens.Text.tertiary.color,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                        modifier =
                            Modifier
                                .clickable(role = Role.Button) {
                                    task.parentId?.let { parentId -> onOpenPathTask(parentId, task.id) }
                                }
                                .semantics { contentDescription = pathA11y }
                                .testTag("tasks.row.path.${task.id}")
                    )
                }

                Text(
                    text = task.title,
                    style =
                        Tokens.Typography.body.style.copy(
                            textDecoration =
                                if (task.isDone) TextDecoration.LineThrough else TextDecoration.None
                        ),
                    color = if (task.isDone) Tokens.Text.secondary.color else Tokens.Text.primary.color,
                    maxLines = if (fontScale >= LARGE_FONT_THRESHOLD) LARGE_TITLE_MAX_LINES else NORMAL_TITLE_MAX_LINES,
                    overflow = TextOverflow.Ellipsis
                )

                if (!meta.isEmpty || showBranchChip) {
                    Row(
                        horizontalArrangement = Arrangement.spacedBy(Tokens.Space.small),
                        verticalAlignment = Alignment.CenterVertically
                    ) {
                        TaskMetaLine(meta = meta, modifier = Modifier.weight(1f, fill = false))
                        if (showBranchChip) {
                            BranchChip(
                                done = subtasksDone,
                                total = subtasksTotal,
                                onClick = { onOpenBranch(task.id) },
                                taskId = task.id
                            )
                        }
                    }
                }
            }

            if (task.priority > 0L) {
                Box(
                    modifier = Modifier.heightIn(min = Tokens.Size.minimumHitArea),
                    contentAlignment = Alignment.Center
                ) {
                    TaskPriorityIcon(priority = task.priority)
                }
            }
        }
    }

    if (showSheet) {
        TaskRowSheet(
            task = task,
            store = store,
            onSelect = selection?.let { { it.begin(task.id) } },
            onDismiss = { showSheet = false }
        )
    }
}

@Composable
private fun BranchChip(done: Int, total: Int, onClick: () -> Unit, taskId: String) {
    val label = stringResource(R.string.tasks_tree_open_branch)
    Box(
        modifier = Modifier.heightIn(min = Tokens.Size.minimumHitArea),
        contentAlignment = Alignment.Center
    ) {
        Row(
            modifier =
                Modifier
                    .background(Tokens.Canvas.surfaceActive.color, RoundedCornerShape(percent = 50))
                    .clickable(role = Role.Button, onClick = onClick)
                    .padding(horizontal = Tokens.Space.small, vertical = Tokens.Space.tight)
                    .semantics(mergeDescendants = true) { contentDescription = "$label, $done/$total" }
                    .testTag("tasks.row.branch.$taskId"),
            horizontalArrangement = Arrangement.spacedBy(Tokens.Space.tight),
            verticalAlignment = Alignment.CenterVertically
        ) {
            Text(
                text = "$done/$total",
                style = Tokens.Typography.caption.style.copy(fontFeatureSettings = "tnum"),
                color = Tokens.Text.secondary.color
            )
            Icon(
                imageVector = MemryIcons.chevronForward,
                contentDescription = null,
                tint = Tokens.Text.tertiary.color,
                modifier = Modifier.size(BRANCH_CHEVRON_SIZE)
            )
        }
    }
}
