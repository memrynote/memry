package com.memrynote.app.features.tasks.projects

import androidx.compose.foundation.combinedClickable
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.material3.Card
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.FloatingActionButton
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
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.memrynote.app.R
import com.memrynote.app.design.ErrorNotice
import com.memrynote.app.design.FilterField
import com.memrynote.app.design.MemryIcons
import com.memrynote.app.design.MemrySheet
import com.memrynote.app.design.Tokens
import com.memrynote.app.design.UndoSnackbarHost
import com.memrynote.app.features.tasks.composer.TaskComposerRequest
import com.memrynote.app.features.tasks.composer.TaskComposerSheet
import com.memrynote.app.features.tasks.list.TaskRow
import com.memrynote.app.features.tasks.store.ProjectEventLinks
import com.memrynote.app.features.tasks.store.ProjectIconValue
import com.memrynote.app.features.tasks.store.TaskDates
import com.memrynote.app.features.tasks.store.TaskListRules
import com.memrynote.app.features.tasks.store.TasksStore
import com.memrynote.app.features.tasks.store.TasksViewState
import com.memrynote.app.features.tasks.store.editProjectLinks
import com.memrynote.app.features.tasks.subtasks.TasksPrompts
import com.memrynote.app.features.tasks.ui.TasksToastEffect
import com.memrynote.core.ProjectItem
import com.memrynote.core.ProjectLinkItem
import com.memrynote.core.ProjectStats
import com.memrynote.core.RelatedItemRecord
import com.memrynote.core.TaskViewResult
import kotlinx.coroutines.delay

private const val SEARCH_DELAY = 200L
private const val SEARCH_LIMIT = 50u

private enum class Picker(val title: Int) {
    OVERVIEW(R.string.tasks_project_choose_overview_note),
    NOTE(R.string.tasks_project_add_note),
    FILE(R.string.tasks_project_add_file)
}

private data class Hub(
    val stats: ProjectStats?,
    val tasks: TaskViewResult,
    val links: List<ProjectLinkItem>,
    val titles: Map<String, String>
)

private suspend fun TasksStore.hub(project: ProjectItem, events: ProjectEventLinks?): Hub? {
    val now = clock()
    val query = TaskListRules.query(TasksViewState(projectId = project.id), now, weekStartsOn.value)
    val result = read { core ->
        val links = core.projectLinks(project.id).sortedByDescending { it.pinned }
        val ids = links.filter { it.itemType != "calendar_event" }.map { it.itemId } + listOfNotNull(project.homeNoteId)
        val titles = core.resolveRelated(ids.distinct()).associate { it.id to it.title }
        val stats = core.projectStats(true, TaskDates.key(now)).firstOrNull { it.projectId == project.id }
        Hub(stats, core.view(query), links, titles)
    } ?: return null
    val titles = result.titles.toMutableMap()
    for (link in result.links.filter { it.itemType == "calendar_event" }) {
        events?.title(link.itemId)?.let { titles[link.itemId] = it }
    }
    return result.copy(titles = titles)
}

