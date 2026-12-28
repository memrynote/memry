package com.memrynote.app.features.tasks.composer

import com.memrynote.app.features.tasks.store.QuickAddPicks
import com.memrynote.app.features.tasks.store.TaskDraft
import com.memrynote.app.features.tasks.store.TasksStore
import com.memrynote.app.features.tasks.store.createTask
import com.memrynote.app.features.tasks.store.noteIdsForTitles
import com.memrynote.core.QuickAddParse
import com.memrynote.core.RepeatRule
import java.util.UUID

data class TaskComposerRequest(
    val id: String = UUID.randomUUID().toString(),
    val projectId: String? = null,
    val dueDate: String? = null,
    val statusId: String? = null,
    val priority: Long? = null,
    val parentId: String? = null
)

data class TaskComposerDraft(
    val notes: String = "",
    val due: Due? = null,
    val priority: Long? = null,
    val projectId: String? = null,
    val statusId: String? = null,
    val parentId: String? = null,
    val tags: List<String> = emptyList(),
    val rule: Rule? = null,
    val startDate: String? = null
) {
    sealed interface Due {
        data class Set(val date: String, val time: String?) : Due

        data object Cleared : Due
    }

    sealed interface Rule {
        data class Set(val rule: RepeatRule, val repeatFrom: String?) : Rule

        data object Cleared : Rule
    }

    /**
     * Keeps project, parent, status and due date (clearing time); resets
     * notes, priority, tags, repeat and start date for rapid next entry.
     */
    fun resetForNext(): TaskComposerDraft = copy(
        notes = "",
        due =
            when (val current = due) {
                is Due.Set -> Due.Set(date = current.date, time = null)
                Due.Cleared -> Due.Cleared
                null -> null
            },
        priority = null,
        tags = emptyList(),
        rule = null,
        startDate = null
    )
}

data class TaskComposerValues(
    val title: String,
    val dueDate: String?,
    val dueTime: String?,
    val priority: Long,
    val projectId: String?,
    val statusId: String?,
    val parentId: String?,
    val tags: List<String>,
    val rule: RepeatRule?,
    val repeatFrom: String?,
    val startDate: String?
) {
    val canSubmit: Boolean
        get() = title.isNotEmpty() && projectId != null

    companion object {
        @Suppress("LongParameterList", "CyclomaticComplexMethod")
        fun resolve(
            text: String,
            parse: QuickAddParse?,
            draft: TaskComposerDraft,
            request: TaskComposerRequest,
            fallbackDue: String?,
            resolveProject: (parsed: String?, preferred: String?) -> String?
        ): TaskComposerValues {
            val title = (parse?.title ?: text).trim()
            val (dueDate, dueTime) =
                when (val due = draft.due) {
                    is TaskComposerDraft.Due.Set -> due.date to due.time

                    TaskComposerDraft.Due.Cleared -> null to null

                    null -> {
                        val date = parse?.dueDate ?: request.dueDate ?: fallbackDue
                        val time = if (parse?.dueDate == null) null else parse.dueTime
                        date to time
                    }
                }
            val (rule, repeatFrom) =
                when (val draftRule = draft.rule) {
                    is TaskComposerDraft.Rule.Set -> draftRule.rule to draftRule.repeatFrom
                    TaskComposerDraft.Rule.Cleared -> null to null
                    null -> parse?.repeat to null
                }
            val parsedPriority = parse?.priority?.takeIf { it > 0L }
            val tags = ArrayList<String>(parse?.tags.orEmpty())
            for (tag in draft.tags) {
                if (tags.none { it.equals(tag, ignoreCase = true) }) {
                    tags.add(tag)
                }
            }
            return TaskComposerValues(
                title = title,
                dueDate = dueDate,
                dueTime = dueTime,
                priority = draft.priority ?: parsedPriority ?: request.priority ?: 0L,
                projectId = draft.projectId ?: resolveProject(parse?.projectId, request.projectId),
                statusId = draft.statusId ?: request.statusId,
                parentId = draft.parentId ?: request.parentId,
                tags = tags,
                rule = rule,
                repeatFrom = if (rule == null) null else repeatFrom,
                startDate = draft.startDate
            )
        }
    }
}

suspend fun TasksStore.createComposedTask(
    values: TaskComposerValues,
    notes: String,
    noteTitles: List<String>,
    picks: QuickAddPicks
): String? {
    val projectId = values.projectId
    if (!values.canSubmit || projectId == null) return null
    val targetProject = project(projectId)
    val validStatusId =
        values.statusId?.takeIf { id -> targetProject?.statuses?.any { it.id == id } == true }
    val validParentId =
        values.parentId?.takeIf { id -> data.value.items[id]?.projectId == projectId }
    val draft =
        TaskDraft(
            title = values.title,
            description = notes,
            projectId = projectId,
            statusId = validStatusId,
            parentId = validParentId,
            priority = values.priority,
            dueDate = values.dueDate,
            dueTime = if (values.dueDate == null) null else values.dueTime,
            startDate = values.startDate,
            rule = values.rule,
            repeatFrom = values.repeatFrom,
            tags = values.tags,
            linkedNoteIds = noteIdsForTitles(noteTitles, picks)
        )
    return createTask(draft)
}
