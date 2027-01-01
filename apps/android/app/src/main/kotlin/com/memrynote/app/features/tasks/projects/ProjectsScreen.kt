package com.memrynote.app.features.tasks.projects

import androidx.compose.foundation.combinedClickable
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.Scaffold
import androidx.compose.material3.SnackbarHostState
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.TopAppBar
import androidx.compose.material3.pulltorefresh.PullToRefreshBox
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.memrynote.app.R
import com.memrynote.app.design.ErrorNotice
import com.memrynote.app.design.MemryIcons
import com.memrynote.app.design.ReorderItem
import com.memrynote.app.design.Tokens
import com.memrynote.app.design.UndoSnackbarHost
import com.memrynote.app.design.rememberReorderState
import com.memrynote.app.features.tasks.store.TasksStore
import com.memrynote.app.features.tasks.store.archiveProject
import com.memrynote.app.features.tasks.store.reorderProjects
import com.memrynote.app.features.tasks.ui.TasksToastEffect
import com.memrynote.core.ProjectItem
import com.memrynote.core.ProjectStats

@OptIn(ExperimentalMaterial3Api::class)
@Suppress("LongMethod")
@Composable
fun ProjectsScreen(store: TasksStore, back: () -> Unit, open: (String) -> Unit) {
    val data by store.data.collectAsStateWithLifecycle()
    val failure by store.failure.collectAsStateWithLifecycle()
    val loading by store.isLoading.collectAsStateWithLifecycle()
    var stats by remember { mutableStateOf(emptyMap<String, ProjectStats>()) }
    var editor by rememberSaveable { mutableStateOf<String?>(null) }
    var deleting by rememberSaveable { mutableStateOf<String?>(null) }
    var archived by rememberSaveable { mutableStateOf(false) }
    var reorder by rememberSaveable { mutableStateOf(false) }
    val host = remember { SnackbarHostState() }
    TasksToastEffect(store, host)
    LaunchedEffect(store) { store.loadIfNeeded() }
    LaunchedEffect(data.version) {
        val today = store.today()
        stats = store.read { it.projectStats(true, today) }.orEmpty().associateBy { it.projectId }
    }
    val active = data.projects.filter { it.archivedAt == null }
    val hidden = data.projects.filter { it.archivedAt != null }
    Scaffold(
        snackbarHost = { UndoSnackbarHost(host, tag = "tasks.toast") },
        topBar = {
            TopAppBar(
                title = { Text(stringResource(R.string.tasks_project_projects_title)) },
                navigationIcon = {
                    IconButton(onClick = back) { Icon(MemryIcons.back, stringResource(R.string.design_back)) }
                },
                actions = {
                    if (active.size > 1) {
                        TextButton(onClick = { reorder = !reorder }) {
                            val label = if (reorder) {
                                R.string.tasks_detail_done
                            } else {
                                R.string.tasks_project_reorder_projects
                            }
                            Text(stringResource(label))
                        }
                    }
                    if (!reorder) {
                        IconButton(onClick = { editor = "" }) {
                            Icon(MemryIcons.add, stringResource(R.string.tasks_project_new_project))
                        }
                    }
                }
            )
        }
    ) { padding ->
        PullToRefreshBox(loading, { store.launchAction { sync() } }, Modifier.padding(padding).fillMaxSize()) {
            Column(Modifier.padding(horizontal = Tokens.Space.screenInline)) {
                failure?.let { ErrorNotice(error = it) }
                if (reorder) {
                    ProjectOrder(store, active)
                } else {
                    LazyColumn {
                        if (active.isEmpty()) item { Text(stringResource(R.string.tasks_no_projects)) }
                        items(active, key = { it.id }) { project ->
                            ProjectRow(store, project, stats[project.id], open, { editor = it }, { deleting = it })
                        }
                        if (hidden.isNotEmpty()) {
                            item {
                                TextButton(onClick = { archived = !archived }) {
                                    Text(stringResource(R.string.tasks_tab_archived) + " · " + hidden.size)
                                }
                            }
                            if (archived) {
                                items(hidden, key = { it.id }) { project ->
                                    ProjectRow(store, project, stats[project.id], open, {
                                        editor = it
                                    }, { deleting = it })
                                }
                            }
                        }
                    }
                }
            }
        }
    }
    if (editor == "" || editor in data.projectsById) {
        ProjectEditor(store, data.projectsById[editor], { editor = null })
    }
    data.projectsById[deleting]?.let { ProjectDelete(store, it, { deleting = null }, { deleting = null }) }
}

