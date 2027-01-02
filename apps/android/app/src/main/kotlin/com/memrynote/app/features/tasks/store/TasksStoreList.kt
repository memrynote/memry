@file:Suppress("TooManyFunctions")

package com.memrynote.app.features.tasks.store

import com.memrynote.app.R
import com.memrynote.app.core.UiText
import com.memrynote.core.SavedFilterItem
import com.memrynote.core.TaskItem
import java.util.Locale

val TasksStore.isDateWindow: Boolean
    get() = TaskListRules.isDateWindow(view.value.tab)

fun TasksStore.listRowIds(ids: List<String>): List<String> =
    TaskListRules.rowIds(ids = ids, tab = view.value.tab, items = data.value.items)

fun TasksStore.listPath(task: TaskItem): List<String>? =
    TaskListRules.path(task = task, items = data.value.items, projectName = project(task.projectId)?.name)

fun TasksStore.listSections(): List<TaskListSection> {
    val currentData = data.value
    val result = currentData.result ?: return emptyList()
    val currentView = view.value
    val layout = TaskListRules.sections(result, view = currentView, items = currentData.items, today = today())
    return layout.map { section ->
        val collapsed = section.title != null && section.id in currentView.collapsedGroups
        val rows =
            if (collapsed) {
                emptyList()
            } else {
                orders.value.ordered(section.ids, section.id).flatMap { id ->
                    if (isDateWindow) listOf(TaskListRow(id = id, depth = 0)) else treeRows(id)
                }
            }
        TaskListSection(
            id = section.id,
            kind = section.kind,
            title = section.title,
            color = section.color,
            count = section.ids.size,
            isCollapsed = collapsed,
            rows = rows
        )
    }
}

fun TasksStore.listCounts(): Pair<Int, Int> {
    val result = data.value.result ?: return 0 to 0
    return listRowIds(result.taskIds).size to listRowIds(result.doneIds).size
}

fun TasksStore.tabCount(tab: TasksTab): Int {
    val counts = data.value.result?.counts ?: return 0
    return when (tab) {
        TasksTab.ALL -> counts.all.toInt()
        TasksTab.TODAY -> counts.today.toInt()
        TasksTab.TOMORROW -> counts.tomorrow.toInt()
        TasksTab.NEXT7 -> counts.next7.toInt()
        TasksTab.ARCHIVED -> counts.archived.toInt()
    }
}

fun TasksStore.activeSavedFilter(): SavedFilterItem? {
    val id = activeSavedFilterId ?: return null
    return data.value.savedFilters.firstOrNull { it.id == id }
}

fun TasksStore.listTitle(): UiText {
    val active = activeSavedFilter()
    val currentView = view.value
    val scopedProject = if (currentView.tab == TasksTab.ALL) project(currentView.projectId) else null
    return when {
        active != null -> UiText.Literal(active.name)
        scopedProject != null -> UiText.Literal(scopedProject.name)
        else -> TaskListRules.tabTitle(currentView.tab)
    }
}

@Suppress("CyclomaticComplexMethod")
fun TasksStore.listSubtitleParts(locale: Locale = Locale.getDefault()): List<UiText> {
    val currentView = view.value
    val (open, done) = listCounts()
    val total = open + done
    val activeFilter = activeSavedFilter()
    val parts = ArrayList<UiText>()
    if (activeFilter == null && currentView.tab != TasksTab.ALL) {
        project(currentView.projectId)?.let { parts.add(UiText.Literal(it.name)) }
    }
    when (currentView.tab) {
        TasksTab.TODAY -> {
            parts.add(UiText.Literal(TaskDates.subtitleDay(clock().toLocalDate(), locale)))
            if (total > 0) parts.add(UiText.Resource(R.string.tasks_subtitle_done, done, total))
        }

        TasksTab.TOMORROW -> {
            parts.add(UiText.Literal(TaskDates.subtitleDay(clock().toLocalDate().plusDays(1), locale)))
            if (open > 0) parts.add(UiText.Plural(R.plurals.tasks_subtitle_tasks, open, open))
        }

        TasksTab.NEXT7 -> {
            parts.add(UiText.Plural(R.plurals.tasks_subtitle_tasks, open, open))
        }

        TasksTab.ARCHIVED -> {
            parts.add(UiText.Plural(R.plurals.tasks_subtitle_archived, open, open))
        }

        TasksTab.ALL -> {
            if (project(currentView.projectId) != null && activeFilter == null && total > 0) {
                parts.add(UiText.Resource(R.string.tasks_subtitle_done, done, total))
            } else {
                // Every open task with its subtasks, matching desktop's All badge (#6665).
                val allOpen = data.value.result?.taskIds?.size ?: 0
                parts.add(UiText.Plural(R.plurals.tasks_subtitle_tasks, allOpen, allOpen))
            }
        }
    }
    if (currentView.showsBoard) {
        val field = currentView.kanbanColumns.takeIf { it in boardModes } ?: "status"
        parts.add(UiText.Resource(R.string.tasks_board_by, TaskListRules.sortFieldLabel(field)))
    }
    if (activeFilter == null && currentView.filters.isActive) {
        parts.add(UiText.Resource(R.string.tasks_subtitle_filtered))
    }
    return parts
}

