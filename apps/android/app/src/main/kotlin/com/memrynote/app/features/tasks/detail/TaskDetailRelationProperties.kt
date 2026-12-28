package com.memrynote.app.features.tasks.detail

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.memrynote.app.R
import com.memrynote.app.design.MemryIcons
import com.memrynote.app.design.Tokens
import com.memrynote.app.features.tasks.store.TasksStore
import com.memrynote.app.features.tasks.store.detailMove
import com.memrynote.app.features.tasks.store.detailRemoveTag
import com.memrynote.app.features.tasks.store.promoteToTask
import com.memrynote.app.features.tasks.store.requestParentPicker
import com.memrynote.app.features.tasks.store.rowMoveTargets
import com.memrynote.app.features.tasks.ui.TaskAddPill
import com.memrynote.app.features.tasks.ui.TaskPillLabel
import com.memrynote.app.features.tasks.ui.TaskProjectDot
import com.memrynote.app.features.tasks.ui.TaskPropertyEmpty
import com.memrynote.app.features.tasks.ui.TaskPropertyRow
import com.memrynote.app.features.tasks.ui.TaskTagChip
import com.memrynote.core.TaskItem

@Composable
internal fun ProjectPropertyRow(task: TaskItem, store: TasksStore) {
    var expanded by remember { mutableStateOf(false) }
    val current = store.project(task.projectId)
    val liveTargets = store.rowMoveTargets()
    val targets =
        if (current != null && liveTargets.none { it.id == current.id }) {
            listOf(current) + liveTargets
        } else {
            liveTargets
        }

    TaskPropertyRow(
        title = stringResource(R.string.tasks_detail_field_project),
        icon = MemryIcons.folder
    ) {
        Box {
            TaskPillLabel(
                text = current?.name ?: stringResource(R.string.tasks_group_no_project),
                modifier =
                    Modifier
                        .clickable(role = Role.Button) { expanded = true }
                        .testTag("tasks.detail.project"),
                leading = { TaskProjectDot(color = current?.color) }
            )
            DropdownMenu(
                expanded = expanded,
                onDismissRequest = { expanded = false },
                containerColor = Tokens.Canvas.background.color
            ) {
                for (target in targets) {
                    DropdownMenuItem(
                        text = { Text(target.name) },
                        leadingIcon = { TaskProjectDot(color = target.color) },
                        trailingIcon =
                            if (target.id == task.projectId) {
                                { Icon(MemryIcons.check, contentDescription = null) }
                            } else {
                                null
                            },
                        onClick = {
                            expanded = false
                            store.launchAction { detailMove(task, target.id) }
                        }
                    )
                }
            }
        }
    }
}

@Suppress("LongMethod")
@Composable
internal fun ParentPropertyRow(task: TaskItem, store: TasksStore, onOpenParent: (String) -> Unit) {
    val data by store.data.collectAsStateWithLifecycle()
    var expanded by remember { mutableStateOf(false) }
    val parent = task.parentId?.let { data.items[it] }
    val a11y =
        if (parent != null) {
            stringResource(R.string.tasks_detail_parent_label, parent.title)
        } else {
            stringResource(R.string.tasks_detail_parent_none)
        }

    TaskPropertyRow(
        title = stringResource(R.string.tasks_detail_field_parent),
        icon = MemryIcons.subdirectoryArrowRight
    ) {
        Box {
            if (parent != null) {
                TaskPillLabel(
                    text = parent.title,
                    modifier =
                        Modifier
                            .clickable(role = Role.Button) { expanded = true }
                            .semantics { contentDescription = a11y }
                            .testTag("tasks.detail.parent")
                )
            } else {
                TaskPropertyEmpty(
                    modifier =
                        Modifier
                            .clickable(role = Role.Button) { store.requestParentPicker(task) }
                            .semantics { contentDescription = a11y }
                            .testTag("tasks.detail.parent")
                )
            }
            DropdownMenu(
                expanded = expanded,
                onDismissRequest = { expanded = false },
                containerColor = Tokens.Canvas.background.color
            ) {
                if (parent != null) {
                    DropdownMenuItem(
                        text = { Text(stringResource(R.string.tasks_detail_open_parent)) },
                        onClick = {
                            expanded = false
                            onOpenParent(parent.id)
                        }
                    )
                    DropdownMenuItem(
                        text = { Text(stringResource(R.string.tasks_detail_change_parent)) },
                        onClick = {
                            expanded = false
                            store.requestParentPicker(task)
                        }
                    )
                    DropdownMenuItem(
                        text = { Text(stringResource(R.string.tasks_subtask_promote)) },
                        onClick = {
                            expanded = false
                            store.launchAction { promoteToTask(task) }
                        }
                    )
                }
            }
        }
    }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
internal fun TagsPropertyRow(task: TaskItem, store: TasksStore, onOpenTagsSheet: () -> Unit) {
    TaskPropertyRow(
        title = stringResource(R.string.tasks_detail_field_tags),
        icon = MemryIcons.tag
    ) {
        FlowRow(
            horizontalArrangement = Arrangement.spacedBy(Tokens.Space.tight),
            verticalArrangement = Arrangement.spacedBy(Tokens.Space.tight),
            itemVerticalAlignment = Alignment.CenterVertically
        ) {
            for (tag in task.tags) {
                var menuExpanded by remember(tag) { mutableStateOf(false) }
                Box {
                    TaskTagChip(
                        tag = tag,
                        modifier = Modifier.clickable(role = Role.Button) { menuExpanded = true }
                    )
                    DropdownMenu(
                        expanded = menuExpanded,
                        onDismissRequest = { menuExpanded = false },
                        containerColor = Tokens.Canvas.background.color
                    ) {
                        DropdownMenuItem(
                            text = { Text(stringResource(R.string.tasks_detail_remove_tag, tag)) },
                            onClick = {
                                menuExpanded = false
                                store.launchAction { detailRemoveTag(task, tag) }
                            }
                        )
                    }
                }
            }
            val addLabel = stringResource(R.string.tasks_detail_add_tags)
            TaskAddPill(
                modifier =
                    Modifier
                        .clickable(role = Role.Button, onClick = onOpenTagsSheet)
                        .semantics { contentDescription = addLabel }
                        .testTag("tasks.detail.addTag")
            )
        }
    }
}
