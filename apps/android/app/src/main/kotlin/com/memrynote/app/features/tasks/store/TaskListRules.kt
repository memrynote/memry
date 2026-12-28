package com.memrynote.app.features.tasks.store

import com.memrynote.app.R
import com.memrynote.app.core.UiText
import com.memrynote.core.TaskItem
import com.memrynote.core.TaskViewQuery
import com.memrynote.core.TaskViewResult
import java.time.ZonedDateTime

private const val MAX_PATH_ANCESTORS = 3
private const val FOLD_PATH_THRESHOLD = 2
private const val PRIORITY_URGENT = 4L
private const val PRIORITY_HIGH = 3L
private const val PRIORITY_MEDIUM = 2L
private const val PRIORITY_LOW = 1L

data class TaskListLayoutSection(
    val id: String,
    val kind: TaskListSection.Kind,
    val title: UiText?,
    val color: String?,
    val ids: List<String>
)

@Suppress("TooManyFunctions")
object TaskListRules {
    fun query(view: TasksViewState, now: ZonedDateTime, weekStartsOn: Int): TaskViewQuery = TaskViewQuery(
        tab = view.tab.rawValue,
        projectId = view.projectId,
        filtersJson = view.filters.toJson(),
        sortJson = view.sort.toJson(),
        now = TaskDates.localInstant(now),
        todayBounds = if (view.tab == TasksTab.TODAY) TaskDates.dayBounds(now) else null,
        weekStartsOn = weekStartsOn.toUInt()
    )

    fun isDateWindow(tab: TasksTab): Boolean =
        tab == TasksTab.TODAY || tab == TasksTab.TOMORROW || tab == TasksTab.NEXT7

    fun rowIds(ids: List<String>, tab: TasksTab, items: Map<String, TaskItem>): List<String> =
        if (isDateWindow(tab)) ids else ids.filter { items[it]?.parentId == null }

    fun leadingOverdue(ids: List<String>, tab: TasksTab, items: Map<String, TaskItem>, today: String): Int {
        if (tab != TasksTab.TODAY && tab != TasksTab.NEXT7) return 0
        return ids.takeWhile { id ->
            val task = items[id]
            val due = task?.dueDate
            due != null &&
                TaskDueLabel.make(date = due, time = task.dueTime, today = today, isDone = task.isDone)?.tone ==
                TaskDueLabel.Tone.OVERDUE
        }.size
    }

    @Suppress("LongMethod")
    fun sections(
        result: TaskViewResult,
        view: TasksViewState,
        items: Map<String, TaskItem>,
        today: String
    ): List<TaskListLayoutSection> {
        val topLevel = rowIds(result.taskIds, view.tab, items)
        val out = ArrayList<TaskListLayoutSection>()
        if (result.groups.isEmpty()) {
            val overdueCount = leadingOverdue(topLevel, view.tab, items, today)
            val overdue = topLevel.take(overdueCount)
            val rest = topLevel.drop(overdueCount)
            if (overdue.isNotEmpty()) {
                out.add(
                    TaskListLayoutSection(
                        id = "overdue",
                        kind = TaskListSection.Kind.OVERDUE,
                        title = UiText.Resource(R.string.tasks_group_overdue),
                        color = null,
                        ids = overdue
                    )
                )
            }
            if (rest.isNotEmpty()) {
                out.add(
                    TaskListLayoutSection(
                        id = "flat",
                        kind = TaskListSection.Kind.FLAT,
                        title = if (overdue.isEmpty()) null else tabTitle(view.tab),
                        color = null,
                        ids = rest
                    )
                )
            }
        } else {
            val visible = topLevel.toHashSet()
            val filled = result.groups.filter { group -> group.taskIds.any { it in visible } }
            for (group in result.groups) {
                val restatesView =
                    filled.size == 1 && filled.first().key == group.key && group.key == view.tab.rawValue
                val title =
                    if (restatesView) {
                        null
                    } else {
                        group.labelKey?.let(::groupLabel) ?: UiText.Literal(group.name ?: group.key)
                    }
                out.add(
                    TaskListLayoutSection(
                        id = group.key,
                        kind = TaskListSection.Kind.GROUP,
                        title = title,
                        color = group.color,
                        ids = group.taskIds.filter { it in visible }
                    )
                )
            }
        }
        if (view.showsCompleted) {
            val done = rowIds(result.doneIds, view.tab, items)
            if (done.isNotEmpty()) {
                out.add(
                    TaskListLayoutSection(
                        id = "done",
                        kind = TaskListSection.Kind.DONE,
                        title = UiText.Resource(R.string.tasks_group_completed),
                        color = null,
                        ids = done
                    )
                )
            }
        }
        return out
    }

    fun path(task: TaskItem, items: Map<String, TaskItem>, projectName: String?): List<String>? {
        val titles = ArrayList<String>(MAX_PATH_ANCESTORS)
        val seen = HashSet<String>().apply { add(task.id) }
        var parentId = task.parentId
        while (titles.size < MAX_PATH_ANCESTORS && parentId != null && seen.add(parentId)) {
            titles.add(0, items[parentId]?.title.orEmpty())
            parentId = items[parentId]?.parentId
        }
        if (titles.isEmpty()) return null
        val project = projectName.orEmpty()
        return if (titles.size > FOLD_PATH_THRESHOLD) {
            listOf(project, "\u2026", titles.last())
        } else {
            listOf(project) + titles
        }
    }

