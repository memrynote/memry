@file:Suppress("TooManyFunctions")

package com.memrynote.app.features.tasks.store

import com.memrynote.app.R
import com.memrynote.app.core.UiText
import com.memrynote.core.NewTaskInput
import com.memrynote.core.TaskChange
import com.memrynote.core.TaskCompletion
import com.memrynote.core.TaskItem
import com.memrynote.core.TaskPlace
import com.memrynote.core.TasksInterface
import java.util.Locale

const val MAX_LIST_DEPTH = 2

// MARK: Tree reads

fun TasksStore.treeChildren(id: String): List<TaskItem> {
    val current = data.value
    return current.tree[id]?.childIds.orEmpty().mapNotNull { current.items[it] }
}

fun TasksStore.subtasks(ofParentId: String): List<TaskItem> = treeChildren(ofParentId)

fun TasksStore.openSubtasks(ofParentId: String): List<TaskItem> = subtasks(ofParentId).filter { !it.isDone }

fun TasksStore.treeRows(id: String, depth: Int = 0): List<TaskListRow> {
    val row = TaskListRow(id = id, depth = depth)
    val childIds = if (depth >= MAX_LIST_DEPTH) emptyList() else data.value.tree[id]?.childIds.orEmpty()
    if (childIds.isEmpty()) return listOf(row)
    val out = ArrayList<TaskListRow>(1 + childIds.size)
    out.add(row)
    for (childId in childIds) {
        out.addAll(treeRows(childId, depth = depth + 1))
    }
    return out
}

fun TasksStore.pushesBranch(id: String, depth: Int): Boolean =
    depth >= MAX_LIST_DEPTH && data.value.tree[id]?.childIds?.isNotEmpty() == true

fun TasksStore.canAddSubtask(id: String): Boolean = data.value.tree[id]?.canAddSubtask == true

suspend fun TasksStore.moveUnderPlaces(task: TaskItem): List<TaskPlace> {
    val id = task.id
    return read { it.moveUnderPlaces(id) }.orEmpty()
}

fun TasksStore.otherProjectParents(task: TaskItem, query: String = ""): List<TaskItem> {
    if (!rowCanBecomeSubtask(task)) return emptyList()
    val needle = query.trim().lowercase(Locale.ROOT)
    return data.value.ordered
        .filter { candidate ->
            candidate.projectId != task.projectId &&
                candidate.parentId == null &&
                candidate.archivedAt == null &&
                (needle.isEmpty() || needle in candidate.title.lowercase(Locale.ROOT))
        }
        .sortedByDescending { it.createdAt.orEmpty() }
}

// MARK: Entry points (every checkbox and delete routes here)

suspend fun TasksStore.requestComplete(task: TaskItem) {
    val id = task.id
    if (task.isDone) {
        perform(UiText.Resource(R.string.tasks_toast_updated)) { it.uncomplete(id) }
        return
    }
    if (task.parentId == null && openSubtasks(id).isNotEmpty()) {
        prompt.value = TasksPrompt.CompleteParent(id)
        return
    }
    completeTask(id = id, keepSubtasksOpen = false)
    task.parentId?.let { offerParentCompletion(it) }
}

suspend fun TasksStore.requestDelete(task: TaskItem) {
    val id = task.id
    if (task.parentId == null && subtasks(id).isNotEmpty()) {
        prompt.value = TasksPrompt.DeleteParent(id)
        return
    }
    val message =
        if (task.parentId == null) {
            UiText.Resource(R.string.tasks_toast_deleted)
        } else {
            UiText.Resource(R.string.tasks_subtask_deleted)
        }
    perform(message) { it.delete(id = id, promoteSubtasks = false) }
}

suspend fun TasksStore.requestDuplicate(task: TaskItem) {
    if (subtasks(task.id).isEmpty()) {
        duplicateTask(task.id, withSubtasks = false)
    } else {
        prompt.value = TasksPrompt.Duplicate(task.id)
    }
}

fun TasksStore.requestParentPicker(task: TaskItem) {
    prompt.value = TasksPrompt.PickParent(task.id)
}

// MARK: Prompt answers

suspend fun TasksStore.completeParent(id: String, withSubtasks: Boolean) {
    prompt.value = null
    completeTask(id = id, keepSubtasksOpen = !withSubtasks)
}

