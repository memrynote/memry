package com.memrynote.app.features.tasks.composer

import android.text.format.DateFormat
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalLocale
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.memrynote.app.R
import com.memrynote.app.core.resolve
import com.memrynote.app.design.MemryIcons
import com.memrynote.app.design.Tokens
import com.memrynote.app.features.tasks.dates.TaskWhenActions
import com.memrynote.app.features.tasks.dates.TaskWhenMenuContent
import com.memrynote.app.features.tasks.projects.ProjectEditor
import com.memrynote.app.features.tasks.store.DraftReminder
import com.memrynote.app.features.tasks.store.TaskDueLabel
import com.memrynote.app.features.tasks.store.TaskListRules
import com.memrynote.app.features.tasks.store.TasksStore
import com.memrynote.app.features.tasks.store.rowMoveTargets
import com.memrynote.app.features.tasks.ui.TaskComposerChip
import com.memrynote.app.features.tasks.ui.TaskPillIcon
import com.memrynote.app.features.tasks.ui.TaskPillTone
import com.memrynote.app.features.tasks.ui.TaskPriorityIcon
import com.memrynote.app.features.tasks.ui.TaskProjectDot
import com.memrynote.app.features.tasks.ui.dueToneChipColor
import com.memrynote.core.RepeatRule

private val CHIP_ICON_SIZE = 14.dp
private val PRIORITY_LEVELS = listOf(4L, 3L, 2L, 1L, 0L)

@Suppress("LongParameterList", "LongMethod")
@Composable
fun TaskComposerChips(
    store: TasksStore,
    values: TaskComposerValues,
    onSetRule: (RepeatRule?) -> Unit,
    onReminder: (DraftReminder?) -> Unit,
    onSetDueDate: (String?) -> Unit,
    onOpenWhenSheet: (Boolean) -> Unit,
    onSetPriority: (Long) -> Unit,
    onSelectProject: (String) -> Unit,
    onSelectStatus: (String) -> Unit,
    onToggleTag: (String) -> Unit,
    onNewTagInline: () -> Unit,
    onOpenParentPicker: () -> Unit,
    onOpenStartDate: () -> Unit,
    onOpenHelp: () -> Unit,
    modifier: Modifier = Modifier
) {
    val context = LocalContext.current
    val locale = LocalLocale.current.platformLocale
    val is24Hour = DateFormat.is24HourFormat(context)
    val dueLabel =
        values.dueDate?.let { date ->
            TaskDueLabel.make(
                date = date,
                time = values.dueTime,
                today = store.today(),
                isDone = false,
                is24Hour = is24Hour,
                locale = locale
            )
        }
    val data by store.data.collectAsStateWithLifecycle()
    val project = store.project(values.projectId)
    val statuses = project?.statuses.orEmpty().sortedBy { it.position }
    val currentStatus = statuses.firstOrNull { it.id == values.statusId } ?: statuses.firstOrNull()
    val parentTitle = values.parentId?.let { data.items[it]?.title }

    LazyRow(
        modifier = modifier.fillMaxWidth(),
        horizontalArrangement = Arrangement.spacedBy(Tokens.Space.small),
        verticalAlignment = Alignment.CenterVertically
    ) {
        item(key = "date") {
            DateChip(
                store = store,
                dueDate = values.dueDate,
                dueLabel = dueLabel,
                rule = values.rule,
                onSetRule = onSetRule,
                reminder = values.reminder,
                onReminder = onReminder,
                onSetDueDate = onSetDueDate,
                onOpenWhenSheet = onOpenWhenSheet
            )
        }
        item(key = "priority") {
            PriorityChip(priority = values.priority, onSetPriority = onSetPriority)
        }
        item(key = "project") {
            ProjectChip(
                store = store,
                projectName = project?.name,
                projectColor = project?.color,
                selectedProjectId = values.projectId,
                onSelectProject = onSelectProject
            )
        }
        item(key = "tags") {
            TagsChip(
                store = store,
                selectedTags = values.tags,
                onToggleTag = onToggleTag,
                onNewTagInline = onNewTagInline
            )
        }
        item(key = "more") {
            MoreChip(
                statuses = statuses,
                currentStatusName = currentStatus?.name,
                currentStatusId = currentStatus?.id,
                parentTitle = parentTitle,
                startDate = values.startDate,
                reminder = values.reminder,
                onReminder = onReminder,
                onSelectStatus = onSelectStatus,
                onOpenParentPicker = onOpenParentPicker,
                onOpenStartDate = onOpenStartDate,
                onOpenWhenSheet = onOpenWhenSheet,
                onOpenHelp = onOpenHelp
            )
        }
    }
}

