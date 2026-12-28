@file:Suppress("TooManyFunctions", "MatchingDeclarationName")

package com.memrynote.app.features.tasks.store

import com.memrynote.app.R
import com.memrynote.app.core.Log
import com.memrynote.app.core.UiText
import com.memrynote.core.ProjectItem
import com.memrynote.core.StatusItem
import com.memrynote.core.TaskItem
import java.util.Locale

private const val DAY_KEY_LENGTH = 10

enum class TaskRescheduleOption(val rawValue: String, val phrase: String?, val title: UiText) {
    TODAY("today", "today", UiText.Resource(R.string.tasks_tab_today)),
    TOMORROW("tomorrow", "tomorrow", UiText.Resource(R.string.tasks_tab_tomorrow)),

    /** Desktop's "Next week" is today + 7 days ("in 7 days"), not next Monday. */
    NEXT_WEEK("nextWeek", "in 7 days", UiText.Resource(R.string.tasks_row_next_week)),
    REMOVE_DATE("removeDate", null, UiText.Resource(R.string.tasks_row_remove_date))
}

fun TasksStore.rowRescheduleDate(option: TaskRescheduleOption): String? {
    val phrase = option.phrase ?: return null
    return parsing.parseDate(input = phrase, now = localNow())?.date
}

fun TasksStore.rowStatus(task: TaskItem): StatusItem? {
    val statusId = task.statusId ?: return null
    return project(task.projectId)?.statuses?.firstOrNull { it.id == statusId }
}

fun TasksStore.rowStatuses(task: TaskItem): List<StatusItem> =
    project(task.projectId)?.statuses.orEmpty().sortedBy { it.position }

fun TasksStore.rowMoveTargets(): List<ProjectItem> = data.value.projects.filter { it.archivedAt == null }

fun TasksStore.rowSubtaskCounts(task: TaskItem): Pair<Int, Int> {
    val childIds = data.value.tree[task.id]?.childIds.orEmpty()
    val items = data.value.items
    var done = 0
    var total = 0
    for (id in childIds) {
        val child = items[id] ?: continue
        total += 1
        if (child.isDone) done += 1
    }
    return done to total
}

fun TasksStore.rowLinkedNoteCount(task: TaskItem): Int = if (task.linkedNoteIds.isNotEmpty()) {
    task.linkedNoteIds.size
} else if (task.sourceNoteId != null) {
    1
} else {
    0
}

fun TasksStore.rowCanBecomeSubtask(task: TaskItem): Boolean =
    data.value.settings?.nestedSubtasks != false || treeChildren(task.id).isEmpty()

fun TasksStore.meta(task: TaskItem, context: TaskMeta.Context, is24Hour: Boolean = false): TaskMeta {
    val (done, total) = rowSubtaskCounts(task)
    return TaskMeta.make(
        due = dueLabel(task, is24Hour = is24Hour),
        rule = task.repeat,
        isRepeating = task.isRepeating,
        subtasksDone = done,
        subtasksTotal = total,
        notes = rowLinkedNoteCount(task),
        project = project(task.projectId),
        context = context
    )
}

suspend fun TasksStore.rowReschedule(task: TaskItem, option: TaskRescheduleOption) {
    val id = task.id
    if (option.phrase == null) {
        perform(UiText.Resource(R.string.tasks_row_due_date_removed)) {
            it.setDue(id = id, date = null, time = null)
        }
        return
    }
    val date = rowRescheduleDate(option)
    if (date == null) {
        Log.`interface`.error("a reschedule phrase did not resolve")
        return
    }
    val time = task.dueTime
    perform(UiText.Resource(R.string.tasks_row_rescheduled_to, option.title)) {
        it.setDue(id = id, date = date, time = time)
    }
}

suspend fun TasksStore.rowSetDue(task: TaskItem, date: String, locale: Locale = Locale.getDefault()) {
    if (date == task.dueDate?.take(DAY_KEY_LENGTH)) return
    val id = task.id
    val time = task.dueTime
    val label =
        TaskDueLabel.make(date = date, time = null, today = today(), isDone = false, locale = locale)?.day
            ?: UiText.Literal(date)
    perform(UiText.Resource(R.string.tasks_row_rescheduled_to, label)) {
        it.setDue(id = id, date = date, time = time)
    }
}

suspend fun TasksStore.rowMove(task: TaskItem, target: ProjectItem) {
    if (target.id == task.projectId) return
    val id = task.id
    val projectId = target.id
    perform(UiText.Resource(R.string.tasks_row_moved_to, target.name)) {
        it.setProject(id = id, projectId = projectId)
    }
}

suspend fun TasksStore.rowSetStatus(task: TaskItem, status: StatusItem) {
    if (status.id == task.statusId) return
    val id = task.id
    val statusId = status.id
    perform(UiText.Resource(R.string.tasks_row_moved_to, status.name)) {
        it.setStatus(id = id, statusId = statusId)
    }
}

suspend fun TasksStore.rowDuplicate(task: TaskItem, withSubtasks: Boolean) {
    val id = task.id
    perform(UiText.Resource(R.string.tasks_toast_created)) {
        it.duplicate(id = id, withSubtasks = withSubtasks)
    }
}

suspend fun TasksStore.rowToggleArchive(task: TaskItem) {
    val ids = listOf(task.id)
    if (task.archivedAt == null) {
        perform(UiText.Resource(R.string.tasks_toast_archived)) { it.bulkArchive(ids) }
    } else {
        perform(UiText.Resource(R.string.tasks_row_restored)) { it.bulkUnarchive(ids) }
    }
}
