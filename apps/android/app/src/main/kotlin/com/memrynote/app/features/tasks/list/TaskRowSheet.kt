package com.memrynote.app.features.tasks.list

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.sizeIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalLocale
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.memrynote.app.R
import com.memrynote.app.core.resolve
import com.memrynote.app.design.MemryIcons
import com.memrynote.app.design.MemrySheet
import com.memrynote.app.design.Tokens
import com.memrynote.app.features.tasks.dates.TaskDateSheet
import com.memrynote.app.features.tasks.dates.rescheduleOptionIcon
import com.memrynote.app.features.tasks.store.TaskListRules
import com.memrynote.app.features.tasks.store.TaskRescheduleOption
import com.memrynote.app.features.tasks.store.TasksStore
import com.memrynote.app.features.tasks.store.detailSetPriority
import com.memrynote.app.features.tasks.store.indent
import com.memrynote.app.features.tasks.store.outdent
import com.memrynote.app.features.tasks.store.promoteToTask
import com.memrynote.app.features.tasks.store.requestDelete
import com.memrynote.app.features.tasks.store.requestDuplicate
import com.memrynote.app.features.tasks.store.requestParentPicker
import com.memrynote.app.features.tasks.store.rowCanBecomeSubtask
import com.memrynote.app.features.tasks.store.rowMove
import com.memrynote.app.features.tasks.store.rowMoveTargets
import com.memrynote.app.features.tasks.store.rowReschedule
import com.memrynote.app.features.tasks.store.rowSetDue
import com.memrynote.app.features.tasks.store.rowSetStatus
import com.memrynote.app.features.tasks.store.rowStatuses
import com.memrynote.app.features.tasks.store.rowToggleArchive
import com.memrynote.app.features.tasks.ui.TaskPriorityIcon
import com.memrynote.app.features.tasks.ui.TaskProjectDot
import com.memrynote.app.features.tasks.ui.TaskStatusIcon
import com.memrynote.core.TaskItem

private enum class RowSheetPage {
    ROOT,
    PRIORITY,
    STATUS,
    MOVE_TO
}

private val QUICK_ICON_SIZE = 20.dp
private val PRIORITY_LEVELS = listOf(4L, 3L, 2L, 1L, 0L)

