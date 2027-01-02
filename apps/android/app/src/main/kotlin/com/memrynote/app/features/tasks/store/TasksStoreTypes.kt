package com.memrynote.app.features.tasks.store

import androidx.datastore.core.DataStore
import androidx.datastore.preferences.core.Preferences
import androidx.datastore.preferences.core.edit
import androidx.datastore.preferences.core.stringPreferencesKey
import com.memrynote.app.core.Log
import com.memrynote.core.ProjectItem
import com.memrynote.core.SavedFilterItem
import com.memrynote.core.TaskItem
import com.memrynote.core.TaskSettingsItem
import com.memrynote.core.TaskTreeEntry
import com.memrynote.core.TaskViewResult
import java.io.IOException
import kotlinx.coroutines.flow.first

sealed interface TasksPrompt {
    data class StopRepeating(val taskId: String) : TasksPrompt

    data class EditRepeating(val taskId: String, val edits: List<RepeatingEdit>) : TasksPrompt

    data class CompleteParent(val taskId: String) : TasksPrompt

    data class AllSubtasksDone(val parentId: String) : TasksPrompt

    data class DeleteParent(val taskId: String) : TasksPrompt

    data class Duplicate(val taskId: String) : TasksPrompt

    data class PickParent(val taskId: String) : TasksPrompt
}

data class TasksData(
    val items: Map<String, TaskItem> = emptyMap(),
    val ordered: List<TaskItem> = emptyList(),
    val projects: List<ProjectItem> = emptyList(),
    val projectsById: Map<String, ProjectItem> = emptyMap(),
    val savedFilters: List<SavedFilterItem> = emptyList(),
    val activeSavedFilterId: String? = null,
    val settings: TaskSettingsItem? = null,
    val result: TaskViewResult? = null,
    val tree: Map<String, TaskTreeEntry> = emptyMap(),
    val version: Long = 0L
)

internal fun com.memrynote.core.TasksPageSnapshot.toTasksData(version: Long, activeFilterId: String?) = TasksData(
    items = tasks.associateBy { it.id },
    ordered = tasks,
    projects = projects,
    projectsById = projects.associateBy { it.id },
    savedFilters = savedFilters,
    activeSavedFilterId = activeFilterId?.takeIf { id -> savedFilters.any { it.id == id } },
    settings = settings,
    result = view,
    tree = tree.associateBy { it.id },
    version = version
)

class DataStoreTasksViewStateStorage(private val prefs: DataStore<Preferences>, private val log: Log = Log.storage) :
    TasksViewStateStorage {
    override suspend fun read(vaultId: String): TasksViewState? {
        val key = stringPreferencesKey(TasksViewState.key(vaultId))
        val raw =
            try {
                prefs.data.first()[key]
            } catch (_: IOException) {
                log.notice("tasks view state unreadable")
                null
            }
        return raw?.let(TasksViewState::decode)
    }

    override suspend fun write(vaultId: String, state: TasksViewState) {
        val key = stringPreferencesKey(TasksViewState.key(vaultId))
        val encoded = state.toJson()
        try {
            prefs.edit { it[key] = encoded }
        } catch (_: IOException) {
            log.notice("tasks view state not saved")
        }
    }
}
