package com.memrynote.app.device.tasks

import androidx.test.ext.junit.runners.AndroidJUnit4
import com.memrynote.app.core.CoreExecutor
import com.memrynote.app.features.tasks.dates.TaskWhenCommit
import com.memrynote.app.features.tasks.dates.TaskWhenDraft
import com.memrynote.app.features.tasks.store.DueDateFilterSpec
import com.memrynote.app.features.tasks.store.ProjectForm
import com.memrynote.app.features.tasks.store.TaskDraft
import com.memrynote.app.features.tasks.store.TasksPrompt
import com.memrynote.app.features.tasks.store.TasksStore
import com.memrynote.app.features.tasks.store.TasksTab
import com.memrynote.app.features.tasks.store.TasksViewState
import com.memrynote.app.features.tasks.store.TasksViewStateStorage
import com.memrynote.app.features.tasks.store.activeSavedFilter
import com.memrynote.app.features.tasks.store.addCard
import com.memrynote.app.features.tasks.store.applyEdits
import com.memrynote.app.features.tasks.store.archiveProject
import com.memrynote.app.features.tasks.store.boardBuckets
import com.memrynote.app.features.tasks.store.cards
import com.memrynote.app.features.tasks.store.clearListFilters
import com.memrynote.app.features.tasks.store.columns
import com.memrynote.app.features.tasks.store.createTask
import com.memrynote.app.features.tasks.store.deleteFilter
import com.memrynote.app.features.tasks.store.deleteProject
import com.memrynote.app.features.tasks.store.editFilters
import com.memrynote.app.features.tasks.store.editProjectLinks
import com.memrynote.app.features.tasks.store.moveCard
import com.memrynote.app.features.tasks.store.openSavedFilterLink
import com.memrynote.app.features.tasks.store.reorderProjects
import com.memrynote.app.features.tasks.store.resolveProjectId
import com.memrynote.app.features.tasks.store.saveFilter
import com.memrynote.app.features.tasks.store.saveProject
import com.memrynote.app.features.tasks.store.seededWithRules
import com.memrynote.app.features.tasks.store.selectProject
import com.memrynote.app.features.tasks.store.selectTab
import com.memrynote.app.features.tasks.store.showBoard
import com.memrynote.app.features.tasks.store.stopRepeating
import com.memrynote.app.features.tasks.store.whenReading
import com.memrynote.app.testing.ScratchVault
import kotlinx.serialization.json.Json
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith

@RunWith(AndroidJUnit4::class)
class TasksWorkflowDeviceTest : TasksStoreFixture() {
    @Test
    fun boardMovesAndAddsResolveTheProjectAndItsOwnStatuses() = withStore { store, _, sync, _, _ ->
        val id = store.saveProject(null, ProjectForm.from(null).copy(name = "Orbit").draft(null))!!
        val statuses = store.project(id)!!.statuses.sortedBy { it.position }
        store.selectTab(TasksTab.TODAY)
        store.showBoard(true)
        assertEquals(TasksTab.ALL, store.view.value.tab)
        fun columns() = store.view.value.columns(store.data.value).associateBy { it.id }
        val task = store.createTask(TaskDraft(title = "Move"))!!
        store.updateLocal { it.copy(kanbanColumns = "project") }
        val orbit = columns().getValue("project-$id")
        store.moveCard(task, orbit, emptyMap())
        store.addCard("Added", orbit)
        assertEquals(listOf(id, id), store.data.value.ordered.map { it.projectId })
        store.updateLocal { it.copy(kanbanColumns = "status") }
        val progress = columns().getValue("in_progress")
        store.moveCard(task, progress, emptyMap())
        assertEquals(statuses[1].id, store.data.value.items.getValue(task).statusId)
        val writes = sync.requestCount
        store.moveCard(task, progress, emptyMap())
        store.addCard("Forbidden", columns().getValue("done"))
        assertEquals(writes, sync.requestCount)
        store.selectProject(id)
        assertEquals(statuses.map { it.id }, columns().keys.toList())
        store.addCard("Scoped", columns().getValue(statuses[1].id))
        val scoped = store.data.value.ordered.single { it.title == "Scoped" }
        assertEquals(id, scoped.projectId)
        assertEquals(statuses[1].id, scoped.statusId)
        val done = columns().getValue(statuses.last().id)
        assertFalse(done.acceptsAdd)
        store.moveCard(task, done, emptyMap())
        val lanes = store.view.value.cards(store.data.value, emptyMap(), store.today())
        assertTrue(lanes.getValue(done.id).single().isDone)
    }

