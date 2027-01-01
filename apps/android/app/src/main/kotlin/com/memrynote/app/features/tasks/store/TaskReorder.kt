package com.memrynote.app.features.tasks.store

import androidx.datastore.core.DataStore
import androidx.datastore.preferences.core.Preferences
import androidx.datastore.preferences.core.edit
import androidx.datastore.preferences.core.stringPreferencesKey
import com.memrynote.app.core.Log
import java.io.IOException
import kotlinx.coroutines.flow.first
import kotlinx.serialization.Serializable
import kotlinx.serialization.SerializationException

@Serializable
data class TaskListOrders(val orders: Map<String, List<String>> = emptyMap()) {
    fun ordered(ids: List<String>, section: String): List<String> {
        val saved = orders[section] ?: return ids
        val remaining = ids.toMutableSet()
        return saved.filter(remaining::remove) + remaining
    }

    companion object {
        suspend fun read(prefs: DataStore<Preferences>, vault: String): TaskListOrders = try {
            prefs.data.first()[stringPreferencesKey("task-orders.$vault")]?.let {
                TasksSpecJson.decodeFromString<TaskListOrders>(it)
            } ?: TaskListOrders()
        } catch (_: IOException) {
            Log.storage.notice("task orders unavailable")
            TaskListOrders()
        } catch (_: SerializationException) {
            Log.storage.notice("task orders unreadable")
            TaskListOrders()
        }

        suspend fun apply(
            prefs: DataStore<Preferences>,
            vault: String,
            section: String,
            ids: List<String>
        ): TaskListOrders {
            val key = stringPreferencesKey("task-orders.$vault")
            val saved = prefs.edit { values ->
                val current =
                    values[key]?.let { TasksSpecJson.decodeFromString<TaskListOrders>(it) } ?: TaskListOrders()
                values[key] = TasksSpecJson.encodeToString(TaskListOrders(current.orders + (section to ids)))
            }
            return TasksSpecJson.decodeFromString(saved[key].orEmpty())
        }
    }
}

enum class TaskDueBucket(val section: String, val phrase: String?) {
    TODAY("today", "today"),
    TOMORROW("tomorrow", "tomorrow"),
    UPCOMING("upcoming", "in 3 days"),
    LATER("later", "in 14 days"),
    CLEAR("noDueDate", null)
}

object TaskReorder {
    fun topLevelOrder(rows: List<TaskListRow>, from: Int, destination: Int, selection: Set<String>): List<String> {
        val roots = rows.filter { it.depth == 0 }.map { it.id }
        val source = rows.getOrNull(from)?.takeIf { it.depth == 0 } ?: return roots
        val moving = if (source.id in selection) selection else setOf(source.id)
        val index = rows.take(destination.coerceAtLeast(0)).count { it.depth == 0 && it.id !in moving }
        val (moved, rest) = roots.partition { it in moving }
        return rest.take(index) + moved + rest.drop(index)
    }
}

data class TaskListFlatItem(val section: TaskListSection, val row: TaskListRow?) {
    val key = if (row == null) "header:${section.id}" else "row:${section.id}:${row.id}"
}

sealed interface TaskListMove {
    data class Reorder(val section: TaskListSection, val from: Int, val destination: Int) : TaskListMove
    data class Reschedule(val bucket: TaskDueBucket, val label: com.memrynote.app.core.UiText, val id: String) :
        TaskListMove
    data object None : TaskListMove

    companion object {
        @Suppress("ReturnCount")
        fun resolve(items: List<TaskListFlatItem>, from: Int, drop: Int, sort: String): TaskListMove {
            val source = items.getOrNull(from)
            val target = items.getOrNull(drop)
            if (source?.row?.depth != 0 || target?.row?.depth != 0 || from == drop) return None
            val section = target.section
            if (source.section.id == section.id) {
                val destination = if (drop > from) drop + 1 else drop
                return Reorder(
                    section,
                    section.rows.indexOf(source.row),
                    items.take(destination).count { it.section.id == section.id && it.row != null }
                )
            }
            val bucket = TaskDueBucket.entries.firstOrNull { it.section == section.id }
            return if (sort == "dueDate" && bucket != null && section.title != null) {
                Reschedule(bucket, section.title, source.row.id)
            } else {
                None
            }
        }
    }
}