@Suppress("LongParameterList")
@Composable
private fun DateChip(
    store: TasksStore,
    dueDate: String?,
    dueLabel: TaskDueLabel?,
    rule: RepeatRule?,
    onSetRule: (RepeatRule?) -> Unit,
    reminder: DraftReminder?,
    onReminder: (DraftReminder?) -> Unit,
    onSetDueDate: (String?) -> Unit,
    onOpenWhenSheet: (Boolean) -> Unit
) {
    var expanded by remember { mutableStateOf(false) }
    val dateText =
        dueLabel?.let { label ->
            val day = label.day.resolve()
            if (label.time != null) "$day ${label.time}" else day
        }
    val tone = dueLabel?.let { TaskPillTone.Inked(dueToneChipColor(it.tone)) } ?: TaskPillTone.Neutral
    val a11y =
        if (dateText != null) {
            stringResource(R.string.tasks_composer_date_label, dateText)
        } else {
            stringResource(R.string.tasks_composer_date_none)
        }

    Box {
        TaskComposerChip(
            text = dateText ?: stringResource(R.string.tasks_row_date),
            tone = tone,
            modifier =
                Modifier
                    .clickable(role = Role.Button) { expanded = true }
                    .semantics { contentDescription = a11y }
                    .testTag("tasks.addTask.date")
        ) {
            TaskPillIcon(icon = MemryIcons.calendar, tint = if (dueLabel != null) tone.foreground() else null)
            if (reminder != null) TaskPillIcon(icon = MemryIcons.notifications)
            if (rule != null) {
                Icon(
                    imageVector = MemryIcons.repeat,
                    contentDescription = null,
                    tint = Tokens.Task.repeatMark.color,
                    modifier = Modifier.size(CHIP_ICON_SIZE)
                )
            }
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
                        date = dueDate,
                        rule = rule,
                        setRule = onSetRule,
                        setDate = { picked -> onSetDueDate(picked) },
                        removeDate = { onSetDueDate(null) },
                        setReminder = onReminder,
                        customReminder = { onOpenWhenSheet(true) },
                        pickDateTime = { onOpenWhenSheet(false) }
                    ),
                onDismiss = { expanded = false }
            )
        }
    }
}

@Composable
private fun PriorityChip(priority: Long, onSetPriority: (Long) -> Unit) {
    var expanded by remember { mutableStateOf(false) }
    val label = TaskListRules.priorityLabel(priority).resolve()
    val tone = if (priority > 0L) TaskPillTone.Inked(Tokens.Task.priority(priority)) else TaskPillTone.Neutral

    Box {
        TaskComposerChip(
            text = if (priority > 0L) label else stringResource(R.string.tasks_detail_field_priority),
            tone = tone,
            modifier =
                Modifier
                    .clickable(role = Role.Button) { expanded = true }
                    .testTag("tasks.addTask.priority")
        ) {
            if (priority > 0L) {
                TaskPriorityIcon(priority = priority)
            } else {
                TaskPillIcon(icon = MemryIcons.flag)
            }
        }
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
                        if (level == priority) {
                            { Icon(MemryIcons.check, contentDescription = null) }
                        } else {
                            null
                        },
                    onClick = {
                        expanded = false
                        onSetPriority(level)
                    },
                    modifier = Modifier.testTag("tasks.addTask.priority.$level")
                )
            }
        }
    }
}

@Composable
private fun ProjectChip(
    store: TasksStore,
    projectName: String?,
    projectColor: String?,
    selectedProjectId: String?,
    onSelectProject: (String) -> Unit
) {
    var expanded by remember { mutableStateOf(false) }
    val targets = store.rowMoveTargets()
    var creating by rememberSaveable { mutableStateOf(false) }
    if (creating) {
        ProjectEditor(store, null, close = { creating = false }, saved = onSelectProject)
    }

    Box {
        TaskComposerChip(
            text = projectName ?: stringResource(R.string.tasks_composer_no_project),
            modifier =
                Modifier
                    .clickable(role = Role.Button) { expanded = true }
                    .testTag("tasks.addTask.project")
        ) {
            if (projectName != null) {
                TaskProjectDot(color = projectColor)
            } else {
                TaskPillIcon(icon = MemryIcons.folder)
            }
        }
        DropdownMenu(
            expanded = expanded,
            onDismissRequest = { expanded = false },
            containerColor = Tokens.Canvas.background.color
        ) {
            DropdownMenuItem(
                text = { Text(stringResource(R.string.tasks_project_new_project)) },
                onClick = {
                    expanded = false
                    creating = true
                }
            )
            for (target in targets) {
                DropdownMenuItem(
                    text = { Text(target.name) },
                    leadingIcon = { TaskProjectDot(color = target.color) },
                    trailingIcon =
                        if (target.id == selectedProjectId) {
                            { Icon(MemryIcons.check, contentDescription = null) }
                        } else {
                            null
                        },
                    onClick = {
                        expanded = false
                        onSelectProject(target.id)
                    },
                    modifier = Modifier.testTag("tasks.addTask.project.${target.id}")
                )
            }
        }
    }
}
