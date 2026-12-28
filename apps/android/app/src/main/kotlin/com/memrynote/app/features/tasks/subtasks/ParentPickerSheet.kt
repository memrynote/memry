package com.memrynote.app.features.tasks.subtasks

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
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.memrynote.app.R
import com.memrynote.app.design.FilterField
import com.memrynote.app.design.MemryIcons
import com.memrynote.app.design.MemrySheet
import com.memrynote.app.design.Tokens
import com.memrynote.app.features.tasks.store.TasksStore
import com.memrynote.app.features.tasks.store.makeSubtask
import com.memrynote.app.features.tasks.store.moveUnder
import com.memrynote.app.features.tasks.store.moveUnderPlaces
import com.memrynote.app.features.tasks.store.otherProjectParents
import com.memrynote.app.features.tasks.ui.TaskProjectDot
import com.memrynote.core.TaskItem
import com.memrynote.core.TaskPlace
import java.util.Locale

private val INDENT_PER_LEVEL = 16.dp
private const val DISABLED_ALPHA = 0.45f

private data class ResolvedPlace(val place: TaskPlace, val title: String, val pathTitles: List<String>)

@OptIn(ExperimentalMaterial3Api::class)
@Suppress("LongMethod")
@Composable
fun ParentPickerSheet(task: TaskItem, store: TasksStore, onDismiss: () -> Unit) {
    var places by remember(task.id) { mutableStateOf<List<TaskPlace>>(emptyList()) }
    var query by remember(task.id) { mutableStateOf("") }
    var loaded by remember(task.id) { mutableStateOf(false) }

    LaunchedEffect(task.id) {
        places = store.moveUnderPlaces(task)
        loaded = true
    }

    val data by store.data.collectAsStateWithLifecycle()
    val itemsMap = data.items
    val trimmed = query.trim()
    val needle = trimmed.lowercase(Locale.ROOT)
    val sameProject =
        remember(places, itemsMap, needle) {
            places
                .mapNotNull { place ->
                    val target = itemsMap[place.taskId] ?: return@mapNotNull null
                    val pathTitles = place.pathIds.mapNotNull { itemsMap[it]?.title }
                    ResolvedPlace(place = place, title = target.title, pathTitles = pathTitles)
                }
                .filter { resolved ->
                    needle.isEmpty() ||
                        needle in resolved.title.lowercase(Locale.ROOT) ||
                        resolved.pathTitles.any { needle in it.lowercase(Locale.ROOT) }
                }
        }
    val otherProjects = store.otherProjectParents(task, query = trimmed)
    val projectName = store.project(task.projectId)?.name

    MemrySheet(
        onDismissRequest = onDismiss,
        title = stringResource(R.string.tasks_parent_picker_title),
        skipPartiallyExpanded = true
    ) {
        Column(
            modifier =
                Modifier
                    .fillMaxWidth()
                    .padding(horizontal = Tokens.Space.screenInline, vertical = Tokens.Space.small)
                    .testTag("tasks.parentPicker"),
            verticalArrangement = Arrangement.spacedBy(Tokens.Space.small)
        ) {
            Text(
                text = stringResource(R.string.tasks_parent_picker_message, task.title),
                style = Tokens.Typography.supporting.style,
                color = Tokens.Text.secondary.color
            )
            FilterField(
                query = query,
                onQueryChange = { query = it },
                placeholder = stringResource(R.string.tasks_parent_picker_search),
                modifier = Modifier.testTag("tasks.parentPicker.search")
            )

            LazyColumn(
                modifier = Modifier.fillMaxWidth().weight(1f, fill = false),
                verticalArrangement = Arrangement.spacedBy(Tokens.Space.tight)
            ) {
                if (sameProject.isNotEmpty()) {
                    item(key = "header.same") {
                        val header =
                            if (projectName != null) {
                                stringResource(R.string.tasks_parent_picker_same_project_named, projectName)
                            } else {
                                stringResource(R.string.tasks_parent_picker_same_project)
                            }
                        SectionHeader(header)
                    }
                    items(sameProject, key = { "same:${it.place.taskId}" }) { resolved ->
                        SameProjectPlaceRow(
                            resolved = resolved,
                            isCurrentParent = resolved.place.taskId == task.parentId,
                            isThisTask = resolved.place.taskId == task.id,
                            searching = needle.isNotEmpty(),
                            onClick = {
                                onDismiss()
                                store.launchAction {
                                    moveUnder(
                                        task = task,
                                        parentId = resolved.place.taskId,
                                        parentTitle = resolved.title
                                    )
                                }
                            }
                        )
                    }
                }
                if (otherProjects.isNotEmpty()) {
                    item(key = "header.other") {
                        HorizontalDivider(color = Tokens.Line.border.color)
                        SectionHeader(stringResource(R.string.tasks_parent_picker_other_projects))
                    }
                    items(otherProjects, key = { "other:${it.id}" }) { candidate ->
                        val candidateProject = store.project(candidate.projectId)
                        OtherProjectParentRow(
                            candidate = candidate,
                            projectName = candidateProject?.name,
                            projectColor = candidateProject?.color,
                            onClick = {
                                onDismiss()
                                store.launchAction { makeSubtask(task = task, parent = candidate) }
                            }
                        )
                    }
                }
                if (loaded && sameProject.isEmpty() && otherProjects.isEmpty()) {
                    item(key = "empty") {
                        Text(
                            text = stringResource(R.string.tasks_tree_move_under_empty),
                            style = Tokens.Typography.supporting.style,
                            color = Tokens.Text.tertiary.color,
                            modifier = Modifier.padding(vertical = Tokens.Space.section)
                        )
                    }
                }
            }
        }
    }
}

