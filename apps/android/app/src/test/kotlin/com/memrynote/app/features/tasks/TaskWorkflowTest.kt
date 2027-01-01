package com.memrynote.app.features.tasks

import com.memrynote.app.features.tasks.dates.RepeatDraft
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
import org.junit.Assert.assertNotNull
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
    fun projectDraftPreservesUneditedStatusesAndNonEmojiIcons() {
        val initial = ProjectForm.from(null).copy(name = "Name")
        for (icon in listOf("icon:Book", "custom:opaque", "Folder", null)) {
            val edited = initial.copy(name = " Renamed ", icon = ProjectIconValue.saved(icon, ""))
            val draft = edited.draft(initial)
            assertEquals("Renamed", draft.name)
            assertEquals(icon, draft.icon)
            assertNull(draft.statuses)
        }
        val todo = initial.statuses.first()
        assertNotNull(initial.blocker(todo))
        assertNull(initial.blocker(initial.statuses[1]))
        val duplicate = initial.copy(statuses = initial.statuses + todo.copy(name = " to do "))
        assertNotNull(duplicate.error)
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
