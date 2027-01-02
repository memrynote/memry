package com.memrynote.app.features.tasks.list

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.listSaver
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.input.key.Key
import androidx.compose.ui.input.key.KeyEventType
import androidx.compose.ui.input.key.isCtrlPressed
import androidx.compose.ui.input.key.isMetaPressed
import androidx.compose.ui.input.key.key
import androidx.compose.ui.input.key.onKeyEvent
import androidx.compose.ui.input.key.type
import com.memrynote.app.features.tasks.store.BulkAction
import com.memrynote.app.features.tasks.store.TasksStore
import com.memrynote.app.features.tasks.store.bulk

fun Set<String>.selectRange(anchor: String?, target: String, visible: List<String>): Set<String> {
    val start = visible.indexOf(anchor)
    val end = visible.indexOf(target)
    return if (start < 0 || end < 0) this + target else this + visible.subList(minOf(start, end), maxOf(start, end) + 1)
}

class TaskSelection(val vault: String, initial: Set<String> = emptySet(), active: Boolean = false) {
    var selecting by mutableStateOf(active)
        private set
    var ids by mutableStateOf(initial)
        private set
    var deleting by mutableStateOf(false)
    var writing by mutableStateOf(false)
        private set

    fun begin(id: String? = null) {
        selecting = true
        if (id != null) ids = ids + id
    }

    fun toggle(id: String) {
        ids = if (id in ids) ids - id else ids + id
    }

    fun selectAll(visible: List<String>) {
        if (visible.isEmpty()) return
        begin()
        ids = visible.toSet()
    }

    fun toggleAll(visible: List<String>) {
        if (visible.isNotEmpty() && ids.containsAll(visible)) ids = emptySet() else selectAll(visible)
    }

    fun retain(existing: Set<String>) {
        ids = ids.intersect(existing)
        if (ids.isEmpty()) deleting = false
    }

    fun finish() {
        selecting = false
        deleting = false
        ids = emptySet()
    }

    fun write(store: TasksStore, action: BulkAction) {
        if (writing || ids.isEmpty() || vault != store.vaultId) return
        val selected = ids
        writing = true
        store.launchAction {
            try {
                val changed = bulk(selected, action)
                ids = ids - changed
            } finally {
                writing = false
            }
        }
    }

    companion object {
        private const val SAVED_HEADER_SIZE = 3
        private val process = java.util.UUID.randomUUID().toString()

        fun saver(vault: String) = listSaver<TaskSelection, String>(
            save = { listOf(process, it.vault, it.selecting.toString()) + it.ids },
            restore = {
                if (it[0] == process &&
                    it[1] == vault
                ) {
                    TaskSelection(vault, it.drop(SAVED_HEADER_SIZE).toSet(), it[2].toBoolean())
                } else {
                    null
                }
            }
        )
    }
}

fun Modifier.taskSelectionKeys(selection: TaskSelection, store: TasksStore, visible: List<String>): Modifier =
    onKeyEvent { event ->
        val command = event.isCtrlPressed || event.isMetaPressed
        when {
            event.type != KeyEventType.KeyDown -> return@onKeyEvent false
            command && event.key == Key.A -> selection.selectAll(visible)
            event.key == Key.Escape && selection.ids.isNotEmpty() -> selection.retain(emptySet())
            !command || selection.ids.isEmpty() -> return@onKeyEvent false
            event.key == Key.Enter -> selection.write(store, BulkAction.Complete)
            event.key == Key.Backspace || event.key == Key.Delete -> selection.deleting = true
            else -> return@onKeyEvent false
        }
        true
    }
