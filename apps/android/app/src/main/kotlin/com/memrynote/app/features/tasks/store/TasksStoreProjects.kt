@file:Suppress("MatchingDeclarationName")

package com.memrynote.app.features.tasks.store

import com.memrynote.app.R
import com.memrynote.app.core.UiText
import com.memrynote.core.ProjectDraft
import com.memrynote.core.ProjectItem
import com.memrynote.core.TasksInterface

interface ProjectEventLinks {
    suspend fun title(eventId: String): String?

    fun open(eventId: String)
}

suspend fun TasksStore.saveProject(id: String?, draft: ProjectDraft): String? {
    val saved = run {
        if (id == null) {
            it.createProject(draft)
        } else {
            it.updateProject(id, draft)
            id
        }
    } ?: return null
    if (id == null) {
        telemetry?.projectCreated()
        showPlainToast(UiText.Resource(R.string.tasks_project_project_created))
    } else {
        telemetry?.projectUpdated(
            buildSet {
                add("name")
                if (draft.color != null) add("color")
                if (draft.icon != null) add("icon")
                if (draft.description != null) add("description")
                if (draft.statuses != null) add("statuses")
            }
        )
        showPlainToast(UiText.Resource(R.string.tasks_project_project_updated))
    }
    return saved
}

suspend fun TasksStore.archiveProject(project: ProjectItem) {
    if (project.isInbox) return
    val archive = project.archivedAt == null
    run { it.setProjectArchived(project.id, archive) } ?: return
    if (archive) {
        telemetry?.projectArchived()
        if (view.value.projectId == project.id) selectProject(null)
    } else {
        telemetry?.projectUpdated(setOf("archivedAt"))
    }
    val label = if (archive) R.string.tasks_project_project_archived else R.string.tasks_project_project_unarchived
    showPlainToast(UiText.Resource(label))
}

@Suppress("ReturnCount")
suspend fun TasksStore.deleteProject(id: String, move: Boolean): Boolean {
    if (project(id)?.isInbox != false) return false
    run { it.deleteProject(id, move) } ?: return false
    if (view.value.projectId == id) selectProject(null)
    telemetry?.projectDeleted()
    showPlainToast(UiText.Resource(R.string.tasks_project_project_deleted))
    return true
}

suspend fun TasksStore.reorderProjects(activeIds: List<String>) {
    val ids = activeIds + data.value.projects.filter { it.archivedAt != null }.map { it.id }
    run { it.reorderProjects(ids) } ?: return
    repeat(ids.size) { telemetry?.projectUpdated(setOf("position")) }
}

suspend fun TasksStore.editProjectLinks(field: String, write: (TasksInterface) -> Unit): Boolean {
    run(write) ?: return false
    telemetry?.projectUpdated(setOf(field))
    return true
}