    @Test
    fun priorityBoardPlacesCardsAndUndoesAMove() = withStore { store, _, _, _, _ ->
        store.updateLocal { it.copy(kanbanColumns = "priority") }
        val view = store.view.value
        val columns = view.columns(store.data.value)
        assertEquals(listOf("urgent", "high", "medium", "low", "none").map { "priority-$it" }, columns.map { it.id })
        store.addCard("Review", columns[1])
        fun lane(id: String) = view.cards(store.data.value, emptyMap(), store.today()).getValue(id).single()
        val task = lane("priority-high")
        assertEquals(3L, task.priority)
        store.moveCard(task.id, columns.first(), emptyMap())
        assertEquals(4L, lane("priority-urgent").priority)
        store.undo()
        assertEquals(task.id, lane("priority-high").id)
    }

    @Test
    fun dueBoardUsesCoreBucketsAndPreservesTimeUntilCleared() = withStore { store, _, _, _, _ ->
        store.updateLocal { it.copy(kanbanColumns = "dueDate") }
        val view = store.view.value
        val columns = view.columns(store.data.value).associateBy { it.id }
        val task = store.createTask(TaskDraft(title = "Timed", dueDate = "2026-01-13", dueTime = "13:15"))!!
        assertEquals("overdue", store.boardBuckets()[task])
        val dates = mapOf(
            "today" to "2026-01-14",
            "tomorrow" to "2026-01-15",
            "upcoming" to "2026-01-17",
            "later" to "2026-01-28",
            "noDueDate" to null
        )
        for ((bucket, date) in dates) {
            store.moveCard(task, columns.getValue("due-$bucket"), store.boardBuckets())
            val moved = store.data.value.items.getValue(task)
            assertEquals(bucket, date, moved.dueDate)
            assertEquals("13:15".takeIf { date != null }, moved.dueTime)
            val cards = view.cards(store.data.value, store.boardBuckets(), store.today())
            assertEquals(task, cards.getValue("due-$bucket").single().id)
        }
        store.addCard("Today", columns.getValue("due-today"))
        val added = store.data.value.ordered.single { it.title == "Today" }
        store.moveCard(added.id, columns.getValue("due-overdue"), store.boardBuckets())
        assertEquals(store.today(), store.data.value.items.getValue(added.id).dueDate)
    }

    @Test
    fun settingsSurviveASecondCoreHandleAndRefusedWrites() = withStore { store, core, _, _, _ ->
        val initial = core.taskSettings()
        assertEquals("manual", initial.defaultSortOrder)
        assertEquals("all", initial.defaultView)
        assertEquals(7L, initial.staleInboxDays)
        assertNull(initial.defaultProjectId)
        val id = store.saveProject(null, ProjectForm.from(null).copy(name = "Orbit").draft(null))!!
        store.run { it.setDefaultProject(id) }
        store.run { it.setDefaultSortOrder("priority") }
        store.run { it.setStaleInboxDays(30) }
        store.run { it.setNestedSubtasks(!initial.nestedSubtasks) }
        store.run { it.setDefaultView("next7") }
        val expected = initial.copy(
            defaultProjectId = id,
            defaultSortOrder = "priority",
            staleInboxDays = 30,
            nestedSubtasks = !initial.nestedSubtasks,
            defaultView = "next7"
        )
        assertEquals(expected, store.data.value.settings)
        assertEquals(id, store.resolveProjectId(null))
        assertNull(store.run { it.setStaleInboxDays(91) })
        assertNotNull(store.failure.value)
        assertEquals(expected, store.data.value.settings)
        scratch.vault.tasks(scratch.secureStore).use { reopened ->
            assertEquals(expected, reopened.taskSettings())
        }
        store.run { it.setDefaultProject(null) }
        assertNull(core.taskSettings().defaultProjectId)
        assertTrue(store.project(store.resolveProjectId(null))!!.isInbox)
    }