fun TasksStore.listEmptyState(): TaskListEmptyState? {
    val result = data.value.result
    val currentView = view.value
    return when {
        result == null || result.taskIds.isNotEmpty() -> null

        currentView.filters.isActive && result.totalCount > 0u -> TaskListEmptyState.Filtered

        else ->
            when (currentView.tab) {
                TasksTab.TODAY -> TaskListEmptyState.Today

                TasksTab.TOMORROW -> TaskListEmptyState.Tomorrow

                TasksTab.NEXT7 -> TaskListEmptyState.Next7

                TasksTab.ARCHIVED -> TaskListEmptyState.Archived

                TasksTab.ALL ->
                    project(currentView.projectId)?.let { TaskListEmptyState.Project(it.name) }
                        ?: TaskListEmptyState.All
            }
    }
}

fun TasksStore.listEmptyNext(): TaskListEmptyNext? {
    val chain =
        when (view.value.tab) {
            TasksTab.TODAY -> listOf(TasksTab.TOMORROW, TasksTab.NEXT7)
            TasksTab.TOMORROW -> listOf(TasksTab.NEXT7)
            TasksTab.NEXT7 -> listOf(TasksTab.ALL)
            TasksTab.ALL, TasksTab.ARCHIVED -> emptyList()
        }
    return chain.firstNotNullOfOrNull { tab ->
        val count = tabCount(tab)
        if (count > 0) TaskListEmptyNext(tab = tab, count = count) else null
    }
}

fun TasksStore.sectionNamesDay(section: TaskListSection): Boolean {
    val currentView = view.value
    return when (section.kind) {
        TaskListSection.Kind.GROUP ->
            currentView.sort.field == "dueDate" && (section.id == "today" || section.id == "tomorrow")

        TaskListSection.Kind.FLAT,
        TaskListSection.Kind.DONE ->
            currentView.tab == TasksTab.TODAY || currentView.tab == TasksTab.TOMORROW

        TaskListSection.Kind.OVERDUE -> false
    }
}

fun TasksStore.emptyStateDue(): String? {
    val phrase =
        when (view.value.tab) {
            TasksTab.TODAY -> "today"
            TasksTab.TOMORROW -> "tomorrow"
            TasksTab.ALL, TasksTab.NEXT7, TasksTab.ARCHIVED -> null
        } ?: return null
    return parsing.parseDate(input = phrase, now = localNow())?.date
}

suspend fun TasksStore.selectTab(tab: TasksTab) {
    val clearsFilter = activeSavedFilterId != null
    activeSavedFilterId = null
    update { state ->
        state.copy(
            tab = tab,
            filters = if (clearsFilter) TaskFilterSpec() else state.filters
        )
    }
}

suspend fun TasksStore.openTabLink(tab: TasksTab) {
    activeSavedFilterId = null
    update { state ->
        state.copy(
            tab = tab,
            projectId = null,
            filters = TaskFilterSpec()
        )
    }
}

suspend fun TasksStore.openProjectScopeLink(projectId: String) {
    activeSavedFilterId = null
    update { state ->
        state.copy(
            tab = TasksTab.ALL,
            projectId = projectId,
            filters = TaskFilterSpec()
        )
    }
}

suspend fun TasksStore.openSavedFilterLink(filterId: String) {
    if (data.value.savedFilters.none { it.id == filterId }) refresh()
    val filter = data.value.savedFilters.firstOrNull { it.id == filterId } ?: return
    activeSavedFilterId = filter.id
    update { it.copy(tab = TasksTab.ALL, projectId = null).applying(filter) }
}

suspend fun TasksStore.toggleSavedFilter(filter: SavedFilterItem) {
    if (activeSavedFilterId == filter.id) {
        clearListFilters()
    } else {
        activeSavedFilterId = filter.id
        update { it.applying(filter) }
        showPlainToast(UiText.Resource(R.string.tasks_filter_applied, filter.name))
    }
}

private fun TasksViewState.applying(filter: SavedFilterItem): TasksViewState {
    val config = SavedFilterConfig.decode(filter.configJson)
    val expression = filter.expressionJson?.let { raw ->
        runCatching { TasksSpecJson.parseToJsonElement(raw) }.getOrNull()
    }
    return copy(filters = config.filters.copy(expression = expression), sort = config.sort ?: sort)
}

fun TasksStore.dueLabel(task: TaskItem, is24Hour: Boolean = false): TaskDueLabel? {
    val due = task.dueDate ?: return null
    return TaskDueLabel.make(
        date = due,
        time = task.dueTime,
        today = today(),
        isDone = task.isDone,
        is24Hour = is24Hour
    )
}

suspend fun TasksStore.selectProject(projectId: String?) {
    update { it.copy(projectId = projectId) }
}

suspend fun TasksStore.clearListFilters() {
    editFilters { TaskFilterSpec() }
    showPlainToast(UiText.Resource(R.string.tasks_filter_cleared))
}

suspend fun TasksStore.setSortField(field: String) {
    update { it.copy(sort = it.sort.copy(field = field)) }
}

suspend fun TasksStore.setSortDirection(direction: String) {
    update { it.copy(sort = it.sort.copy(direction = direction)) }
}

fun TasksStore.setShowsCompleted(shows: Boolean) {
    updateLocal { it.copy(hidesCompleted = if (shows) null else true) }
}

fun TasksStore.toggleGroup(key: String) {
    updateLocal { state ->
        val next =
            if (key in state.collapsedGroups) {
                state.collapsedGroups - key
            } else {
                state.collapsedGroups + key
            }
        state.copy(collapsedGroups = next)
    }
}