suspend fun TasksStore.completeParentAfterSubtasks(parentId: String) {
    prompt.value = null
    completeTask(id = parentId, keepSubtasksOpen = false)
}

fun TasksStore.keepParentOpen() {
    prompt.value = null
    showPlainToast(UiText.Resource(R.string.tasks_subtask_parent_kept_open))
}

suspend fun TasksStore.deleteParent(id: String, keepSubtasks: Boolean) {
    prompt.value = null
    val message =
        if (keepSubtasks) {
            UiText.Resource(R.string.tasks_subtask_parent_deleted_keep)
        } else {
            UiText.Resource(R.string.tasks_subtask_parent_deleted_all)
        }
    perform(message) { it.delete(id = id, promoteSubtasks = keepSubtasks) }
}

suspend fun TasksStore.duplicateTask(id: String, withSubtasks: Boolean) {
    if ((prompt.value as? TasksPrompt.Duplicate)?.taskId == id) {
        prompt.value = null
    }
    perform(UiText.Resource(R.string.tasks_toast_created)) {
        it.duplicate(id = id, withSubtasks = withSubtasks)
    }
}

// MARK: Subtask structure & tree moves

suspend fun TasksStore.addSubtask(parent: TaskItem, title: String): Boolean {
    val trimmed = title.trim()
    if (trimmed.isEmpty()) return false
    val input =
        NewTaskInput(
            title = trimmed,
            projectId = parent.projectId,
            statusId = if (parent.isDone) null else parent.statusId,
            parentId = parent.id,
            priority = 0L,
            description = null,
            dueDate = null,
            dueTime = null,
            startDate = null,
            repeat = null,
            repeatFrom = null,
            tags = emptyList(),
            linkedNoteIds = emptyList(),
            linkedCanvasIds = emptyList(),
            sourceNoteId = null,
            position = null
        )
    return perform(UiText.Resource(R.string.tasks_subtask_added)) { it.create(input) } != null
}

suspend fun TasksStore.reorderSubtasks(ids: List<String>) {
    val positions = ids.indices.map { it.toLong() }
    perform(null) { it.reorder(ids = ids, positions = positions) }
}

suspend fun TasksStore.moveSubtask(id: String, parentId: String, offset: Int) {
    val ids = subtasks(parentId).map { it.id }.toMutableList()
    val from = ids.indexOf(id)
    if (from < 0) return
    val to = (from + offset).coerceIn(0, ids.lastIndex)
    if (to == from) return
    ids.add(to, ids.removeAt(from))
    reorderSubtasks(ids)
}

suspend fun TasksStore.promoteToTask(subtask: TaskItem) {
    val id = subtask.id
    perform(UiText.Resource(R.string.tasks_subtask_promoted, subtask.title)) {
        it.setParent(id = id, parentId = null)
    }
}

suspend fun TasksStore.indent(task: TaskItem) {
    val targetId = data.value.tree[task.id]?.indentUnder ?: return
    val target = data.value.items[targetId] ?: return
    moveUnder(task = task, parentId = target.id, parentTitle = target.title)
}

suspend fun TasksStore.outdent(task: TaskItem) {
    val targetId = data.value.tree[task.id]?.outdentTo ?: return
    val target = data.value.items[targetId] ?: return
    moveUnder(task = task, parentId = target.id, parentTitle = target.title)
}

suspend fun TasksStore.moveUnder(task: TaskItem, parentId: String, parentTitle: String) {
    if ((prompt.value as? TasksPrompt.PickParent)?.taskId == task.id) {
        prompt.value = null
    }
    val id = task.id
    perform(UiText.Resource(R.string.tasks_subtask_moved_under, parentTitle)) {
        it.setParent(id = id, parentId = parentId)
    }
}

@Suppress("TooGenericExceptionCaught")
suspend fun TasksStore.makeSubtask(task: TaskItem, parent: TaskItem) {
    if ((prompt.value as? TasksPrompt.PickParent)?.taskId == task.id) {
        prompt.value = null
    }
    val id = task.id
    val parentId = parent.id
    val targetProject = if (task.projectId == parent.projectId) null else parent.projectId
    perform(UiText.Resource(R.string.tasks_subtask_moved_under, parent.title)) { core ->
        if (targetProject == null) {
            core.setParent(id = id, parentId = parentId)
        } else {
            val moved = core.setProject(id = id, projectId = targetProject)
            try {
                val parented = core.setParent(id = id, parentId = parentId)
                TasksStore.merge(moved, parented)
            } catch (error: Throwable) {
                runCatching { core.undo(moved) }
                throw error
            }
        }
    }
}

