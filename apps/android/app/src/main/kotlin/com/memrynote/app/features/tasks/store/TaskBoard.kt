package com.memrynote.app.features.tasks.store

import com.memrynote.app.R
import com.memrynote.app.core.UiText
import com.memrynote.core.ProjectItem
import com.memrynote.core.StatusItem
import com.memrynote.core.TaskItem

val boardModes = listOf("status", "priority", "dueDate", "project")
private val dueBuckets = listOf("overdue", "today", "tomorrow", "upcoming", "later", "noDueDate")
private val priorities = listOf("none", "low", "medium", "high", "urgent")

val TasksViewState.showsBoard: Boolean
    get() = tab == TasksTab.ALL && viewMode == TasksViewMode.KANBAN

suspend fun TasksStore.showBoard(board: Boolean) {
    if (board && view.value.tab != TasksTab.ALL) selectTab(TasksTab.ALL)
    updateLocal { it.copy(viewMode = if (board) TasksViewMode.KANBAN else TasksViewMode.LIST) }
}

sealed interface BoardTarget {
    data class Canonical(val type: String) : BoardTarget

    data class Status(val projectId: String, val status: StatusItem) : BoardTarget

    data class Priority(val value: Long) : BoardTarget

    data class Due(val bucket: String) : BoardTarget

    data class Project(val project: ProjectItem) : BoardTarget
}

data class BoardColumn(val id: String, val title: UiText, val target: BoardTarget, val color: String? = null) {
    val done: Boolean
        get() = when (target) {
            is BoardTarget.Canonical -> target.type == "done"
            is BoardTarget.Status -> target.status.statusType == "done"
            is BoardTarget.Project, is BoardTarget.Due, is BoardTarget.Priority -> false
        }

    val acceptsMove: Boolean get() = target != BoardTarget.Due("overdue")
    val acceptsAdd: Boolean get() = acceptsMove && !done
}

fun TasksViewState.boardMode(data: TasksData): String = when {
    kanbanColumns in boardModes && kanbanColumns != "status" -> kanbanColumns
    kanbanColumns == "canonical" || projectId !in data.projectsById -> "canonical"
    else -> "status"
}

fun TasksViewState.columns(data: TasksData): List<BoardColumn> = when (boardMode(data)) {
    "status" -> data.projectsById[projectId]?.let { project ->
        project.statuses.sortedBy { it.position }.map {
            BoardColumn(it.id, UiText.Literal(it.name), BoardTarget.Status(project.id, it), it.color)
        }
    }.orEmpty()

    "priority" -> priorities.indices.reversed().map {
        BoardColumn(
            "priority-${priorities[it]}",
            TaskListRules.priorityLabel(it.toLong()),
            BoardTarget.Priority(it.toLong())
        )
    }

    "dueDate" -> dueBuckets.map {
        BoardColumn("due-$it", TaskListRules.groupLabel("dueDate.$it"), BoardTarget.Due(it))
    }

    "project" -> data.projects.filter { it.archivedAt == null }.map {
        BoardColumn("project-${it.id}", UiText.Literal(it.name), BoardTarget.Project(it), it.color)
    }

    else -> listOf("todo", "in_progress", "done").map {
        BoardColumn(it, TaskListRules.statusTypeLabel(it), BoardTarget.Canonical(it))
    }
}

fun TasksViewState.cards(data: TasksData, buckets: Map<String, String>, today: String): Map<String?, List<TaskItem>> {
    val mode = boardMode(data)
    return data.result?.cardIds.orEmpty().mapNotNull { data.items[it] }.filter { it.archivedAt == null }.groupBy {
        when (mode) {
            "status" -> it.statusId?.takeIf { _ -> it.projectId == projectId }
            "priority" -> "priority-${priorities.getOrNull(it.priority.toInt()) ?: "none"}"
            "dueDate" -> "due-${buckets[it.id] ?: fallbackBucket(it, today)}"
            "project" -> "project-${it.projectId}"
            else -> it.statusType ?: "todo"
        }
    }
}

private fun fallbackBucket(task: TaskItem, today: String): String {
    val due = task.dueDate ?: return "noDueDate"
    return when (TaskDueLabel.make(due, null, today, false)?.tone) {
        TaskDueLabel.Tone.OVERDUE -> "overdue"
        TaskDueLabel.Tone.TODAY -> "today"
        TaskDueLabel.Tone.TOMORROW -> "tomorrow"
        TaskDueLabel.Tone.UPCOMING -> "upcoming"
        TaskDueLabel.Tone.LATER, TaskDueLabel.Tone.DONE -> "later"
        null -> "noDueDate"
    }
}

suspend fun TasksStore.boardBuckets(): Map<String, String> {
    val state = view.value.copy(sort = TaskSortSpec())
    val query = TaskListRules.query(state, clock(), weekStartsOn.value)
    val groups = read { it.view(query) }?.groups.orEmpty()
    return buildMap {
        for (group in groups) for (id in group.taskIds) put(id, group.key)
    }
}

private fun TasksStore.boardDate(bucket: String): String? {
    val phrase = when (bucket) {
        "today", "tomorrow" -> bucket
        "upcoming" -> "in 3 days"
        "later" -> "in 14 days"
        else -> return null
    }
    return parsedDate(phrase)?.date
}

private fun TasksStore.statusOfType(projectId: String, type: String) =
    project(projectId)?.statuses?.filter { it.statusType == type }?.minByOrNull { it.position }

@Suppress("ReturnCount")
suspend fun TasksStore.moveCard(id: String, column: BoardColumn, buckets: Map<String, String>) {
    val snapshot = data.value
    val task = snapshot.items[id] ?: return
    if (!column.acceptsMove || task in view.value.cards(snapshot, buckets, today())[column.id].orEmpty()) return
    when (val target = column.target) {
        is BoardTarget.Canonical -> statusOfType(task.projectId, target.type)?.let { rowSetStatus(task, it) }

        is BoardTarget.Status -> if (task.projectId == target.projectId) rowSetStatus(task, target.status)

        is BoardTarget.Project -> rowMove(task, target.project)

        is BoardTarget.Priority -> detailSetPriority(task, target.value)

        is BoardTarget.Due -> {
            val date = boardDate(target.bucket)
            if (date == null && target.bucket != "noDueDate") return
            requestDue(task, date, task.dueTime, UiText.Resource(R.string.tasks_row_rescheduled_to, column.title))
        }
    }
}

@Suppress("ReturnCount")
suspend fun TasksStore.addCard(title: String, column: BoardColumn) {
    if (title.isBlank() || !column.acceptsAdd) return
    val projectId = resolveProjectId(null) ?: return
    val draft = TaskDraft(title = title, projectId = projectId)
    createTask(
        when (val target = column.target) {
            is BoardTarget.Canonical -> draft.copy(statusId = statusOfType(projectId, target.type)?.id)
            is BoardTarget.Status -> draft.copy(projectId = target.projectId, statusId = target.status.id)
            is BoardTarget.Project -> draft.copy(projectId = target.project.id)
            is BoardTarget.Priority -> draft.copy(priority = target.value)
            is BoardTarget.Due -> draft.copy(dueDate = boardDate(target.bucket))
        }
    )
}