@Composable
private fun ProjectOrder(store: TasksStore, active: List<ProjectItem>) {
    var rows by remember(active) { mutableStateOf(active) }
    val list = rememberLazyListState()
    val reorder = rememberReorderState(
        list,
        onMove = { from, to ->
            val source = rows.indexOfFirst { it.id == from }
            val target = rows.indexOfFirst { it.id == to }
            if (source >= 0 && target >= 0) rows = rows.toMutableList().apply { add(target, removeAt(source)) }
        },
        onDrop = { store.launchAction { reorderProjects(rows.map { it.id }) } }
    )
    LazyColumn(state = list) {
        items(rows, key = { it.id }) { project ->
            ReorderItem(reorder, project.id) {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Icon(
                        MemryIcons.dragHandle,
                        stringResource(R.string.tasks_project_reorder_projects),
                        Modifier.reorderHandle().size(Tokens.Size.minimumHitArea)
                    )
                    Text(project.name)
                }
            }
        }
    }
}

@Suppress("LongParameterList")
@Composable
private fun ProjectRow(
    store: TasksStore,
    project: ProjectItem,
    stats: ProjectStats?,
    open: (String) -> Unit,
    edit: (String) -> Unit,
    delete: (String) -> Unit
) {
    var menu by remember { mutableStateOf(false) }
    val hint = if (project.isInbox) stringResource(R.string.tasks_project_inbox_locked) else null
    Row(
        modifier = Modifier.fillMaxWidth()
            .combinedClickable(onClick = { open(project.id) }, onLongClick = { menu = true })
            .semantics { if (hint != null) stateDescription = hint },
        verticalAlignment = Alignment.CenterVertically
    ) {
        ProjectRing(project, stats)
        Text(project.name, Modifier.weight(1f).padding(Tokens.Space.small))
        if (stats != null) {
            val openCount = stats.taskCount - stats.completedCount
            Text(
                openCount.toString(),
                color = if (stats.overdueCount > 0u) Tokens.Task.dueOverdue.color else Tokens.Text.secondary.color
            )
        }
        Box {
            IconButton(onClick = { menu = true }) {
                Icon(MemryIcons.moreVert, stringResource(R.string.tasks_project_project_actions))
            }
            DropdownMenu(menu, { menu = false }) {
                ProjectActions(store, project, { menu = false }, { edit(project.id) }, { delete(project.id) })
            }
        }
    }
}

@Composable
internal fun ProjectRing(project: ProjectItem, stats: ProjectStats?) {
    val progress = if (stats == null || stats.taskCount == 0u) {
        0f
    } else {
        stats.completedCount.toFloat() / stats.taskCount.toFloat()
    }
    CircularProgressIndicator(
        progress = { progress },
        color = Tokens.Palette.color(project.color),
        trackColor = Tokens.Line.border.color,
        modifier = Modifier.size(24.dp)
    )
}

@Composable
internal fun ProjectActions(
    store: TasksStore,
    project: ProjectItem,
    dismiss: () -> Unit,
    edit: () -> Unit,
    delete: () -> Unit
) {
    DropdownMenuItem(text = { Text(stringResource(R.string.tasks_project_edit_project)) }, onClick = {
        dismiss()
        edit()
    })
    if (!project.isInbox) {
        val label = if (project.archivedAt == null) R.string.tasks_row_archive else R.string.tasks_row_unarchive
        DropdownMenuItem(text = { Text(stringResource(label)) }, onClick = {
            dismiss()
            store.launchAction { archiveProject(project) }
        })
        DropdownMenuItem(text = { Text(stringResource(R.string.tasks_project_delete_project)) }, onClick = {
            dismiss()
            delete()
        })
    }
}
