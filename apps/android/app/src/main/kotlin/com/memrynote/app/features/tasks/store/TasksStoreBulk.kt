@file:Suppress("MatchingDeclarationName")

package com.memrynote.app.features.tasks.store

import com.memrynote.app.R
import com.memrynote.app.core.UiText
import com.memrynote.core.TaskChange
import com.memrynote.core.TaskItem
import com.memrynote.core.TasksInterface
import kotlinx.coroutines.sync.withLock

sealed interface BulkAction {
    data object Complete : BulkAction
    data object Delete : BulkAction
    data class Archive(val restore: Boolean) : BulkAction
    data class Priority(val level: Long) : BulkAction
    data class Move(val id: String, val name: String) : BulkAction
    data class Status(val id: String, val name: String, val project: String) : BulkAction
    data class Due(val date: String?, val time: String?) : BulkAction
    data class Preset(val phrase: String?, val group: UiText? = null) : BulkAction
}

@Suppress("CyclomaticComplexMethod")
private fun BulkAction.message(size: Int): UiText {
    val count = UiText.Plural(R.plurals.tasks_subtitle_tasks, size, size)
    return when (this) {
        BulkAction.Complete -> UiText.Plural(R.plurals.tasks_bulk_complete, size, size)

        BulkAction.Delete -> UiText.Resource(R.string.tasks_bulk_delete, count)

        is BulkAction.Archive -> UiText.Resource(
            if (restore) R.string.tasks_bulk_unarchive else R.string.tasks_bulk_archive,
            count
        )

        is BulkAction.Priority -> if (level == 0L) {
            UiText.Resource(R.string.tasks_bulk_unpriority, count)
        } else {
            UiText.Resource(R.string.tasks_bulk_priority, TaskListRules.priorityLabel(level), count)
        }

        is BulkAction.Move -> UiText.Resource(R.string.tasks_bulk_move, count, name)

        is BulkAction.Status -> UiText.Resource(R.string.tasks_bulk_move, count, name)

        is BulkAction.Due -> UiText.Resource(
            if (date ==
                null
            ) {
                R.string.tasks_bulk_clear
            } else {
                R.string.tasks_bulk_due
            },
            count
        )

        is BulkAction.Preset -> when {
            group == null -> UiText.Resource(R.string.tasks_bulk_due, count)
            size == 1 -> UiText.Resource(R.string.tasks_row_rescheduled_to, group)
            else -> UiText.Resource(R.string.tasks_bulk_reschedule, size, group)
        }
    }
}

private fun BulkAction.apply(core: TasksInterface, ids: List<String>): TaskChange = when (this) {
    BulkAction.Complete -> core.bulkComplete(ids)
    BulkAction.Delete -> core.bulkDelete(ids)
    is BulkAction.Move -> core.bulkMove(ids, id)
    is BulkAction.Status -> core.bulkSetStatus(ids, id)
    is BulkAction.Archive -> if (restore) core.bulkUnarchive(ids) else core.bulkArchive(ids)
    is BulkAction.Priority -> core.bulkSetPriority(ids, level)
    is BulkAction.Due -> core.bulkSetDue(ids, date, time)
    is BulkAction.Preset -> error("Resolve presets before writing")
}

private fun BulkAction.accepts(task: TaskItem): Boolean = when (this) {
    BulkAction.Complete -> !task.isDone

    is BulkAction.Status -> task.projectId == project

    BulkAction.Delete,
    is BulkAction.Archive,
    is BulkAction.Priority,
    is BulkAction.Move,
    is BulkAction.Preset,
    is BulkAction.Due -> true
}

private suspend fun TasksStore.bulkTargets(ids: Set<String>, action: BulkAction): List<TaskItem> {
    val current = read { tasks -> ids.mapNotNull(tasks::get) } ?: return emptyList()
    val targets = current.filter(action::accepts)
    if (targets.isEmpty()) {
        if (current.isNotEmpty() && action == BulkAction.Complete) {
            showPlainToast(UiText.Resource(R.string.tasks_already_complete))
        }
        refresh()
    }
    return targets
}

// Each time group commits independently. Keep the successful prefix undoable if a later group fails.
suspend fun TasksStore.bulk(selection: Set<String>, action: BulkAction): Set<String> {
    val preset = action as? BulkAction.Preset
    val day = preset?.phrase?.let { phrase ->
        read { parsing.parseDate(phrase, localNow())?.date } ?: return emptySet()
    }
    val written = mutableSetOf<String>()
    var undo: TaskChange? = null
    var targets = bulkTargets(selection, action)
    while (targets.isNotEmpty()) {
        val time = if (day == null) null else targets.first().dueTime
        val ids = targets.filter { day == null || it.dueTime == time }.map { it.id }
        val operation = if (preset == null) action else BulkAction.Due(day, time)
        val change = perform(null) { operation.apply(it, ids) } ?: break
        written.addAll(ids)
        undo = TasksStore.merge(undo, change)
        // A peer can change times or delete rows while the preceding group commits.
        val remaining = targets.mapTo(mutableSetOf()) { it.id } - written
        targets = if (remaining.isEmpty()) emptyList() else bulkTargets(remaining, action)
    }
    undo?.let { recordToast(action.message(written.size), it) }
    return written
}

suspend fun TasksStore.moveRows(move: TaskListMove.Reorder, selection: Set<String>) = reorderLock.withLock {
    val section = move.section
    val rows = section.rows
    if (listSections().none { it.id == section.id && it.rows == rows }) return@withLock
    val next = TaskReorder.topLevelOrder(rows, move.from, move.destination, selection)
    if (next == rows.filter { it.depth == 0 }.map { it.id }) return@withLock
    val prior = orders.value
    orders.value = TaskListOrders(prior.orders + (section.id to next))
    if (perform(null) { it.reorder(next, next.indices.map(Int::toLong)) } == null) {
        orders.value = prior
    } else if (preferences != null) {
        try {
            orders.value = TaskListOrders.apply(preferences, vaultId, section.id, next)
        } catch (error: kotlinx.serialization.SerializationException) {
            report(error)
        } catch (error: java.io.IOException) {
            report(error)
        }
    }
}