    @Test
    fun defaultTabOnlyAppliesToAFreshPageOnce() = withStore { store, core, sync, storage, _ ->
        core.setDefaultView("tomorrow")
        suspend fun open(state: TasksViewStateStorage?) = TasksStore.create(
            core = core,
            executor = CoreExecutor(),
            sync = sync,
            storage = state,
            vaultId = ScratchVault.VAULT_ID,
            scope = store.scope,
            mapping = ::testMapping
        ).also { it.load() }
        val fresh = open(null)
        assertEquals(TasksTab.TOMORROW, fresh.view.value.tab)
        fresh.selectTab(TasksTab.ALL)
        fresh.load()
        assertEquals(TasksTab.ALL, fresh.view.value.tab)
        storage.write(ScratchVault.VAULT_ID, TasksViewState())
        assertEquals(TasksTab.ALL, open(storage).view.value.tab)
    }

    @Test
    fun inclusiveDateChipsAndTheirSeededRulesSelectTheSameBoundaryTasks() = withStore { store, _, _, _, _ ->
        val tasks = (13..16).associateWith { day ->
            store.createTask(TaskDraft(title = "Day $day", dueDate = "2026-01-$day"))!!
        }
        val expected = setOf(tasks.getValue(14), tasks.getValue(15))
        for (suffix in listOf("", "T00:00:00.000Z")) {
            val range = DueDateFilterSpec("custom", "2026-01-14$suffix", "2026-01-15$suffix")
            store.editFilters { it.copy(dueDate = range, expression = null) }
            assertEquals(expected, store.data.value.result?.taskIds?.toSet())
            store.editFilters { it.seededWithRules() }
            assertEquals(expected, store.data.value.result?.taskIds?.toSet())
        }
    }

    @Test
    fun archiveClearsScopeAndKeepsHiddenProjectsOutOfTheBoardAndActiveOrder() = withStore { store, _, _, _, _ ->
        val inbox = store.data.value.projects.single { it.isInbox }
        val form = ProjectForm.from(null)
        val first = store.saveProject(null, form.copy(name = "First").draft(null))!!
        val second = store.saveProject(null, form.copy(name = "Second").draft(null))!!
        store.selectProject(first)
        store.archiveProject(requireNotNull(store.project(first)))
        assertNull(store.view.value.projectId)
        store.archiveProject(inbox)
        store.reorderProjects(listOf(second, inbox.id))
        val view = store.view.value.copy(kanbanColumns = "project")
        assertEquals(listOf("project-$second", "project-${inbox.id}"), view.columns(store.data.value).map { it.id })
        store.archiveProject(requireNotNull(store.project(first)))
        assertEquals(listOf(second, inbox.id, first), store.data.value.projects.map { it.id })
        val task = store.createTask(TaskDraft(title = "Remove", projectId = first))!!
        assertTrue(store.deleteProject(first, move = false))
        assertNull(store.project(first))
        assertNull(store.data.value.items[task])
    }

