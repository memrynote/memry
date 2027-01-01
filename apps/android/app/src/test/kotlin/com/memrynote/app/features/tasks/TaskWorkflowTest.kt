package com.memrynote.app.features.tasks

import com.memrynote.app.R
import com.memrynote.app.features.tasks.dates.RepeatDraft
import com.memrynote.app.features.tasks.dates.matchesPreset
import com.memrynote.app.features.tasks.dates.repeatPresets
import com.memrynote.app.features.tasks.detail.descriptionDelta
import com.memrynote.app.features.tasks.store.ProjectForm
import com.memrynote.app.features.tasks.store.ProjectIconValue
import com.memrynote.app.features.tasks.store.TasksData
import com.memrynote.app.features.tasks.store.TasksViewState
import com.memrynote.app.features.tasks.store.columns
import java.time.LocalDate
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class TaskWorkflowTest {
    @Test
    fun fourthSundayCanAlsoBeLastAndChangingFrequencyDropsIrrelevantFields() {
        val day = LocalDate.of(2027, 2, 28)
        val presets = repeatPresets(day)
        val last = presets.single { it.monthlyType == "weekPattern" }
        assertEquals(5L, last.weekOfMonth)
        assertEquals(0L, last.dayOfWeekForMonth)
        val weekly = RepeatDraft.from(day, last).copy(frequency = "weekly").toggle(0).rule()
        assertEquals(listOf(0L), weekly.daysOfWeek)
        assertNull(weekly.monthlyType)
        assertNull(weekly.weekOfMonth)
        assertNull(weekly.dayOfWeekForMonth)
        assertEquals(listOf(1L, 2L, 3L, 4L, 5L), presets.single { it.daysOfWeek.orEmpty().size > 1 }.daysOfWeek)
    }

    @Test
    fun presetsUseTheAnchorAndCustomEditsKeepProgressButNotInactiveEndFields() {
        val anchor = LocalDate.of(2026, 1, 14)
        val presets = repeatPresets(anchor)
        assertEquals(
            listOf("daily", "weekly", "weekly", "weekly", "monthly", "monthly", "yearly"),
            presets.map { it.frequency }
        )
        assertEquals(listOf(3L), presets[2].daysOfWeek)
        assertEquals(presets[2].copy(interval = 2), presets[3])
        assertEquals(14L, presets[4].dayOfMonth)
        assertEquals(2L, presets[5].weekOfMonth)
        assertEquals(3L, presets[5].dayOfWeekForMonth)
        val stored = presets[2].copy(completedCount = 3, createdAt = "2026-01-01")
        assertTrue(stored.matchesPreset(presets[2]))
        val draft = RepeatDraft.from(anchor, stored)
        assertEquals(stored, draft.toggle(3).rule())
        val counted = draft.toggle(1).copy(end = "count", count = 5, endDate = "2026-02-01")
        assertEquals(stored.copy(daysOfWeek = listOf(1, 3), endType = "count", endCount = 5), counted.rule())
        assertNull(counted.copy(end = "date").rule().endCount)
        assertNull(counted.copy(end = "never").rule().endDate)
    }

    @Test
    fun projectValidationAndRemovalBlockersProtectRequiredWorkflowStages() {
        val form = ProjectForm.from(null).copy(name = "Orbit")
        val (todo, progress, done) = form.statuses
        assertNull(form.error)
        assertEquals(R.string.tasks_project_name_required, form.copy(name = "  ").error)
        val cases = listOf(
            listOf(todo) to R.string.tasks_project_min_statuses,
            listOf(progress, done) to R.string.tasks_project_needs_todo_status,
            listOf(todo, progress) to R.string.tasks_project_needs_done_status,
            listOf(todo, done.copy(name = " ")) to R.string.tasks_project_status_name_required,
            listOf(todo, done.copy(name = " to DO ")) to R.string.tasks_project_status_names_unique
        )
        for ((rows, error) in cases) assertEquals(error, form.copy(statuses = rows).error)
        val minimal = form.copy(statuses = listOf(todo, done))
        for (row in minimal.statuses) assertEquals(R.string.tasks_project_min_statuses, minimal.blocker(row))
        assertEquals(R.string.tasks_project_needs_todo_status, form.blocker(todo))
        assertEquals(R.string.tasks_project_needs_done_status, form.blocker(done))
        assertNull(form.blocker(progress))
        for (row in minimal.statuses) {
            val extra = form.copy(statuses = form.statuses + row.copy(name = "Extra"))
            assertNull(extra.blocker(row))
        }
    }

    @Test
    fun projectDraftPreservesUneditedStatusesAndNonEmojiIcons() {
        val initial = ProjectForm.from(null).copy(name = "Name")
        for (icon in listOf("icon:Book", "custom:opaque", "Folder", null)) {
            val edited = initial.copy(name = " Renamed ", icon = ProjectIconValue.saved(icon, ""))
            val draft = edited.draft(initial)
            assertEquals("Renamed", draft.name)
            assertEquals(icon, draft.icon)
            assertNull(draft.statuses)
        }
        val family = "👨‍👩‍👧‍👦"
        assertEquals(family, ProjectIconValue.emoji(family))
        assertEquals(family, ProjectIconValue.saved("icon:Book", family))
        assertNull(ProjectIconValue.saved(family, ""))
        val reordered = initial.copy(statuses = initial.statuses.reversed()).draft(initial)
        assertEquals("done", reordered.statuses?.first()?.statusType)
        assertEquals(0L, reordered.statuses?.first()?.order)
    }

    @Test
    fun missingProjectUsesCanonicalColumnsAndOverdueCannotClearADate() {
        val view = TasksViewState(projectId = "deleted")
        val status = view.columns(TasksData())
        assertEquals(listOf("todo", "in_progress", "done"), status.map { it.id })
        assertTrue(status.last().acceptsMove)
        assertFalse(status.last().acceptsAdd)
        val due = view.copy(kanbanColumns = "dueDate").columns(TasksData())
        assertEquals(
            listOf("overdue", "today", "tomorrow", "upcoming", "later", "noDueDate").map { "due-$it" },
            due.map { it.id }
        )
        assertTrue(due.drop(1).all { it.acceptsMove && it.acceptsAdd })
        assertEquals(status, view.copy(kanbanColumns = "future").columns(TasksData()))
        val overdue = due.single { it.id == "due-overdue" }
        assertFalse(overdue.acceptsMove)
        assertFalse(overdue.acceptsAdd)
        assertTrue(due.single { it.id == "due-noDueDate" }.acceptsMove)
    }

    @Test
    fun descriptionHistoryUsesOnlyTheSignedDelta() {
        assertEquals(-18, descriptionDelta("""{"delta":-18,"other":"redacted"}"""))
        assertEquals(0, descriptionDelta("older note body"))
    }
}