    fun tabTitle(tab: TasksTab): UiText = when (tab) {
        TasksTab.ALL -> UiText.Resource(R.string.tasks_tab_all)
        TasksTab.TODAY -> UiText.Resource(R.string.tasks_tab_today)
        TasksTab.TOMORROW -> UiText.Resource(R.string.tasks_tab_tomorrow)
        TasksTab.NEXT7 -> UiText.Resource(R.string.tasks_tab_next7)
        TasksTab.ARCHIVED -> UiText.Resource(R.string.tasks_tab_archived)
    }

    fun priorityLabel(value: Long): UiText = when (value) {
        PRIORITY_URGENT -> UiText.Resource(R.string.tasks_priority_urgent)
        PRIORITY_HIGH -> UiText.Resource(R.string.tasks_priority_high)
        PRIORITY_MEDIUM -> UiText.Resource(R.string.tasks_priority_medium)
        PRIORITY_LOW -> UiText.Resource(R.string.tasks_priority_low)
        else -> UiText.Resource(R.string.tasks_priority_none)
    }

    fun statusTypeLabel(type: String?): UiText = when (type) {
        "done" -> UiText.Resource(R.string.tasks_status_done)
        "in_progress" -> UiText.Resource(R.string.tasks_status_in_progress)
        else -> UiText.Resource(R.string.tasks_status_todo)
    }

    fun sortFieldLabel(field: String): UiText = when (field) {
        "dueDate" -> UiText.Resource(R.string.tasks_sort_field_due_date)
        "priority" -> UiText.Resource(R.string.tasks_sort_field_priority)
        "status" -> UiText.Resource(R.string.tasks_sort_field_status)
        "createdAt" -> UiText.Resource(R.string.tasks_sort_field_created_at)
        "title" -> UiText.Resource(R.string.tasks_sort_field_title)
        "project" -> UiText.Resource(R.string.tasks_sort_field_project)
        "completedAt" -> UiText.Resource(R.string.tasks_sort_field_completed_at)
        "folder" -> UiText.Resource(R.string.tasks_sort_field_folder)
        "note" -> UiText.Resource(R.string.tasks_sort_field_note)
        else -> UiText.Literal(field)
    }

    @Suppress("CyclomaticComplexMethod")
    fun groupLabel(key: String): UiText = when (key) {
        "dueDate.overdue" -> UiText.Resource(R.string.tasks_group_overdue)
        "dueDate.today", "createdAt.today" -> UiText.Resource(R.string.tasks_tab_today)
        "dueDate.tomorrow" -> UiText.Resource(R.string.tasks_tab_tomorrow)
        "dueDate.upcoming", "createdAt.thisWeek" -> UiText.Resource(R.string.tasks_group_this_week)
        "dueDate.later" -> UiText.Resource(R.string.tasks_group_later)
        "dueDate.noDueDate" -> UiText.Resource(R.string.tasks_group_no_due_date)
        "priority.urgent" -> UiText.Resource(R.string.tasks_priority_urgent)
        "priority.high" -> UiText.Resource(R.string.tasks_priority_high)
        "priority.medium" -> UiText.Resource(R.string.tasks_priority_medium)
        "priority.low" -> UiText.Resource(R.string.tasks_priority_low)
        "priority.none" -> UiText.Resource(R.string.tasks_priority_none)
        "project.none" -> UiText.Resource(R.string.tasks_group_no_project)
        "createdAt.yesterday" -> UiText.Resource(R.string.tasks_group_yesterday)
        "createdAt.earlier" -> UiText.Resource(R.string.tasks_group_earlier)
        "status.todo" -> UiText.Resource(R.string.tasks_status_todo)
        "status.in_progress" -> UiText.Resource(R.string.tasks_status_in_progress)
        "status.done" -> UiText.Resource(R.string.tasks_status_done)
        "status.uncategorized" -> UiText.Resource(R.string.tasks_group_uncategorized)
        "folder.vaultRoot" -> UiText.Resource(R.string.tasks_group_vault_root)
        "note.none" -> UiText.Resource(R.string.tasks_group_no_note)
        else -> UiText.Literal(key)
    }

    fun repeatSummary(frequency: String, interval: Long): UiText {
        val count = interval.toInt()
        if (interval <= 1L) {
            return when (frequency) {
                "daily" -> UiText.Resource(R.string.tasks_detail_repeat_daily)
                "weekly" -> UiText.Resource(R.string.tasks_detail_repeat_weekly)
                "monthly" -> UiText.Resource(R.string.tasks_detail_repeat_monthly)
                "yearly" -> UiText.Resource(R.string.tasks_detail_repeat_yearly)
                else -> UiText.Literal(frequency)
            }
        }
        return when (frequency) {
            "daily" -> UiText.Plural(R.plurals.tasks_detail_repeat_every_days, count, count)
            "weekly" -> UiText.Plural(R.plurals.tasks_detail_repeat_every_weeks, count, count)
            "monthly" -> UiText.Plural(R.plurals.tasks_detail_repeat_every_months, count, count)
            "yearly" -> UiText.Plural(R.plurals.tasks_detail_repeat_every_years, count, count)
            else -> UiText.Resource(R.string.tasks_detail_repeat_every_other, count, frequency)
        }
    }
}