    @Test
    fun desktopLocationAndRulesSurviveApplyStarResaveAndDelete() = withStore { store, core, _, _, _ ->
        val note = scratch.vault.notesWriter(scratch.secureStore).use { it.create("Plan", "Work/Q1") }
        val work = store.createTask(TaskDraft(title = "Work", priority = 4, linkedNoteIds = listOf(note)))!!
        store.createTask(TaskDraft(title = "Other", priority = 4))
        store.createTask(TaskDraft(title = "Low", priority = 1, linkedNoteIds = listOf(note)))
        // Desktop frontendToDbConfig; newer rule fields must travel beside config, not inside it.
        val config = """{"filters":{"search":"","projectIds":[],"priorities":[],"tags":[],
            "dueDate":{"type":"any","customStart":null,"customEnd":null},"statusIds":[],
            "completion":"active","repeatType":"all","hasTime":"all","folderPaths":["Work"],"noteIds":[]},
            "sort":{"field":"priority","direction":"desc"},"starred":false}"""
        val rules = """{"match":"all","rules":[{"field":"priority","op":"any","values":["urgent"],"weight":2},
            {"field":"future","op":"is","values":[{"extra":true}]}],"label":"desktop"}"""
        val id = core.createSavedFilter("Desktop", config, rules)
        store.openSavedFilterLink(id)
        assertEquals(listOf(work), store.data.value.result?.taskIds)
        assertFalse(store.saveFilter("  ", null))
        assertTrue(store.saveFilter("Copy", null))
        val copy = store.activeSavedFilter()!!
        val expected = """{"filters":{"search":"","projectIds":[],"priorities":[],"tags":[],
            "dueDate":{"type":"any"},"statusIds":[],"completion":"active","repeatType":"all","hasTime":"all",
            "folderPaths":["Work"],"noteIds":[]},"sort":{"field":"priority","direction":"desc"},"starred":false}"""
        assertEquals(Json.parseToJsonElement(expected), Json.parseToJsonElement(copy.configJson))
        assertEquals(Json.parseToJsonElement(rules), Json.parseToJsonElement(copy.expressionJson!!))
        store.run { it.setSavedFilterStarred(copy.id, true) }
        assertTrue(store.activeSavedFilter()!!.starred)
        store.run { it.reorderSavedFilters(listOf(copy.id, id)) }
        assertEquals(listOf(copy.id, id), store.data.value.savedFilters.map { it.id })
        store.clearListFilters()
        store.openSavedFilterLink(copy.id)
        assertEquals(Json.parseToJsonElement(rules), store.view.value.filters.expression)
        assertEquals(listOf(work), store.data.value.result?.taskIds)
        store.deleteFilter(copy.id)
        assertNull(store.activeSavedFilter())
        assertFalse(store.view.value.filters.isActive)
        assertEquals(listOf(id), core.savedFilters().map { it.id })
    }

    @Test
    fun projectOverviewAndPinnedLinkAreIndependent() = withStore { store, core, _, _, _ ->
        val id = store.saveProject(null, ProjectForm.from(null).copy(name = "Orbit").draft(null))!!
        val note = scratch.vault.notesWriter(scratch.secureStore).use { it.create("Brief", null) }
        store.editProjectLinks("homeNoteId") { it.setProjectHomeNote(id, note) }
        store.editProjectLinks("links") { it.linkToProject(id, "note", note) }
        store.editProjectLinks("links") { it.setProjectLinkPinned(id, note, true) }
        assertTrue(core.projectLinks(id).single().pinned)
        store.editProjectLinks("links") { it.unlinkFromProject(id, "note", note) }
        assertTrue(core.projectLinks(id).isEmpty())
        assertEquals(note, store.project(id)?.homeNoteId)
        store.editProjectLinks("homeNoteId") { it.setProjectHomeNote(id, null) }
        assertNull(store.project(id)?.homeNoteId)
    }

    @Test
    fun naturalRepeatCanChangeForFutureOccurrencesThenStopOrDelete() = withStore { store, _, _, _, _ ->
        val reading = requireNotNull(store.whenReading("every thu 3pm"))
        assertEquals("weekly", reading.rule?.frequency)
        assertEquals("15:00", reading.time)
        val draft = TaskDraft(title = "Series", dueDate = reading.date, dueTime = reading.time, rule = reading.rule)
        val id = store.createTask(draft)!!
        val task = store.data.value.items.getValue(id)
        val original = TaskWhenDraft.from(task)
        TaskWhenCommit.write(store, task, original, original.copy(date = "2026-01-22"))
        val prompt = store.prompt.value as TasksPrompt.EditRepeating
        store.applyEdits(id, prompt.edits, onlyThis = false)
        val changed = store.data.value.items.getValue(id)
        assertTrue(changed.isRepeating)
        assertEquals("2026-01-22", changed.dueDate)
        store.stopRepeating(id, delete = false)
        assertFalse(store.data.value.items.getValue(id).isRepeating)
        val second = store.createTask(draft.copy(title = "Delete"))!!
        store.stopRepeating(second, delete = true)
        assertFalse(store.data.value.items.containsKey(second))
        assertTrue(store.data.value.items.containsKey(id))
    }
}
