package com.memrynote.app.features.tasks.store

import kotlinx.serialization.ExperimentalSerializationApi
import kotlinx.serialization.SerialName
import kotlinx.serialization.Serializable
import kotlinx.serialization.SerializationException
import kotlinx.serialization.encodeToString
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonElement

@OptIn(ExperimentalSerializationApi::class)
val TasksSpecJson: Json =
    Json {
        ignoreUnknownKeys = true
        encodeDefaults = true
        explicitNulls = false
    }

@Serializable
enum class TasksTab(val rawValue: String) {
    @SerialName("all")
    ALL("all"),

    @SerialName("today")
    TODAY("today"),

    @SerialName("tomorrow")
    TOMORROW("tomorrow"),

    @SerialName("next7")
    NEXT7("next7"),

    @SerialName("archived")
    ARCHIVED("archived");

    companion object {
        fun fromRaw(raw: String): TasksTab? = entries.firstOrNull { it.rawValue == raw }
    }
}

@Serializable
enum class TasksViewMode(val rawValue: String) {
    @SerialName("list")
    LIST("list"),

    @SerialName("kanban")
    KANBAN("kanban")
}

@Serializable
data class DueDateFilterSpec(val type: String = "any", val customStart: String? = null, val customEnd: String? = null)

@Serializable
data class TaskFilterSpec(
    val search: String = "",
    val projectIds: List<String> = emptyList(),
    val priorities: List<String> = emptyList(),
    val tags: List<String> = emptyList(),
    val dueDate: DueDateFilterSpec = DueDateFilterSpec(),
    val statusIds: List<String> = emptyList(),
    val completion: String = "active",
    val repeatType: String = "all",
    val hasTime: String = "all",
    val folderPaths: List<String> = emptyList(),
    val noteIds: List<String> = emptyList(),
    val expression: JsonElement? = null
) {
    val hasLocation: Boolean
        get() = folderPaths.isNotEmpty() || noteIds.isNotEmpty()

    val activeCount: Int
        get() {
            var count = 0
            if (search.isNotEmpty()) count += 1
            if (projectIds.isNotEmpty()) count += 1
            if (priorities.isNotEmpty()) count += 1
            if (tags.isNotEmpty()) count += 1
            if (dueDate.type != "any") count += 1
            if (statusIds.isNotEmpty()) count += 1
            if (completion != "active") count += 1
            if (repeatType != "all") count += 1
            if (hasTime != "all") count += 1
            if (hasLocation) count += 1
            if (expression != null) count += 1
            return count
        }

    val isActive: Boolean
        get() = activeCount > 0

    fun toJson(): String = TasksSpecJson.encodeToString(this)
}

@Serializable
data class TaskSortSpec(val field: String = "dueDate", val direction: String = "asc") {
    fun toJson(): String = TasksSpecJson.encodeToString(this)
}

@Serializable
data class SavedFilterConfig(
    val filters: TaskFilterSpec = TaskFilterSpec(),
    val sort: TaskSortSpec? = null,
    val starred: Boolean? = null
) {
    fun toJson(): String = TasksSpecJson.encodeToString(this)

    companion object {
        @Suppress("SwallowedException")
        fun decode(json: String): SavedFilterConfig = try {
            TasksSpecJson.decodeFromString<SavedFilterConfig>(json)
        } catch (_: SerializationException) {
            SavedFilterConfig()
        } catch (_: IllegalArgumentException) {
            SavedFilterConfig()
        }
    }
}

@Serializable
data class TasksViewState(
    val tab: TasksTab = TasksTab.ALL,
    val viewMode: TasksViewMode = TasksViewMode.LIST,
    val projectId: String? = null,
    val filters: TaskFilterSpec = TaskFilterSpec(),
    val sort: TaskSortSpec = TaskSortSpec(),
    val collapsedGroups: Set<String> = DEFAULT_COLLAPSED_GROUPS,
    val kanbanColumns: String = "status",
    val hidesCompleted: Boolean? = null
) {
    val isArchivedScope: Boolean
        get() = tab == TasksTab.ARCHIVED || filters.completion == "archived"

    val showsCompleted: Boolean
        get() = hidesCompleted != true

    fun toJson(): String = TasksSpecJson.encodeToString(this)

    companion object {
        val DEFAULT_COLLAPSED_GROUPS: Set<String> = setOf("done", "completed")

        fun key(vaultId: String): String = "tasks-view-state.$vaultId"

        @Suppress("SwallowedException")
        fun decode(json: String): TasksViewState? = try {
            TasksSpecJson.decodeFromString<TasksViewState>(json)
        } catch (_: SerializationException) {
            null
        } catch (_: IllegalArgumentException) {
            null
        }
    }
}

internal fun openingTab(state: TasksViewState, defaultView: String): TasksTab? = TasksTab.fromRaw(defaultView)?.takeIf {
    state == TasksViewState() && it != TasksTab.ARCHIVED && it != state.tab
}

object TaskFilterOptions {
    val groupFields: List<String> =
        listOf("priority", "status", "dueDate", "createdAt", "title", "project", "folder", "note")
}