@OptIn(ExperimentalMaterial3Api::class)
@Suppress("LongParameterList", "LongMethod", "CyclomaticComplexMethod")
@Composable
fun ProjectHubScreen(
    store: TasksStore,
    id: String,
    events: ProjectEventLinks?,
    back: () -> Unit,
    openNote: (String) -> Unit,
    openTask: (String) -> Unit,
    openBranch: (String) -> Unit
) {
    val data by store.data.collectAsStateWithLifecycle()
    val failure by store.failure.collectAsStateWithLifecycle()
    val loading by store.isLoading.collectAsStateWithLifecycle()
    val project = data.projectsById[id]
    var hub by remember(id) { mutableStateOf<Hub?>(null) }
    var menu by remember { mutableStateOf(false) }
    var edit by rememberSaveable { mutableStateOf(false) }
    var delete by rememberSaveable { mutableStateOf(false) }
    var picker by rememberSaveable { mutableStateOf<Picker?>(null) }
    var composing by rememberSaveable { mutableStateOf(false) }
    var draft by rememberSaveable { mutableStateOf("") }
    var tracked by rememberSaveable(id) { mutableStateOf(false) }
    val host = remember { SnackbarHostState() }
    TasksToastEffect(store, host)
    LaunchedEffect(id) { store.loadIfNeeded() }
    LaunchedEffect(project, data.version) {
        if (project != null) {
            if (!tracked) {
                store.telemetry?.projectOpened()
                tracked = true
            }
            hub = store.hub(project, events)
        }
    }
    Scaffold(
        snackbarHost = { UndoSnackbarHost(host, tag = "tasks.toast") },
        topBar = {
            TopAppBar(
                title = { Text(project?.name.orEmpty(), maxLines = 1, overflow = TextOverflow.Ellipsis) },
                navigationIcon = {
                    IconButton(onClick = back) { Icon(MemryIcons.back, stringResource(R.string.design_back)) }
                },
                actions = {
                    if (project != null) {
                        IconButton(onClick = { menu = true }) {
                            Icon(MemryIcons.moreVert, stringResource(R.string.tasks_project_project_actions))
                        }
                        DropdownMenu(menu, { menu = false }) {
                            for (mode in Picker.entries) {
                                DropdownMenuItem(text = { Text(stringResource(mode.title)) }, onClick = {
                                    menu = false
                                    picker = mode
                                })
                            }
                            ProjectActions(store, project, { menu = false }, { edit = true }, { delete = true })
                        }
                    }
                }
            )
        },
        floatingActionButton = {
            if (project != null && project.archivedAt == null) {
                FloatingActionButton(onClick = { composing = true }) {
                    Icon(MemryIcons.add, stringResource(R.string.tasks_add_task))
                }
            }
        }
    ) { padding ->
        PullToRefreshBox(loading, { store.launchAction { sync() } }, Modifier.padding(padding).fillMaxSize()) {
            Column(Modifier.padding(horizontal = Tokens.Space.screenInline)) {
                failure?.let { ErrorNotice(error = it) }
                if (project == null && !loading) Text(stringResource(R.string.tasks_settings_missing))
                if (project != null) {
                    hub?.let {
                        HubSections(store, project, it, events, openNote, openTask, openBranch)
                    }
                }
            }
        }
    }
    if (project != null) {
        if (edit) ProjectEditor(store, project, { edit = false }, deleted = back)
        if (delete) ProjectDelete(store, project, { delete = false }, back)
        picker?.let { mode ->
            LinkPicker(store, project, mode, hub?.links.orEmpty()) { picker = null }
        }
        if (composing) {
            val request = rememberSaveable(stateSaver = TaskComposerRequest.NullableSaver) {
                mutableStateOf<TaskComposerRequest?>(TaskComposerRequest(projectId = id))
            }
            request.value?.let {
                TaskComposerSheet(store, it, draft, { value -> draft = value }, { composing = false })
            }
        }
    }
    TasksPrompts(store)
}

@Suppress("LongParameterList", "LongMethod", "CyclomaticComplexMethod")
@Composable
private fun HubSections(
    store: TasksStore,
    project: ProjectItem,
    hub: Hub,
    events: ProjectEventLinks?,
    openNote: (String) -> Unit,
    openTask: (String) -> Unit,
    openBranch: (String) -> Unit
) {
    val data by store.data.collectAsStateWithLifecycle()
    var done by rememberSaveable { mutableStateOf(false) }
    val roots = hub.tasks.taskIds.mapNotNull(data.items::get).filter { it.parentId == null }
    val completed = hub.tasks.doneIds.mapNotNull(data.items::get).filter { it.parentId == null }
    val rows = roots.flatMap { task ->
        listOf(task to 0) + data.ordered.filter { it.parentId == task.id && it.archivedAt == null }.map { it to 1 }
    }
    LazyColumn(contentPadding = PaddingValues(bottom = 96.dp)) {
        item {
            Row(verticalAlignment = Alignment.CenterVertically) {
                ProjectRing(project, hub.stats)
                Text(ProjectIconValue.emoji(project.icon).orEmpty() + " " + project.name)
            }
            hub.stats?.let {
                Text(stringResource(R.string.tasks_subtitle_done, it.completedCount.toInt(), it.taskCount.toInt()))
                if (it.overdueCount > 0u) {
                    Text(stringResource(R.string.tasks_group_overdue) + " · " + it.overdueCount)
                }
            }
            project.description?.let { Text(it) }
            project.homeNoteId?.let { id ->
                Card(Modifier.fillMaxWidth()) {
                    Text(stringResource(R.string.tasks_project_overview_note))
                    TextButton(onClick = { openNote(id) }) {
                        Text(hub.titles[id] ?: stringResource(R.string.tasks_project_item_missing))
                    }
                    TextButton(onClick = {
                        store.launchAction {
                            editProjectLinks("homeNoteId") { it.setProjectHomeNote(project.id, null) }
                        }
                    }) { Text(stringResource(R.string.tasks_project_clear_overview)) }
                }
            }
            Text(stringResource(R.string.tasks_project_hub_tasks) + " · " + roots.size)
        }
        items(rows, key = { it.first.id }) { (task, level) ->
            TaskRow(task, level, store, false, false, openTask, openBranch, { _, child -> openTask(child) })
        }
        if (completed.isNotEmpty()) {
            item {
                TextButton(onClick = { done = !done }) {
                    Text(stringResource(R.string.tasks_group_completed) + " · " + completed.size)
                }
            }
            if (done) {
                items(completed, key = { it.id }) { task ->
                    TaskRow(task, 0, store, false, false, openTask, openBranch, { _, child -> openTask(child) })
                }
            }
        }
        item { Text(stringResource(R.string.tasks_project_linked) + " · " + hub.links.size) }
        items(hub.links, key = { "link:${it.id}" }) { link ->
            val event = link.itemType == "calendar_event"
            val fallback = if (event) R.string.tasks_project_calendar_event else R.string.tasks_project_item_missing
            LinkRow(store, project.id, link, hub.titles[link.itemId] ?: stringResource(fallback)) {
                if (event) events?.open(link.itemId) else openNote(link.itemId)
            }
        }
    }
}

