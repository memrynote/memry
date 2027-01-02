package com.memrynote.app.features.tasks.composer

import androidx.compose.runtime.saveable.Saver
import com.memrynote.app.features.tasks.store.DraftReminder
import com.memrynote.app.features.tasks.store.QuickAddPicks
import com.memrynote.app.features.tasks.store.TaskDraft
import com.memrynote.app.features.tasks.store.TasksSpecJson
import com.memrynote.app.features.tasks.store.TasksStore
import com.memrynote.app.features.tasks.store.addReminder
import com.memrynote.app.features.tasks.store.createTask
import com.memrynote.app.features.tasks.store.noteIdsForTitles
import com.memrynote.core.QuickAddParse
import com.memrynote.core.RepeatRule
import java.util.UUID
import kotlinx.serialization.Serializable
import kotlinx.serialization.encodeToString

@Serializable
data class TaskComposerRequest(
    val id: String = UUID.randomUUID().toString(),
    val projectId: String? = null,
    val dueDate: String? = null,
    val statusId: String? = null,
    val priority: Long? = null,
    val parentId: String? = null
) {
    companion object {
        val NullableSaver: Saver<TaskComposerRequest?, Any> =
            Saver(
                save = { request -> request?.let { TasksSpecJson.encodeToString(it) } ?: false },
                restore = { saved ->
                    (saved as? String)?.let { raw ->
                        runCatching { TasksSpecJson.decodeFromString<TaskComposerRequest>(raw) }.getOrNull()
                    }
                }
            )
    }
}

data class TaskComposerDraft(
    val notes: String = "",
    val due: Due? = null,
    val priority: Long? = null,
    val projectId: String? = null,
    val statusId: String? = null,
    val parentId: String? = null,
    val tags: List<String> = emptyList(),
    val rule: Rule? = null,
    val startDate: String? = null,
    val reminder: DraftReminder? = null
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
        startDate = null,
        reminder = null
    )

    companion object {
        val Saver: Saver<TaskComposerDraft, String> =
            Saver(
                save = { draft -> TasksSpecJson.encodeToString(SavedComposerDraft.from(draft)) },
                restore = { raw ->
                    runCatching { TasksSpecJson.decodeFromString<SavedComposerDraft>(raw).toDraft() }
                        .getOrDefault(TaskComposerDraft())
                }
            )
    }
}

val QuickAddPicksSaver: Saver<QuickAddPicks, String> =
    Saver(
        save = { picks -> TasksSpecJson.encodeToString(SavedQuickAddPicks(picks.notes, picks.projects)) },
        restore = { raw ->
            runCatching { TasksSpecJson.decodeFromString<SavedQuickAddPicks>(raw) }
                .map { QuickAddPicks(notes = it.notes, projects = it.projects) }
                .getOrDefault(QuickAddPicks())
        }
    )

@Serializable
private data class SavedQuickAddPicks(
    val notes: Map<String, String> = emptyMap(),
    val projects: Map<String, String> = emptyMap()
)

@Serializable
internal data class SavedRepeatRule(
    val frequency: String,
    val interval: Long,
    val daysOfWeek: List<Long>? = null,
    val monthlyType: String? = null,
    val dayOfMonth: Long? = null,
    val weekOfMonth: Long? = null,
    val dayOfWeekForMonth: Long? = null,
    val endType: String,
    val endDate: String? = null,
    val endCount: Long? = null,
    val completedCount: Long,
    val createdAt: String? = null
) {
    fun toCore(): RepeatRule = RepeatRule(
        frequency = frequency,
        interval = interval,
        daysOfWeek = daysOfWeek,
        monthlyType = monthlyType,
        dayOfMonth = dayOfMonth,
        weekOfMonth = weekOfMonth,
        dayOfWeekForMonth = dayOfWeekForMonth,
        endType = endType,
        endDate = endDate,
        endCount = endCount,
        completedCount = completedCount,
        createdAt = createdAt
    )

    companion object {
        fun from(rule: RepeatRule): SavedRepeatRule = SavedRepeatRule(
            frequency = rule.frequency,
            interval = rule.interval,
            daysOfWeek = rule.daysOfWeek,
            monthlyType = rule.monthlyType,
            dayOfMonth = rule.dayOfMonth,
            weekOfMonth = rule.weekOfMonth,
            dayOfWeekForMonth = rule.dayOfWeekForMonth,
            endType = rule.endType,
            endDate = rule.endDate,
            endCount = rule.endCount,
            completedCount = rule.completedCount,
            createdAt = rule.createdAt
        )
    }
}

@Serializable
private data class SavedComposerDraft(
    val notes: String = "",
    val dueKind: String? = null,
    val dueDate: String? = null,
    val dueTime: String? = null,
    val priority: Long? = null,
    val projectId: String? = null,
    val statusId: String? = null,
    val parentId: String? = null,
    val tags: List<String> = emptyList(),
    val ruleKind: String? = null,
    val rule: SavedRepeatRule? = null,
    val repeatFrom: String? = null,
    val startDate: String? = null,
    val reminder: DraftReminder? = null
) {
    fun toDraft(): TaskComposerDraft = TaskComposerDraft(
        notes = notes,
        due =
            when {
                dueKind == "cleared" -> TaskComposerDraft.Due.Cleared
                dueKind == "set" && dueDate != null -> TaskComposerDraft.Due.Set(dueDate, dueTime)
                else -> null
            },
        priority = priority,
        projectId = projectId,
        statusId = statusId,
        parentId = parentId,
        tags = tags,
        rule =
            when {
                ruleKind == "cleared" -> TaskComposerDraft.Rule.Cleared
                ruleKind == "set" && rule != null -> TaskComposerDraft.Rule.Set(rule.toCore(), repeatFrom)
                else -> null
            },
        startDate = startDate,
        reminder = reminder
    )

    companion object {
        fun from(draft: TaskComposerDraft): SavedComposerDraft {
            val dueSet = draft.due as? TaskComposerDraft.Due.Set
            val ruleSet = draft.rule as? TaskComposerDraft.Rule.Set
            return SavedComposerDraft(
                notes = draft.notes,
                dueKind =
                    when (draft.due) {
                        is TaskComposerDraft.Due.Set -> "set"
                        TaskComposerDraft.Due.Cleared -> "cleared"
                        null -> null
                    },
                dueDate = dueSet?.date,
                dueTime = dueSet?.time,
                priority = draft.priority,
                projectId = draft.projectId,
                statusId = draft.statusId,
                parentId = draft.parentId,
                tags = draft.tags,
                ruleKind =
                    when (draft.rule) {
                        is TaskComposerDraft.Rule.Set -> "set"
                        TaskComposerDraft.Rule.Cleared -> "cleared"
                        null -> null
                    },
                rule = ruleSet?.let { SavedRepeatRule.from(it.rule) },
                repeatFrom = ruleSet?.repeatFrom,
                startDate = draft.startDate,
                reminder = draft.reminder
            )
        }
    }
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
    val startDate: String?,
    val reminder: DraftReminder? = null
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
                startDate = draft.startDate,
                reminder = draft.reminder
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
    return createTask(draft)?.also { id ->
        values.reminder?.let { addReminder(id, it, composing = true) }
    }
}
