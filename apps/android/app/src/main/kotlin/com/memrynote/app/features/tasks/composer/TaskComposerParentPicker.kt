package com.memrynote.app.features.tasks.composer

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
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
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.style.TextOverflow
import com.memrynote.app.R
import com.memrynote.app.design.FilterField
import com.memrynote.app.design.MemryIcons
import com.memrynote.app.design.MemrySheet
import com.memrynote.app.design.Tokens
import com.memrynote.app.features.tasks.dates.TaskDateSheet
import com.memrynote.app.features.tasks.dates.TaskWhenDraft
import com.memrynote.app.features.tasks.dates.TaskWhenSheet
import com.memrynote.app.features.tasks.dates.TaskWhenTarget
import com.memrynote.app.features.tasks.store.TasksStore
import com.memrynote.app.features.tasks.store.parentCandidates
import com.memrynote.app.features.tasks.ui.TaskProjectDot
import com.memrynote.core.TaskItem
import java.util.Locale

@OptIn(ExperimentalMaterial3Api::class)
@Suppress("LongMethod")
@Composable
fun TaskComposerParentPicker(
    store: TasksStore,
    currentProjectId: String?,
    selectedParentId: String?,
    onSelect: (TaskItem?) -> Unit,
    onDismiss: () -> Unit
) {
    var query by remember { mutableStateOf("") }
    val needle = query.trim().lowercase(Locale.ROOT)
    val candidates =
        store.parentCandidates().filter { task ->
            needle.isEmpty() || needle in task.title.lowercase(Locale.ROOT)
        }
    val inProject = candidates.filter { it.projectId == currentProjectId }
    val otherProjects = candidates.filter { it.projectId != currentProjectId }

    MemrySheet(
        onDismissRequest = onDismiss,
        title = stringResource(R.string.tasks_detail_field_parent),
        skipPartiallyExpanded = true
    ) {
        Column(
            modifier =
                Modifier
                    .fillMaxWidth()
                    .padding(horizontal = Tokens.Space.screenInline, vertical = Tokens.Space.small)
                    .testTag("tasks.addTask.parentPicker"),
            verticalArrangement = Arrangement.spacedBy(Tokens.Space.small)
        ) {
            FilterField(
                query = query,
                onQueryChange = { query = it },
                placeholder = stringResource(R.string.tasks_search_tasks)
            )
            LazyColumn(
                modifier = Modifier.fillMaxWidth().weight(1f, fill = false),
                verticalArrangement = Arrangement.spacedBy(Tokens.Space.tight)
            ) {
                item(key = "none") {
                    Row(
                        modifier =
                            Modifier
                                .fillMaxWidth()
                                .heightIn(min = Tokens.Size.minimumHitArea)
                                .clickable(role = Role.Button) {
                                    onSelect(null)
                                    onDismiss()
                                }
                                .testTag("tasks.addTask.parent.none"),
                        verticalAlignment = Alignment.CenterVertically
                    ) {
                        Text(
                            text = stringResource(R.string.tasks_no_parent),
                            style = Tokens.Typography.body.style,
                            color = Tokens.Text.primary.color,
                            modifier = Modifier.weight(1f)
                        )
                        if (selectedParentId == null) {
                            Icon(MemryIcons.check, contentDescription = null, tint = Tokens.Text.primary.color)
                        }
                    }
                }
                if (inProject.isNotEmpty()) {
                    item(key = "header.this") {
                        HorizontalDivider(color = Tokens.Line.border.color)
                        Text(
                            text = stringResource(R.string.tasks_parent_this_project),
                            style = Tokens.Typography.caption.style,
                            color = Tokens.Text.tertiary.color,
                            modifier = Modifier.padding(top = Tokens.Space.small)
                        )
                    }
                    items(inProject, key = { "this:${it.id}" }) { candidate ->
                        ComposerParentRow(
                            candidate = candidate,
                            selected = candidate.id == selectedParentId,
                            projectName = null,
                            projectColor = null,
                            onClick = {
                                onSelect(candidate)
                                onDismiss()
                            }
                        )
                    }
                }
                if (otherProjects.isNotEmpty()) {
                    item(key = "header.other") {
                        HorizontalDivider(color = Tokens.Line.border.color)
                        Text(
                            text = stringResource(R.string.tasks_parent_other_projects),
                            style = Tokens.Typography.caption.style,
                            color = Tokens.Text.tertiary.color,
                            modifier = Modifier.padding(top = Tokens.Space.small)
                        )
                    }
                    items(otherProjects, key = { "other:${it.id}" }) { candidate ->
                        val project = store.project(candidate.projectId)
                        ComposerParentRow(
                            candidate = candidate,
                            selected = candidate.id == selectedParentId,
                            projectName = project?.name,
                            projectColor = project?.color,
                            onClick = {
                                onSelect(candidate)
                                onDismiss()
                            }
                        )
                    }
                }
            }
        }
    }
}

