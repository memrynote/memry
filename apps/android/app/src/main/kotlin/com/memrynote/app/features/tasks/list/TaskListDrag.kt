package com.memrynote.app.features.tasks.list

import androidx.compose.foundation.lazy.LazyListState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.CustomAccessibilityAction
import com.memrynote.app.R
import com.memrynote.app.design.ReorderState
import com.memrynote.app.design.rememberReorderState
import com.memrynote.app.features.tasks.store.BulkAction
import com.memrynote.app.features.tasks.store.TaskListFlatItem
import com.memrynote.app.features.tasks.store.TaskListMove
import com.memrynote.app.features.tasks.store.TaskListSection
import com.memrynote.app.features.tasks.store.TasksStore
import com.memrynote.app.features.tasks.store.bulk
import com.memrynote.app.features.tasks.store.moveRows

class TaskListDrag(sections: List<TaskListSection>) {
    private val original = sections.flatMap { section ->
        listOfNotNull(if (section.title == null) null else TaskListFlatItem(section, null)) +
            section.rows.map { TaskListFlatItem(section, it) }
    }

    // Compute neighboring roots once per layout, not once per composed row.
    private val targets = sections.associate { section ->
        val roots = section.rows.indices.filter { section.rows[it].depth == 0 }
        section.id to roots.mapIndexed { index, from ->
            val up = roots.getOrNull(index - 1)
            val down = roots.getOrNull(index + 1)?.plus(1)
            section.rows[from].id to listOfNotNull(
                up?.let { R.string.tasks_move_up to TaskListMove.Reorder(section, from, it) },
                down?.let { R.string.tasks_move_down to TaskListMove.Reorder(section, from, it) }
            )
        }.toMap()
    }

    fun moves(item: TaskListFlatItem) = targets[item.section.id]?.get(item.row?.id).orEmpty()

    var items by mutableStateOf(original)
        private set
    private var source: Any? = null

    fun move(key: Any, target: Any) {
        val from = items.indexOfFirst { it.key == key }
        val to = items.indexOfFirst { it.key == target }
        if (from < 0 || to < 0) return
        source = key
        items = items.toMutableList().apply { add(to, removeAt(from)) }
    }

    fun drop(store: TasksStore, selected: Set<String>) {
        val from = original.indexOfFirst { it.key == source }
        val drop = items.indexOfFirst { it.key == source }
        items = original
        source = null
        when (val move = TaskListMove.resolve(original, from, drop, store.view.value.sort.field)) {
            TaskListMove.None -> Unit

            is TaskListMove.Reorder -> store.launchAction { moveRows(move, selected) }

            is TaskListMove.Reschedule -> {
                val ids = if (move.id in selected) {
                    original.mapNotNull { it.row?.id }.filterTo(mutableSetOf()) { it in selected }
                } else {
                    setOf(move.id)
                }
                store.launchAction { bulk(ids, BulkAction.Preset(move.bucket.phrase, move.label)) }
            }
        }
    }
}

@Composable
fun TaskListDrag.state(list: LazyListState, store: TasksStore, selection: TaskSelection): ReorderState {
    val haptic = LocalHapticFeedback.current
    return rememberReorderState(list, ::move) {
        haptic.performHapticFeedback(HapticFeedbackType.LongPress)
        drop(store, selection.ids)
    }
}

@Composable
fun TaskListDrag.moveActions(
    item: TaskListFlatItem,
    store: TasksStore,
    selection: TaskSelection
): List<CustomAccessibilityAction> = moves(item).map { (label, move) ->
    CustomAccessibilityAction(stringResource(label)) {
        store.launchAction { moveRows(move, selection.ids) }
        true
    }
}
