@file:Suppress("TooManyFunctions")

package com.memrynote.app.features.tasks.store

import com.memrynote.app.R
import com.memrynote.app.core.UiText
import com.memrynote.core.LinkedItemRecord
import com.memrynote.core.RelatedItemRecord
import com.memrynote.core.RepeatRule
import com.memrynote.core.TaskItem
import java.util.Locale

private const val DEFAULT_TAG_SUGGESTION_LIMIT = 5
private const val FILTERED_TAG_SUGGESTION_LIMIT = 8
private const val RELATED_SEARCH_LIMIT = 20u

suspend fun TasksStore.ensureTaskLoaded(taskId: String) {
    loadIfNeeded()
    if (data.value.items[taskId] != null) return
    val found = read { it.get(taskId) }
    if (found != null) {
        refresh()
    }
}

/**
 * Renames a task. A blank or unchanged title is dropped without writing.
 * Returns true if the title was persisted, false if dropped or failed.
 */
suspend fun TasksStore.detailRename(task: TaskItem, title: String): Boolean {
    val trimmed = title.trim()
    if (trimmed.isEmpty() || trimmed == task.title) return false
    val id = task.id
    return perform(null) { it.setTitle(id = id, title = trimmed) } != null
}

suspend fun TasksStore.detailSetStatus(task: TaskItem, statusId: String) {
    if (statusId == task.statusId) return
    val id = task.id
    perform(UiText.Resource(R.string.tasks_detail_status_changed)) {
        it.setStatus(id = id, statusId = statusId)
    }
}

suspend fun TasksStore.detailSetPriority(task: TaskItem, priority: Long) {
    if (priority == task.priority) return
    val id = task.id
    perform(
        UiText.Resource(R.string.tasks_detail_priority_changed, TaskListRules.priorityLabel(priority))
    ) {
        it.setPriority(id = id, priority = priority)
    }
}

suspend fun TasksStore.detailSetDue(task: TaskItem, date: String?, time: String?) {
    val effectiveTime = if (date == null) null else time
    if (date == task.dueDate && effectiveTime == task.dueTime) return
    requestDue(task, date, effectiveTime, UiText.Resource(R.string.tasks_detail_due_date_changed))
}

suspend fun TasksStore.detailSetStartDate(task: TaskItem, date: String?) {
    if (date == task.startDate) return
    requestEdits(task, listOf(RepeatingEdit.Start(date)))
}

suspend fun TasksStore.detailMove(task: TaskItem, projectId: String) {
    if (projectId == task.projectId) return
    val id = task.id
    perform(UiText.Resource(R.string.tasks_detail_moved_to_project)) {
        it.setProject(id = id, projectId = projectId)
    }
}

suspend fun TasksStore.detailSetRepeat(task: TaskItem, rule: RepeatRule?, repeatFrom: String?) {
    if (rule == null) {
        if (task.isRepeating) prompt.value = TasksPrompt.StopRepeating(task.id)
    } else if (task.repeat != rule || task.repeatFrom != repeatFrom) {
        requestEdits(task, listOf(RepeatingEdit.Rule(rule, repeatFrom)))
    }
}

suspend fun TasksStore.detailSetDescription(taskId: String, text: String): Boolean {
    val task = data.value.items[taskId]
    return when {
        task == null -> false
        text == task.description.orEmpty() -> true
        else -> perform(null) { it.setDescription(id = taskId, description = text.ifEmpty { null }) } != null
    }
}

suspend fun TasksStore.detailUnarchive(task: TaskItem) {
    val id = task.id
    perform(UiText.Resource(R.string.tasks_toast_updated)) {
        it.bulkUnarchive(listOf(id))
    }
}

suspend fun TasksStore.detailAddTag(task: TaskItem, raw: String) {
    val tag = raw.trim()
    if (tag.isEmpty()) return
    if (task.tags.any { it.equals(tag, ignoreCase = true) }) return
    val id = task.id
    val nextTags = task.tags + tag
    perform(null) { it.setTags(id = id, tags = nextTags) }
}

suspend fun TasksStore.detailRemoveTag(task: TaskItem, tag: String) {
    val id = task.id
    val nextTags = task.tags.filter { it != tag }
    perform(null) { it.setTags(id = id, tags = nextTags) }
}

fun TasksStore.detailTagSuggestions(query: String, excluding: List<String>): List<String> {
    val counts = LinkedHashMap<String, Pair<String, Int>>()
    for (task in data.value.ordered) {
        for (tag in task.tags) {
            val key = tag.lowercase(Locale.ROOT)
            val prev = counts[key]
            counts[key] = if (prev == null) tag to 1 else prev.first to (prev.second + 1)
        }
    }
    val taken = excluding.mapTo(HashSet()) { it.lowercase(Locale.ROOT) }
    val needle = query.trim().lowercase(Locale.ROOT)
    val limit = if (needle.isEmpty()) DEFAULT_TAG_SUGGESTION_LIMIT else FILTERED_TAG_SUGGESTION_LIMIT
    return counts.entries
        .filter { (key, _) -> key !in taken && (needle.isEmpty() || needle in key) }
        .map { it.value }
        .sortedWith(compareByDescending<Pair<String, Int>> { it.second }.thenBy { it.first })
        .take(limit)
        .map { it.first }
}

suspend fun TasksStore.detailLinkedItems(taskId: String): List<LinkedItemRecord> =
    read { it.linkedItems(taskId) }.orEmpty()

suspend fun TasksStore.detailSearchRelated(query: String, task: TaskItem): List<RelatedItemRecord> {
    val found = read { it.searchRelated(query = query, limit = RELATED_SEARCH_LIMIT) }.orEmpty()
    return found.filter { item ->
        if (item.kind == "canvas") {
            item.id !in task.linkedCanvasIds
        } else {
            item.id !in task.linkedNoteIds
        }
    }
}

suspend fun TasksStore.detailAddRelated(item: RelatedItemRecord, task: TaskItem) {
    val id = task.id
    if (item.kind == "canvas") {
        if (item.id in task.linkedCanvasIds) return
        val ids = task.linkedCanvasIds + item.id
        perform(null) { it.setLinkedCanvasIds(id = id, ids = ids) }
    } else {
        if (item.id in task.linkedNoteIds) return
        val ids = task.linkedNoteIds + item.id
        perform(null) { it.setLinkedNoteIds(id = id, ids = ids) }
    }
}

suspend fun TasksStore.detailRemoveRelated(linked: LinkedItemRecord, task: TaskItem) {
    val id = task.id
    if (linked.field == "canvas") {
        val ids = task.linkedCanvasIds.filter { it != linked.id }
        perform(null) { it.setLinkedCanvasIds(id = id, ids = ids) }
    } else {
        val ids = task.linkedNoteIds.filter { it != linked.id }
        perform(null) { it.setLinkedNoteIds(id = id, ids = ids) }
    }
}
