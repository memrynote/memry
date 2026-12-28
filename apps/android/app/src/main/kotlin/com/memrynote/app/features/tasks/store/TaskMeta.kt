package com.memrynote.app.features.tasks.store

import com.memrynote.app.core.UiText
import com.memrynote.core.ProjectItem
import com.memrynote.core.RepeatRule

object TaskRepeatProgress {
    fun text(rule: RepeatRule?): String? {
        val total = rule?.takeIf { it.endType == "count" }?.endCount
        return if (total != null && total > 0L) "${rule.completedCount + 1}/$total" else null
    }
}

data class TaskMeta(val items: List<Item>) {
    sealed interface Item {
        val key: String

        data class Due(val label: TaskDueLabel, val omittingDay: Boolean) : Item {
            override val key: String = "due"
        }

        data class Repeats(val progress: String?) : Item {
            override val key: String = "repeats"
        }

        data class Subtasks(val done: Int, val total: Int) : Item {
            override val key: String = "subtasks"
        }

        data class Notes(val count: Int) : Item {
            override val key: String = "notes"
        }

        data class Project(val name: String, val color: String?) : Item {
            override val key: String = "project"
        }
    }

    data class Context(
        val omitsDay: Boolean = false,
        val showsProject: Boolean = true,
        val omitsSubtasks: Boolean = false
    )

    val isEmpty: Boolean
        get() = items.isEmpty()

    companion object {
        @Suppress("LongParameterList")
        fun make(
            due: TaskDueLabel?,
            rule: RepeatRule?,
            isRepeating: Boolean,
            subtasksDone: Int,
            subtasksTotal: Int,
            notes: Int,
            project: ProjectItem?,
            context: Context
        ): TaskMeta {
            val out = ArrayList<Item>(MAX_META_ITEMS)
            if (due != null) {
                val omitDay = context.omitsDay && due.tone != TaskDueLabel.Tone.OVERDUE
                if (!omitDay || due.time != null) {
                    out.add(Item.Due(label = due, omittingDay = omitDay))
                }
            }
            if (rule != null || isRepeating) {
                out.add(Item.Repeats(progress = TaskRepeatProgress.text(rule)))
            }
            if (subtasksTotal > 0 && !context.omitsSubtasks) {
                out.add(Item.Subtasks(done = subtasksDone, total = subtasksTotal))
            }
            if (notes > 0) {
                out.add(Item.Notes(count = notes))
            }
            if (context.showsProject && project != null && !project.isInbox) {
                out.add(Item.Project(name = project.name, color = project.color))
            }
            return TaskMeta(out)
        }

        private const val MAX_META_ITEMS = 5
    }
}

data class TaskListRow(val id: String, val depth: Int)

data class TaskListSection(
    val id: String,
    val kind: Kind,
    val title: UiText?,
    val color: String?,
    val count: Int,
    val isCollapsed: Boolean,
    val rows: List<TaskListRow>
) {
    enum class Kind {
        FLAT,
        GROUP,
        OVERDUE,
        DONE
    }
}

sealed interface TaskListEmptyState {
    data object Filtered : TaskListEmptyState

    data object All : TaskListEmptyState

    data class Project(val name: String) : TaskListEmptyState

    data object Today : TaskListEmptyState

    data object Tomorrow : TaskListEmptyState

    data object Next7 : TaskListEmptyState

    data object Archived : TaskListEmptyState
}

data class TaskListEmptyNext(val tab: TasksTab, val count: Int)