@Composable
private fun ComposerParentRow(
    candidate: TaskItem,
    selected: Boolean,
    projectName: String?,
    projectColor: String?,
    onClick: () -> Unit
) {
    Row(
        modifier =
            Modifier
                .fillMaxWidth()
                .heightIn(min = Tokens.Size.minimumHitArea)
                .clickable(role = Role.Button, onClick = onClick)
                .testTag("tasks.addTask.parent.${candidate.id}"),
        horizontalArrangement = Arrangement.spacedBy(Tokens.Space.small),
        verticalAlignment = Alignment.CenterVertically
    ) {
        Column(modifier = Modifier.weight(1f)) {
            Text(
                text = candidate.title,
                style = Tokens.Typography.body.style,
                color = Tokens.Text.primary.color,
                maxLines = 2,
                overflow = TextOverflow.Ellipsis
            )
            if (projectName != null) {
                Row(
                    horizontalArrangement = Arrangement.spacedBy(Tokens.Space.tight),
                    verticalAlignment = Alignment.CenterVertically
                ) {
                    TaskProjectDot(color = projectColor)
                    Text(
                        text = projectName,
                        style = Tokens.Typography.caption.style,
                        color = Tokens.Text.tertiary.color,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis
                    )
                }
            }
        }
        if (selected) {
            Icon(MemryIcons.check, contentDescription = null, tint = Tokens.Text.primary.color)
        }
    }
}

@Suppress("LongParameterList", "LongMethod")
@Composable
internal fun TaskComposerOverlays(
    store: TasksStore,
    values: TaskComposerValues,
    draft: TaskComposerDraft,
    onDraftChange: (TaskComposerDraft) -> Unit,
    showWhenSheet: Boolean,
    onDismissWhenSheet: () -> Unit,
    showStartSheet: Boolean,
    onDismissStartSheet: () -> Unit,
    showParentPicker: Boolean,
    onDismissParentPicker: () -> Unit,
    showHelpSheet: Boolean,
    onDismissHelpSheet: () -> Unit
) {
    if (showWhenSheet) {
        val initial =
            TaskWhenDraft(
                date = values.dueDate,
                time = values.dueTime,
                startDate = values.startDate,
                rule = values.rule,
                repeatFrom = values.repeatFrom
            )
        TaskWhenSheet(
            store = store,
            target = TaskWhenTarget.Draft(initial),
            onDismiss = onDismissWhenSheet,
            onCommitDraft = { next, _ ->
                onDraftChange(
                    draft.copy(
                        due =
                            if (next.date == null) {
                                TaskComposerDraft.Due.Cleared
                            } else {
                                TaskComposerDraft.Due.Set(next.date, next.time)
                            },
                        startDate = next.startDate,
                        rule =
                            if (next.rule == null) {
                                TaskComposerDraft.Rule.Cleared
                            } else {
                                TaskComposerDraft.Rule.Set(next.rule, next.repeatFrom)
                            }
                    )
                )
            }
        )
    }

    if (showStartSheet) {
        TaskDateSheet(
            title = stringResource(R.string.tasks_detail_field_start_date),
            date = values.startDate,
            time = null,
            allowsTime = false,
            store = store,
            onDismiss = onDismissStartSheet,
            onCommit = { picked, _ -> onDraftChange(draft.copy(startDate = picked)) }
        )
    }

    if (showParentPicker) {
        TaskComposerParentPicker(
            store = store,
            currentProjectId = values.projectId,
            selectedParentId = values.parentId,
            onSelect = { parent ->
                onDraftChange(
                    draft.copy(
                        parentId = parent?.id,
                        projectId = parent?.projectId ?: draft.projectId
                    )
                )
            },
            onDismiss = onDismissParentPicker
        )
    }

    if (showHelpSheet) {
        QuickAddHelpSheet(onDismiss = onDismissHelpSheet)
    }
}
