package com.memrynote.app.features.tasks.dates

import com.memrynote.app.features.tasks.composer.TaskComposerDraft
import com.memrynote.app.features.tasks.composer.TaskComposerValues
import com.memrynote.app.features.tasks.store.DraftReminder
import com.memrynote.app.features.tasks.store.TasksStore
import com.memrynote.app.features.tasks.store.detailSetDue
import com.memrynote.app.features.tasks.store.detailSetStartDate
import com.memrynote.core.RepeatRule
import com.memrynote.core.TaskItem

private const val DAY_KEY_LENGTH = 10

data class TaskWhenDraft(
    val date: String? = null,
    val time: String? = null,
    val rule: RepeatRule? = null,
    val repeatFrom: String? = null,
    val startDate: String? = null,
    val reminder: DraftReminder? = null
) {
    companion object {
        fun from(values: TaskComposerValues): TaskWhenDraft = TaskWhenDraft(
            date = values.dueDate,
            time = if (values.dueDate == null) null else values.dueTime,
            rule = values.rule,
            repeatFrom = values.repeatFrom,
            startDate = values.startDate,
            reminder = values.reminder
        )

        fun from(task: TaskItem): TaskWhenDraft = TaskWhenDraft(
            date = task.dueDate?.take(DAY_KEY_LENGTH),
            time = if (task.dueDate == null) null else task.dueTime,
            rule = task.repeat,
            repeatFrom = task.repeatFrom,
            startDate = task.startDate?.take(DAY_KEY_LENGTH)
        )
    }
}

sealed interface TaskWhenTarget {
    data class Draft(val initial: TaskWhenDraft) : TaskWhenTarget

    data class Task(val task: TaskItem) : TaskWhenTarget
}

fun TaskComposerDraft.applyWhen(whenDraft: TaskWhenDraft, original: TaskWhenDraft): TaskComposerDraft {
    val nextDue =
        if (whenDraft.date != original.date || whenDraft.time != original.time) {
            whenDraft.date?.let { TaskComposerDraft.Due.Set(date = it, time = whenDraft.time) }
                ?: TaskComposerDraft.Due.Cleared
        } else {
            due
        }
    val nextRule =
        if (whenDraft.rule != original.rule || whenDraft.repeatFrom != original.repeatFrom) {
            whenDraft.rule?.let { TaskComposerDraft.Rule.Set(rule = it, repeatFrom = whenDraft.repeatFrom) }
                ?: TaskComposerDraft.Rule.Cleared
        } else {
            rule
        }
    return copy(due = nextDue, rule = nextRule, startDate = whenDraft.startDate, reminder = whenDraft.reminder)
}

/**
 * Commits edits from [TaskWhenSheet] to a live task. Step 32 (#4582) adds the
 * Repeat page and repeating-task prompts; until then due and start edits write
 * directly to the task.
 */
object TaskWhenCommit {
    suspend fun write(store: TasksStore, task: TaskItem, original: TaskWhenDraft, draft: TaskWhenDraft) {
        val dueChanged = draft.date != original.date || draft.time != original.time
        val startChanged = draft.startDate != original.startDate
        if (dueChanged) {
            store.detailSetDue(
                task = task,
                date = draft.date,
                time = if (draft.date == null) null else draft.time
            )
        }
        if (startChanged) {
            val latest = store.data.value.items[task.id] ?: task
            store.detailSetStartDate(task = latest, date = draft.startDate)
        }
    }
}
