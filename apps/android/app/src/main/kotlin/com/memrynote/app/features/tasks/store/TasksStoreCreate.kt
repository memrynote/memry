package com.memrynote.app.features.tasks.store

import com.memrynote.app.R
import com.memrynote.app.core.UiText
import com.memrynote.core.NewTaskInput
import com.memrynote.core.ProjectItem
import com.memrynote.core.QuickAddParse
import com.memrynote.core.RelatedItemRecord
import com.memrynote.core.RepeatRule
import com.memrynote.core.TaskItem
import java.util.Locale

private const val RELATED_NOTE_MATCH_LIMIT = 20u
private const val NOTE_SUGGESTION_LIMIT = 10u

data class TaskDraft(
    val title: String = "",
    val description: String = "",
    val projectId: String? = null,
    val statusId: String? = null,
    val parentId: String? = null,
    val priority: Long = 0L,
    val dueDate: String? = null,
    val dueTime: String? = null,
    val startDate: String? = null,
    val rule: RepeatRule? = null,
    val repeatFrom: String? = null,
    val tags: List<String> = emptyList(),
    val linkedNoteIds: List<String> = emptyList()
) {
    val trimmedTitle: String
        get() = title.trim()

    fun toInput(resolvedProjectId: String): NewTaskInput {
        val body = description.trim()
        return NewTaskInput(
            title = trimmedTitle,
            projectId = resolvedProjectId,
            statusId = statusId,
            parentId = parentId,
            priority = priority,
            description = body.ifEmpty { null },
            dueDate = dueDate,
            dueTime = if (dueDate == null) null else dueTime,
            startDate = startDate,
            repeat = rule,
            repeatFrom = if (rule == null) null else repeatFrom,
            tags = tags,
            linkedNoteIds = linkedNoteIds,
            linkedCanvasIds = emptyList(),
            sourceNoteId = null,
            position = null
        )
    }
}

data class QuickAddPicks(val notes: Map<String, String> = emptyMap(), val projects: Map<String, String> = emptyMap())

val ProjectItem.quickAddMarker: String
    get() = name.trim().split(Regex("\\s+")).filter { it.isNotEmpty() }.joinToString(separator = "-")

fun TasksStore.resolveProjectId(parsed: String?, preferred: String? = null): String? {
    val currentData = data.value
    val live = currentData.projects.filter { it.archivedAt == null }
    fun liveId(id: String?): String? = id?.takeIf { candidate -> live.any { it.id == candidate } }
    if (parsed != null && currentData.projects.any { it.id == parsed }) {
        return parsed
    }
    return liveId(preferred)
        ?: liveId(view.value.projectId)
        ?: liveId(currentData.settings?.defaultProjectId)
        ?: live.firstOrNull { it.isInbox }?.id
        ?: live.firstOrNull()?.id
}

fun TasksStore.defaultDueDate(): String? = if (view.value.tab == TasksTab.TODAY) today() else null

fun TasksStore.parentCandidates(): List<TaskItem> =
    data.value.ordered.filter { it.archivedAt == null && !it.isDone && canAddSubtask(it.id) }

@Suppress("ReturnCount")
suspend fun TasksStore.createTask(draft: TaskDraft): String? {
    if (draft.trimmedTitle.isEmpty()) return null
    val projectId = draft.projectId ?: resolveProjectId(parsed = null) ?: return null
    val input = draft.toInput(resolvedProjectId = projectId)
    val change = perform(UiText.Resource(R.string.tasks_toast_created)) { it.create(input) }
    return change?.created?.firstOrNull()
}

suspend fun TasksStore.parseQuickAdd(text: String): QuickAddParse? {
    val now = localNow()
    return read { it.parseQuickAdd(input = text, now = now) }
}

@Suppress("ReturnCount")
suspend fun TasksStore.submitQuickAdd(text: String, preferredProjectId: String?, picks: QuickAddPicks): String? {
    val trimmed = text.trim()
    if (trimmed.isEmpty()) return null
    val parsed = parseQuickAdd(trimmed) ?: return null
    val title = parsed.title.trim()
    if (title.isEmpty()) return null
    val pickedProject = pickedProjectIdInText(trimmed, picks)
    val projectId = resolveProjectId(parsed = pickedProject ?: parsed.projectId, preferred = preferredProjectId)
        ?: return null
    val dueDate = parsed.dueDate ?: defaultDueDate()
    val draft =
        TaskDraft(
            title = title,
            projectId = projectId,
            priority = parsed.priority,
            dueDate = dueDate,
            dueTime = if (parsed.dueDate == null) null else parsed.dueTime,
            rule = parsed.repeat,
            tags = parsed.tags,
            linkedNoteIds = noteIdsForTitles(parsed.noteTitles, picks)
        )
    return createTask(draft)
}

fun pickedProjectIdInText(text: String, picks: QuickAddPicks): String? = text
    .lowercase(Locale.ROOT)
    .split(Regex("\\s+"))
    .firstOrNull { it.startsWith("+") && it.length > 1 && picks.projects.containsKey(it.substring(1)) }
    ?.let { picks.projects[it.substring(1)] }

suspend fun TasksStore.noteIdsForTitles(titles: List<String>, picks: QuickAddPicks): List<String> {
    val ids = ArrayList<String>(titles.size)
    val seen = HashSet<String>()
    for (title in titles) {
        val key = title.lowercase(Locale.ROOT)
        val picked = picks.notes[key]
        val resolved =
            if (picked != null) {
                picked
            } else {
                val found = read { it.searchRelated(query = title, limit = RELATED_NOTE_MATCH_LIMIT) }.orEmpty()
                found.firstOrNull { it.kind == "note" && it.title.lowercase(Locale.ROOT) == key }?.id
            }
        if (resolved != null && seen.add(resolved)) {
            ids.add(resolved)
        }
    }
    return ids
}

fun TasksStore.projectSuggestions(query: String): List<ProjectItem> {
    val lower = query.lowercase(Locale.ROOT)
    return data.value.projects
        .filter { it.archivedAt == null }
        .filter {
            lower.isEmpty() ||
                lower in it.name.lowercase(Locale.ROOT) ||
                lower in it.id.lowercase(Locale.ROOT)
        }
}

fun TasksStore.tagSuggestions(query: String): List<String> {
    val counts = LinkedHashMap<String, Int>()
    for (task in data.value.ordered) {
        for (tag in task.tags) {
            counts[tag] = (counts[tag] ?: 0) + 1
        }
    }
    val lower = query.lowercase(Locale.ROOT)
    return counts.entries
        .filter { lower.isEmpty() || lower in it.key.lowercase(Locale.ROOT) }
        .sortedWith(compareByDescending<Map.Entry<String, Int>> { it.value }.thenBy { it.key })
        .map { it.key }
}

suspend fun TasksStore.noteSuggestions(query: String, limit: UInt = NOTE_SUGGESTION_LIMIT): List<RelatedItemRecord> =
    read { it.searchRelated(query = query, limit = limit) }.orEmpty().filter { it.kind == "note" }
