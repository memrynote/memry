package com.memrynote.app.features.tasks.store

import com.memrynote.app.R
import com.memrynote.app.core.UiText

private const val NAME_LIMIT = 100

fun validFilterName(name: String): Boolean = name.trim().length in 1..NAME_LIMIT

enum class FilterPreset(val label: Int, val spec: TaskFilterSpec) {
    OVERDUE(R.string.tasks_group_overdue, TaskFilterSpec(dueDate = DueDateFilterSpec("overdue"))),
    HIGH(R.string.tasks_filter_high, TaskFilterSpec(priorities = listOf("urgent", "high"))),
    WEEK(R.string.tasks_filter_week, TaskFilterSpec(dueDate = DueDateFilterSpec("this-week"))),
    REPEATING(R.string.tasks_filter_repeating, TaskFilterSpec(repeatType = "repeating")),
    NO_DATE(R.string.tasks_group_no_due_date, TaskFilterSpec(dueDate = DueDateFilterSpec("none")));

    fun matches(filters: TaskFilterSpec): Boolean =
        filters.copy(completion = spec.completion, priorities = filters.priorities.sorted()) ==
            spec.copy(priorities = spec.priorities.sorted())
}

suspend fun TasksStore.editFilters(change: (TaskFilterSpec) -> TaskFilterSpec) {
    activeSavedFilterId = null
    update { it.copy(filters = change(it.filters)) }
}

@Suppress("ReturnCount")
suspend fun TasksStore.saveFilter(name: String, renameId: String?): Boolean {
    if (!validFilterName(name)) return false
    if (renameId != null) return run { it.updateSavedFilter(renameId, name.trim(), null) } != null
    val current = view.value
    val config = SavedFilterConfig(current.filters.copy(expression = null), current.sort, starred = false)
    val id = run {
        it.createSavedFilter(name.trim(), config.toJson(), current.filters.expression?.toString())
    } ?: return false
    if (view.value == current && data.value.savedFilters.any { it.id == id }) activeSavedFilterId = id
    showPlainToast(UiText.Resource(R.string.tasks_filter_created))
    return true
}

suspend fun TasksStore.deleteFilter(id: String) {
    val active = activeSavedFilterId == id
    val previous = view.value
    run { it.deleteSavedFilter(id) } ?: return
    if (active && view.value == previous && activeSavedFilterId == null) editFilters { TaskFilterSpec() }
    showPlainToast(UiText.Resource(R.string.tasks_filter_deleted))
}