// MARK: Bulk subtask operations

suspend fun TasksStore.completeAllSubtasks(parentId: String) {
    val change =
        performCounted(
            messageFor = { count -> UiText.Plural(R.plurals.tasks_subtasks_completed, count, count) },
            work = { it.completeAllSubtasks(parentId) }
        )
    if (change != null) {
        offerParentCompletion(parentId)
    }
}

suspend fun TasksStore.markAllSubtasksIncomplete(parentId: String) {
    performCounted(
        messageFor = { count -> UiText.Plural(R.plurals.tasks_subtasks_marked_incomplete, count, count) },
        work = { it.incompleteAllSubtasks(parentId) }
    )
}

suspend fun TasksStore.setDueForAllSubtasks(parentId: String, date: String?, includeCompleted: Boolean) {
    val pluralId =
        if (date == null) R.plurals.tasks_subtasks_due_cleared else R.plurals.tasks_subtasks_due_set
    performCounted(
        messageFor = { count -> UiText.Plural(pluralId, count, count) },
        work = { it.setDueForAllSubtasks(parentId = parentId, date = date, includeCompleted = includeCompleted) }
    )
}

suspend fun TasksStore.setPriorityForAllSubtasks(parentId: String, priority: Long, includeCompleted: Boolean) {
    performCounted(
        messageFor = { count -> UiText.Plural(R.plurals.tasks_subtasks_priority_set, count, count) },
        work = {
            it.setPriorityForAllSubtasks(
                parentId = parentId,
                priority = priority,
                includeCompleted = includeCompleted
            )
        }
    )
}

suspend fun TasksStore.deleteAllSubtasks(parentId: String) {
    performCounted(
        messageFor = { count -> UiText.Plural(R.plurals.tasks_subtasks_deleted, count, count) },
        countOf = { change -> change.deleted.size },
        work = { it.deleteAllSubtasks(parentId) }
    )
}

// MARK: Internal helpers

private suspend fun TasksStore.completeTask(id: String, keepSubtasksOpen: Boolean) {
    val now = localNow()
    val openIds = openSubtasks(id).mapTo(HashSet()) { it.id }
    val restoring = if (keepSubtasksOpen) openIds else emptySet()
    val completion: TaskCompletion =
        run { core ->
            val result = core.complete(id = id, localNow = now)
            val reopened = result.change.changed.filter { it.taskId in restoring }
            if (reopened.isNotEmpty()) {
                core.undo(
                    TaskChange(
                        changed = reopened,
                        created = emptyList(),
                        deleted = emptyList(),
                        removed = emptyList()
                    )
                )
            }
            result
        } ?: return
    val counted =
        completion.change.copy(
            changed = completion.change.changed.filter { it.taskId !in restoring }
        )
    trackChange(counted)
    val message = completionMessage(completion, cascaded = openIds.isNotEmpty() && !keepSubtasksOpen)
    recordToast(message = message, change = completion.change)
}

private fun completionMessage(completion: TaskCompletion, cascaded: Boolean): UiText {
    val next = completion.nextDueDate
    return when {
        completion.repeating && next != null ->
            UiText.Resource(R.string.tasks_toast_next_occurrence, TaskDates.shortDate(next))

        completion.repeating ->
            UiText.Resource(R.string.tasks_toast_series_complete)

        cascaded ->
            UiText.Resource(R.string.tasks_subtask_parent_and_subtasks_completed)

        else ->
            UiText.Resource(R.string.tasks_toast_completed)
    }
}

private fun TasksStore.offerParentCompletion(parentId: String) {
    val parent = data.value.items[parentId] ?: return
    if (parent.isDone) return
    val children = subtasks(parentId)
    if (children.isNotEmpty() && children.all { it.isDone }) {
        prompt.value = TasksPrompt.AllSubtasksDone(parentId)
    }
}

private suspend fun TasksStore.performCounted(
    messageFor: (Int) -> UiText,
    countOf: (TaskChange) -> Int = { change -> change.changed.mapTo(HashSet()) { it.taskId }.size },
    work: (TasksInterface) -> TaskChange
): TaskChange? {
    val change = perform(null, work) ?: return null
    val count = countOf(change)
    recordToast(message = messageFor(count), change = change)
    return change
}