@OptIn(ExperimentalMaterial3Api::class)
@Suppress("LongMethod")
@Composable
fun TaskRowSheet(task: TaskItem, store: TasksStore, onDismiss: () -> Unit, onSelect: (() -> Unit)? = null) {
    val locale = LocalLocale.current.platformLocale
    var page by remember(task.id) { mutableStateOf(RowSheetPage.ROOT) }
    var showDateSheet by remember(task.id) { mutableStateOf(false) }

    val title =
        when (page) {
            RowSheetPage.ROOT -> task.title
            RowSheetPage.PRIORITY -> stringResource(R.string.tasks_detail_field_priority)
            RowSheetPage.STATUS -> stringResource(R.string.tasks_detail_field_status)
            RowSheetPage.MOVE_TO -> stringResource(R.string.tasks_row_move_to)
        }

    MemrySheet(
        onDismissRequest = onDismiss,
        title = title,
        skipPartiallyExpanded = true
    ) {
        Column(
            modifier =
                Modifier
                    .fillMaxWidth()
                    .verticalScroll(rememberScrollState())
                    .padding(horizontal = Tokens.Space.screenInline, vertical = Tokens.Space.small)
                    .testTag("tasks.rowSheet"),
            verticalArrangement = Arrangement.spacedBy(Tokens.Space.tight)
        ) {
            when (page) {
                RowSheetPage.ROOT -> {
                    RowSheetRootContent(
                        task = task,
                        store = store,
                        onDismiss = onDismiss,
                        onSelect = onSelect,
                        onPickDate = { showDateSheet = true },
                        onOpenPage = { page = it }
                    )
                }

                RowSheetPage.PRIORITY -> {
                    SheetBackRow(onClick = { page = RowSheetPage.ROOT })
                    for (level in PRIORITY_LEVELS) {
                        SheetActionRow(
                            label = TaskListRules.priorityLabel(level).resolve(),
                            leading = { TaskPriorityIcon(priority = level, showEmpty = true) },
                            selected = task.priority == level,
                            onClick = {
                                onDismiss()
                                store.launchAction { detailSetPriority(task, level) }
                            }
                        )
                    }
                }

                RowSheetPage.STATUS -> {
                    SheetBackRow(onClick = { page = RowSheetPage.ROOT })
                    for (status in store.rowStatuses(task)) {
                        SheetActionRow(
                            label = status.name,
                            leading = {
                                TaskStatusIcon(
                                    statusType = status.statusType,
                                    isDone = status.statusType == "done",
                                    color = Tokens.Palette.color(status.color)
                                )
                            },
                            selected = status.id == task.statusId,
                            onClick = {
                                onDismiss()
                                store.launchAction { rowSetStatus(task, status) }
                            }
                        )
                    }
                }

                RowSheetPage.MOVE_TO -> {
                    SheetBackRow(onClick = { page = RowSheetPage.ROOT })
                    for (target in store.rowMoveTargets()) {
                        SheetActionRow(
                            label = target.name,
                            leading = { TaskProjectDot(color = target.color) },
                            selected = target.id == task.projectId,
                            onClick = {
                                onDismiss()
                                store.launchAction { rowMove(task, target) }
                            }
                        )
                    }
                }
            }
        }
    }

    if (showDateSheet) {
        TaskDateSheet(
            title = stringResource(R.string.tasks_row_date),
            date = task.dueDate,
            time = task.dueTime,
            allowsTime = false,
            store = store,
            onDismiss = { showDateSheet = false },
            onCommit = { picked, _ ->
                onDismiss()
                store.launchAction {
                    if (picked == null) {
                        rowReschedule(task, TaskRescheduleOption.REMOVE_DATE)
                    } else {
                        rowSetDue(task, picked, locale)
                    }
                }
            }
        )
    }
}

