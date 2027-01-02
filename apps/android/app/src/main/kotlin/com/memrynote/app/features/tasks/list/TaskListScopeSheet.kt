package com.memrynote.app.features.tasks.list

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
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.memrynote.app.R
import com.memrynote.app.design.FilterField
import com.memrynote.app.design.MemryIcons
import com.memrynote.app.design.MemrySheet
import com.memrynote.app.design.Tokens
import com.memrynote.app.features.tasks.store.TasksStore
import com.memrynote.app.features.tasks.store.rowMoveTargets
import com.memrynote.app.features.tasks.store.selectProject
import com.memrynote.app.features.tasks.store.toggleSavedFilter
import com.memrynote.app.features.tasks.ui.TaskProjectDot
import java.util.Locale

@OptIn(ExperimentalMaterial3Api::class)
@Suppress("LongMethod")
@Composable
fun TaskListScopeSheet(store: TasksStore, onDismiss: () -> Unit) {
    val data by store.data.collectAsStateWithLifecycle()
    val view by store.view.collectAsStateWithLifecycle()
    var query by remember { mutableStateOf("") }
    val selectedProjectId = view.projectId
    val liveProjects = remember(data.version) { store.rowMoveTargets() }
    val needle = query.trim().lowercase(Locale.ROOT)
    val filtered =
        remember(liveProjects, needle) {
            if (needle.isEmpty()) {
                liveProjects
            } else {
                liveProjects.filter { needle in it.name.lowercase(Locale.ROOT) }
            }
        }

    MemrySheet(
        onDismissRequest = onDismiss,
        title = stringResource(R.string.tasks_project_scope),
        skipPartiallyExpanded = true
    ) {
        Column(
            modifier =
                Modifier
                    .fillMaxWidth()
                    .padding(horizontal = Tokens.Space.screenInline, vertical = Tokens.Space.small)
                    .testTag("tasks.scope.sheet"),
            verticalArrangement = Arrangement.spacedBy(Tokens.Space.small)
        ) {
            FilterField(
                query = query,
                onQueryChange = { query = it },
                placeholder = stringResource(R.string.tasks_search_projects),
                modifier = Modifier.testTag("tasks.scope.search")
            )
            LazyColumn(
                modifier = Modifier.fillMaxWidth().weight(1f, fill = false),
                verticalArrangement = Arrangement.spacedBy(Tokens.Space.tight)
            ) {
                item(key = "all") {
                    Row(
                        modifier =
                            Modifier
                                .fillMaxWidth()
                                .heightIn(min = Tokens.Size.minimumHitArea)
                                .clickable(role = Role.Button) {
                                    onDismiss()
                                    store.launchAction { selectProject(null) }
                                }
                                .testTag("tasks.scope.all"),
                        horizontalArrangement = Arrangement.spacedBy(Tokens.Space.small),
                        verticalAlignment = Alignment.CenterVertically
                    ) {
                        Icon(MemryIcons.folder, contentDescription = null, tint = Tokens.Text.secondary.color)
                        Text(
                            text = stringResource(R.string.tasks_all_projects),
                            style = Tokens.Typography.body.style,
                            color = Tokens.Text.primary.color,
                            modifier = Modifier.weight(1f)
                        )
                        if (selectedProjectId == null && data.activeSavedFilterId == null) {
                            Icon(MemryIcons.check, contentDescription = null, tint = Tokens.Text.primary.color)
                        }
                    }
                }
                val starred = data.savedFilters.filter { it.starred && it.name.contains(needle, ignoreCase = true) }
                items(starred, key = { "filter:${it.id}" }) { filter ->
                    Row(
                        modifier =
                            Modifier
                                .fillMaxWidth()
                                .heightIn(min = Tokens.Size.minimumHitArea)
                                .clickable(role = Role.Button) {
                                    onDismiss()
                                    store.launchAction { toggleSavedFilter(filter) }
                                }
                                .testTag("tasks.scope.filter.${filter.id}"),
                        horizontalArrangement = Arrangement.spacedBy(Tokens.Space.small),
                        verticalAlignment = Alignment.CenterVertically
                    ) {
                        Icon(MemryIcons.star, contentDescription = null)
                        Text(filter.name, modifier = Modifier.weight(1f))
                        if (data.activeSavedFilterId == filter.id) {
                            Icon(MemryIcons.check, contentDescription = null)
                        }
                    }
                }
                if (filtered.isNotEmpty()) {
                    item(key = "divider") {
                        HorizontalDivider(color = Tokens.Line.border.color)
                    }
                    items(filtered, key = { it.id }) { project ->
                        Row(
                            modifier =
                                Modifier
                                    .fillMaxWidth()
                                    .heightIn(min = Tokens.Size.minimumHitArea)
                                    .clickable(role = Role.Button) {
                                        onDismiss()
                                        store.launchAction { selectProject(project.id) }
                                    }
                                    .testTag("tasks.scope.project.${project.id}"),
                            horizontalArrangement = Arrangement.spacedBy(Tokens.Space.small),
                            verticalAlignment = Alignment.CenterVertically
                        ) {
                            TaskProjectDot(color = project.color)
                            Text(
                                text = project.name,
                                style = Tokens.Typography.body.style,
                                color = Tokens.Text.primary.color,
                                maxLines = 1,
                                overflow = TextOverflow.Ellipsis,
                                modifier = Modifier.weight(1f)
                            )
                            if (project.id == selectedProjectId) {
                                Icon(MemryIcons.check, contentDescription = null, tint = Tokens.Text.primary.color)
                            }
                        }
                    }
                } else if (starred.isEmpty()) {
                    item(key = "empty") {
                        Text(
                            text = stringResource(R.string.tasks_no_projects),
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
