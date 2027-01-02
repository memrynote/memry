package com.memrynote.app.features.tasks.store

import androidx.compose.runtime.saveable.Saver
import com.memrynote.app.R
import com.memrynote.core.ProjectDraft
import com.memrynote.core.ProjectItem
import com.memrynote.core.StatusDraft
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json

internal object ProjectIconValue {
    fun emoji(stored: String?): String? = stored?.takeIf {
        !it.startsWith("icon:") && !it.startsWith("custom:") && it.any { char -> char.code > Byte.MAX_VALUE }
    }

    fun saved(stored: String?, typed: String): String? =
        if (typed == emoji(stored).orEmpty()) stored else typed.ifEmpty { null }
}

@Serializable
internal data class StatusForm(val id: String?, val name: String, val color: String, val type: String)

@Serializable
internal data class ProjectForm(
    val name: String,
    val description: String,
    val color: String,
    val icon: String?,
    val statuses: List<StatusForm>
) {
    val error: Int?
        get() {
            val names = statuses.map { it.name.trim().lowercase() }
            return when {
                name.isBlank() -> R.string.tasks_project_name_required
                statuses.size < 2 -> R.string.tasks_project_min_statuses
                statuses.none { it.type == "todo" } -> R.string.tasks_project_needs_todo_status
                statuses.none { it.type == "done" } -> R.string.tasks_project_needs_done_status
                names.any { it.isEmpty() } -> R.string.tasks_project_status_name_required
                names.distinct().size != names.size -> R.string.tasks_project_status_names_unique
                else -> null
            }
        }

    fun blocker(status: StatusForm): Int? = when {
        statuses.size <= 2 -> R.string.tasks_project_min_statuses
        status.type == "todo" && statuses.count { it.type == "todo" } == 1 -> R.string.tasks_project_needs_todo_status
        status.type == "done" && statuses.count { it.type == "done" } == 1 -> R.string.tasks_project_needs_done_status
        else -> null
    }

    fun draft(initial: ProjectForm?): ProjectDraft = ProjectDraft(
        name = name.trim(),
        description = description.trim().ifEmpty { null },
        color = color,
        icon = icon,
        statuses = statuses.takeUnless { it == initial?.statuses }?.mapIndexed { index, row ->
            StatusDraft(row.id, row.name.trim(), row.color, row.type, index.toLong())
        }
    )

    companion object {
        val saver = Saver<ProjectForm, String>(
            save = { Json.encodeToString(it) },
            restore = { Json.decodeFromString(it) }
        )

        fun from(project: ProjectItem?): ProjectForm = ProjectForm(
            name = project?.name.orEmpty(),
            description = project?.description.orEmpty(),
            color = project?.color ?: "#6366f1",
            icon = if (project == null) "Folder" else project.icon,
            statuses = project?.statuses?.sortedBy { it.position }?.map {
                StatusForm(it.id, it.name, it.color, it.statusType)
            } ?: listOf(
                StatusForm(null, "To Do", "#6b7280", "todo"),
                StatusForm(null, "In Progress", "#F59E0B", "in_progress"),
                StatusForm(null, "Done", "#10b981", "done")
            )
        )
    }
}