@Suppress("LongMethod", "CyclomaticComplexMethod", "LongParameterList")
@Composable
private fun RowSheetRootContent(
    task: TaskItem,
    store: TasksStore,
    onDismiss: () -> Unit,
    onSelect: (() -> Unit)?,
    onPickDate: () -> Unit,
    onOpenPage: (RowSheetPage) -> Unit
) {
    val data by store.data.collectAsStateWithLifecycle()
    val treeEntry = data.tree[task.id]
    val indentTarget = treeEntry?.indentUnder?.let { data.items[it] }
    val hasOutdent = treeEntry?.outdentTo != null
    val canMoveUnder = task.parentId != null || store.rowCanBecomeSubtask(task)
    val statuses = store.rowStatuses(task)

    Row(
        modifier = Modifier.fillMaxWidth().padding(vertical = Tokens.Space.tight),
        horizontalArrangement = Arrangement.SpaceEvenly
    ) {
        for (option in TaskRescheduleOption.entries) {
            if (option == TaskRescheduleOption.REMOVE_DATE && task.dueDate == null) continue
            val label = option.title.resolve()
            Column(
                modifier =
                    Modifier
                        .sizeIn(minWidth = Tokens.Size.minimumHitArea, minHeight = Tokens.Size.minimumHitArea)
                        .clickable(role = Role.Button) {
                            onDismiss()
                            store.launchAction { rowReschedule(task, option) }
                        }
                        .padding(Tokens.Space.tight)
                        .semantics(mergeDescendants = true) { contentDescription = label }
                        .testTag("tasks.rowSheet.reschedule.${option.rawValue}"),
                horizontalAlignment = Alignment.CenterHorizontally,
                verticalArrangement = Arrangement.spacedBy(Tokens.Space.tight)
            ) {
                Icon(
                    imageVector = rescheduleOptionIcon(option),
                    contentDescription = null,
                    tint =
                        if (option == TaskRescheduleOption.REMOVE_DATE) {
                            Tokens.Interaction.destructive.color
                        } else {
                            Tokens.Text.primary.color
                        },
                    modifier = Modifier.size(QUICK_ICON_SIZE)
                )
                Text(
                    text = label,
                    style = Tokens.Typography.caption.style,
                    color = Tokens.Text.secondary.color,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis
                )
            }
        }
    }

    HorizontalDivider(color = Tokens.Line.border.color)

    SheetActionRow(
        label = stringResource(R.string.tasks_row_date),
        icon = MemryIcons.calendar,
        opensSubpage = true,
        onClick = onPickDate
    )
    SheetActionRow(
        label = stringResource(R.string.tasks_detail_field_priority),
        icon = MemryIcons.flag,
        opensSubpage = true,
        onClick = { onOpenPage(RowSheetPage.PRIORITY) }
    )
    if (statuses.isNotEmpty()) {
        SheetActionRow(
            label = stringResource(R.string.tasks_detail_field_status),
            icon = MemryIcons.checkCircle,
            opensSubpage = true,
            onClick = { onOpenPage(RowSheetPage.STATUS) }
        )
    }
    SheetActionRow(
        label = stringResource(R.string.tasks_row_move_to),
        icon = MemryIcons.folder,
        opensSubpage = true,
        onClick = { onOpenPage(RowSheetPage.MOVE_TO) }
    )

    if (onSelect != null) {
        SheetActionRow(
            label = stringResource(R.string.tasks_date_natural_select),
            icon = MemryIcons.checkCircle,
            onClick = {
                onDismiss()
                onSelect()
            }
        )
    }
    val hasTreeActions = indentTarget != null || hasOutdent || task.parentId != null || canMoveUnder
    if (hasTreeActions) {
        HorizontalDivider(color = Tokens.Line.border.color)
        if (indentTarget != null) {
            SheetActionRow(
                label = stringResource(R.string.tasks_tree_indent, indentTarget.title),
                icon = MemryIcons.indentIncrease,
                onClick = {
                    onDismiss()
                    store.launchAction { indent(task) }
                }
            )
        }
        if (hasOutdent) {
            SheetActionRow(
                label = stringResource(R.string.tasks_tree_outdent),
                icon = MemryIcons.indentDecrease,
                onClick = {
                    onDismiss()
                    store.launchAction { outdent(task) }
                }
            )
        }
        if (task.parentId != null) {
            SheetActionRow(
                label = stringResource(R.string.tasks_tree_top_level),
                icon = MemryIcons.indentDecrease,
                onClick = {
                    onDismiss()
                    store.launchAction { promoteToTask(task) }
                }
            )
        }
        if (canMoveUnder) {
            SheetActionRow(
                label = stringResource(R.string.tasks_tree_move_under),
                icon = MemryIcons.subdirectoryArrowRight,
                onClick = {
                    onDismiss()
                    store.requestParentPicker(task)
                }
            )
        }
    }

    HorizontalDivider(color = Tokens.Line.border.color)

    SheetActionRow(
        label = stringResource(R.string.tasks_row_duplicate),
        icon = MemryIcons.duplicate,
        onClick = {
            onDismiss()
            store.launchAction { requestDuplicate(task) }
        }
    )
    SheetActionRow(
        label =
            stringResource(
                if (task.archivedAt == null) R.string.tasks_row_archive else R.string.tasks_row_unarchive
            ),
        icon = if (task.archivedAt == null) MemryIcons.archive else MemryIcons.unarchive,
        onClick = {
            onDismiss()
            store.launchAction { rowToggleArchive(task) }
        }
    )
    SheetActionRow(
        label = stringResource(R.string.tasks_row_delete),
        icon = MemryIcons.delete,
        destructive = true,
        onClick = {
            onDismiss()
            store.launchAction { requestDelete(task) }
        }
    )
}