@Composable
private fun SectionHeader(title: String) {
    Text(
        text = title,
        style = Tokens.Typography.caption.style,
        color = Tokens.Text.tertiary.color,
        modifier = Modifier.padding(top = Tokens.Space.small, bottom = Tokens.Space.tight)
    )
}

@Composable
private fun SameProjectPlaceRow(
    resolved: ResolvedPlace,
    isCurrentParent: Boolean,
    isThisTask: Boolean,
    searching: Boolean,
    onClick: () -> Unit
) {
    val startIndent = if (searching) 0.dp else INDENT_PER_LEVEL * resolved.place.depth.toInt()
    val enabled = resolved.place.allowed && !isThisTask
    Row(
        modifier =
            Modifier
                .fillMaxWidth()
                .heightIn(min = Tokens.Size.minimumHitArea)
                .clickable(enabled = enabled, role = Role.Button, onClick = onClick)
                .padding(start = startIndent)
                .alpha(if (enabled) 1f else DISABLED_ALPHA)
                .testTag("tasks.parentPicker.item.${resolved.place.taskId}"),
        horizontalArrangement = Arrangement.spacedBy(Tokens.Space.small),
        verticalAlignment = Alignment.CenterVertically
    ) {
        Column(modifier = Modifier.weight(1f)) {
            if (searching && resolved.pathTitles.isNotEmpty()) {
                Text(
                    text = resolved.pathTitles.joinToString(separator = " › "),
                    style = Tokens.Typography.caption.style,
                    color = Tokens.Text.tertiary.color,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis
                )
            }
            Text(
                text = resolved.title,
                style = Tokens.Typography.body.style,
                color = Tokens.Text.primary.color,
                maxLines = 2,
                overflow = TextOverflow.Ellipsis
            )
        }
        if (isThisTask) {
            Text(
                text = stringResource(R.string.tasks_tree_this_task),
                style = Tokens.Typography.caption.style,
                color = Tokens.Text.tertiary.color
            )
        } else if (isCurrentParent) {
            Icon(
                imageVector = MemryIcons.check,
                contentDescription = null,
                tint = Tokens.Text.primary.color
            )
        }
    }
}

@Composable
private fun OtherProjectParentRow(
    candidate: TaskItem,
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
                .testTag("tasks.parentPicker.item.${candidate.id}"),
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
    }
}