@Composable
private fun LinkRow(store: TasksStore, id: String, link: ProjectLinkItem, title: String, open: () -> Unit) {
    var menu by remember { mutableStateOf(false) }
    Row(
        Modifier.fillMaxWidth().combinedClickable(onClick = open, onLongClick = { menu = true }),
        verticalAlignment = Alignment.CenterVertically
    ) {
        if (link.pinned) Icon(MemryIcons.star, null)
        Text(title, Modifier.weight(1f))
        IconButton(onClick = { menu = true }) {
            Icon(MemryIcons.moreVert, stringResource(R.string.tasks_project_project_actions))
        }
        DropdownMenu(menu, { menu = false }) {
            if (link.itemType == "note") {
                val label = if (link.pinned) R.string.tasks_project_unpin else R.string.tasks_project_pin
                DropdownMenuItem(text = { Text(stringResource(label)) }, onClick = {
                    menu = false
                    store.launchAction {
                        editProjectLinks("links") { it.setProjectLinkPinned(id, link.itemId, !link.pinned) }
                    }
                })
            }
            DropdownMenuItem(text = { Text(stringResource(R.string.tasks_project_unlink)) }, onClick = {
                menu = false
                store.launchAction {
                    editProjectLinks("links") { it.unlinkFromProject(id, link.itemType, link.itemId) }
                }
            })
        }
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun LinkPicker(
    store: TasksStore,
    project: ProjectItem,
    mode: Picker,
    links: List<ProjectLinkItem>,
    close: () -> Unit
) {
    var query by rememberSaveable { mutableStateOf("") }
    var results by remember { mutableStateOf(emptyList<RelatedItemRecord>()) }
    val excluded = if (mode == Picker.OVERVIEW) listOfNotNull(project.homeNoteId) else links.map { it.itemId }
    val file = mode == Picker.FILE
    LaunchedEffect(query, excluded) {
        if (query.isNotEmpty()) delay(SEARCH_DELAY)
        results = store.read { it.searchRelated(query, SEARCH_LIMIT) }.orEmpty().filter {
            (it.kind == "file") == file && it.id !in excluded
        }
    }
    MemrySheet(close, stringResource(mode.title), skipPartiallyExpanded = true) {
        val search = if (file) R.string.tasks_filter_tags else R.string.tasks_project_search_notes
        FilterField(query, { query = it }, stringResource(search))
        if (results.isEmpty()) Text(stringResource(R.string.tasks_project_no_results))
        LazyColumn {
            items(results, key = { it.id }) { item ->
                TextButton(onClick = {
                    store.launchAction {
                        val success = if (mode == Picker.OVERVIEW) {
                            editProjectLinks("homeNoteId") { it.setProjectHomeNote(project.id, item.id) }
                        } else {
                            val type = if (file) "file" else "note"
                            editProjectLinks("links") { it.linkToProject(project.id, type, item.id) }
                        }
                        if (success) close()
                    }
                }) { Text(item.title) }
            }
        }
    }
}
