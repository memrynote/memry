package com.memrynote.app.features.tasks.store

import com.memrynote.app.R
import com.memrynote.app.core.UiText
import com.memrynote.core.RepeatRule
import com.memrynote.core.TaskChange
import com.memrynote.core.TaskItem

sealed interface RepeatingEdit {
    data class Due(val date: String?, val time: String?) : RepeatingEdit

    data class Start(val date: String?) : RepeatingEdit

    data class Rule(val rule: RepeatRule, val from: String?) : RepeatingEdit
}

internal suspend fun TasksStore.requestDue(task: TaskItem, date: String?, time: String?, message: UiText) {
    val due = RepeatingEdit.Due(date, time.takeIf { date != null })
    requestEdits(task, listOf(due), message)
}

internal suspend fun TasksStore.requestEdits(
    task: TaskItem,
    edits: List<RepeatingEdit>,
    message: UiText = UiText.Resource(R.string.tasks_toast_updated)
) {
    if (edits.isEmpty()) return
    if (data.value.items[task.id]?.isRepeating == true) {
        prompt.value = TasksPrompt.EditRepeating(task.id, edits)
    } else {
        applyEdits(task.id, edits, onlyThis = false, message = message)
    }
}

suspend fun TasksStore.stopRepeating(id: String, delete: Boolean) {
    val task = data.value.items[id] ?: return
    if (delete) {
        requestDelete(task)
    } else {
        perform(UiText.Resource(R.string.tasks_toast_updated)) { it.setRepeat(id, null, null) }
    }
}

suspend fun TasksStore.applyEdits(
    id: String,
    edits: List<RepeatingEdit>,
    onlyThis: Boolean,
    message: UiText = UiText.Resource(R.string.tasks_toast_updated)
) {
    val detach = onlyThis && data.value.items[id]?.isRepeating == true
    perform(message) { core ->
        var merged: TaskChange? = if (detach) core.setRepeat(id, null, null) else null
        for (edit in edits) {
            val change = when (edit) {
                is RepeatingEdit.Due -> core.setDue(id, edit.date, edit.time)
                is RepeatingEdit.Start -> core.setStartDate(id, edit.date)
                is RepeatingEdit.Rule -> if (detach) null else core.setRepeat(id, edit.rule, edit.from)
            }
            merged = TasksStore.merge(merged, change)
        }
        requireNotNull(merged)
    }
}
