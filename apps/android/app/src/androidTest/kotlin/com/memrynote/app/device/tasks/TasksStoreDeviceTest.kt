package com.memrynote.app.device.tasks

import androidx.test.ext.junit.runners.AndroidJUnit4
import com.memrynote.app.core.CoreExecutor
import com.memrynote.app.core.ErrorMapping
import com.memrynote.app.core.ErrorStrings
import com.memrynote.app.core.Log
import com.memrynote.app.core.UserFacingError
import com.memrynote.app.features.tasks.composer.TaskComposerDraft
import com.memrynote.app.features.tasks.composer.TaskComposerRequest
import com.memrynote.app.features.tasks.composer.TaskComposerValues
import com.memrynote.app.features.tasks.composer.createComposedTask
import com.memrynote.app.features.tasks.dates.TaskWhenCommit
import com.memrynote.app.features.tasks.dates.TaskWhenDraft
import com.memrynote.app.features.tasks.dates.repeatPresets
import com.memrynote.app.features.tasks.store.ProjectForm
import com.memrynote.app.features.tasks.store.QuickAddPicks
import com.memrynote.app.features.tasks.store.TaskDraft
import com.memrynote.app.features.tasks.store.TaskListSection
import com.memrynote.app.features.tasks.store.TaskRescheduleOption
import com.memrynote.app.features.tasks.store.TasksPrompt
import com.memrynote.app.features.tasks.store.TasksStore
import com.memrynote.app.features.tasks.store.TasksSync
import com.memrynote.app.features.tasks.store.TasksTab
import com.memrynote.app.features.tasks.store.TasksViewState
import com.memrynote.app.features.tasks.store.TasksViewStateStorage
import com.memrynote.app.features.tasks.store.activeSavedFilter
import com.memrynote.app.features.tasks.store.addSubtask
import com.memrynote.app.features.tasks.store.applyEdits
import com.memrynote.app.features.tasks.store.cards
import com.memrynote.app.features.tasks.store.completeAllSubtasks
import com.memrynote.app.features.tasks.store.completeParent
import com.memrynote.app.features.tasks.store.completeParentAfterSubtasks
import com.memrynote.app.features.tasks.store.createTask
import com.memrynote.app.features.tasks.store.deleteAllSubtasks
import com.memrynote.app.features.tasks.store.deleteParent
import com.memrynote.app.features.tasks.store.deleteProject
import com.memrynote.app.features.tasks.store.detailAddRelated
import com.memrynote.app.features.tasks.store.detailAddTag
import com.memrynote.app.features.tasks.store.detailLinkedItems
import com.memrynote.app.features.tasks.store.detailRemoveRelated
import com.memrynote.app.features.tasks.store.detailRemoveTag
import com.memrynote.app.features.tasks.store.detailRename
import com.memrynote.app.features.tasks.store.detailSearchRelated
import com.memrynote.app.features.tasks.store.detailSetDescription
import com.memrynote.app.features.tasks.store.detailSetDue
import com.memrynote.app.features.tasks.store.detailSetPriority
import com.memrynote.app.features.tasks.store.editFilters
import com.memrynote.app.features.tasks.store.ensureTaskLoaded
import com.memrynote.app.features.tasks.store.indent
import com.memrynote.app.features.tasks.store.listCounts
import com.memrynote.app.features.tasks.store.listSections
import com.memrynote.app.features.tasks.store.listSubtitleParts
import com.memrynote.app.features.tasks.store.makeSubtask
import com.memrynote.app.features.tasks.store.moveUnder
import com.memrynote.app.features.tasks.store.moveUnderPlaces
import com.memrynote.app.features.tasks.store.openProjectScopeLink
import com.memrynote.app.features.tasks.store.openSavedFilterLink
import com.memrynote.app.features.tasks.store.openTabLink
import com.memrynote.app.features.tasks.store.outdent
import com.memrynote.app.features.tasks.store.parseQuickAdd
import com.memrynote.app.features.tasks.store.promoteToTask
import com.memrynote.app.features.tasks.store.reorderSubtasks
import com.memrynote.app.features.tasks.store.requestComplete
import com.memrynote.app.features.tasks.store.requestDelete
import com.memrynote.app.features.tasks.store.resolveProjectId
import com.memrynote.app.features.tasks.store.rowReschedule
import com.memrynote.app.features.tasks.store.saveFilter
import com.memrynote.app.features.tasks.store.saveProject
import com.memrynote.app.features.tasks.store.selectTab
import com.memrynote.app.features.tasks.store.setDueForAllSubtasks
import com.memrynote.app.features.tasks.store.setPriorityForAllSubtasks
import com.memrynote.app.features.tasks.store.setShowsCompleted
import com.memrynote.app.features.tasks.store.subtasks
import com.memrynote.app.features.tasks.store.toggleSavedFilter
import com.memrynote.app.testing.ScratchVault
import com.memrynote.core.ProjectDraft
import com.memrynote.core.Tasks
import com.memrynote.core.TasksInterface
import java.time.ZoneId
import java.time.ZoneOffset
import java.time.ZonedDateTime
import java.util.Locale
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.async
import kotlinx.coroutines.cancel
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.SharedFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.Json
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith

@RunWith(AndroidJUnit4::class)
class TasksStoreDeviceTest {
    @get:Rule
    val scratch = ScratchVault()

    private class FakeSync : TasksSync {
        val passesFlow = MutableStateFlow(0)
        override val passes: StateFlow<Int> = passesFlow
        override val isSyncing: StateFlow<Boolean> = MutableStateFlow(false)
        override val failures: SharedFlow<UserFacingError> = MutableSharedFlow()
        var requestCount = 0
        var syncNowCount = 0

        override fun request() {
            requestCount += 1
        }

        override suspend fun syncNow() {
            syncNowCount += 1
        }
    }

    private class MemoryStorage : TasksViewStateStorage {
        private val map = HashMap<String, TasksViewState>()

        override suspend fun read(vaultId: String): TasksViewState? = map[vaultId]

        override suspend fun write(vaultId: String, state: TasksViewState) {
            map[vaultId] = state
        }
    }

    private fun testMapping(): ErrorMapping = ErrorMapping(
        strings = ErrorStrings { id, _ -> "res:$id" },
        log = Log.capturing { _, _ -> }
    )

    private fun withStore(
        initialNow: ZonedDateTime = ZonedDateTime.of(2026, 1, 14, 12, 0, 0, 0, ZoneId.of("UTC")),
        block: suspend (TasksStore, Tasks, FakeSync, MemoryStorage, (ZonedDateTime) -> Unit) -> Unit
    ) = runTest {
        val core = scratch.vault.tasks(scratch.secureStore)
        val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)
        val sync = FakeSync()
        val storage = MemoryStorage()
        var currentNow = initialNow
        val store =
            TasksStore(
                core = core,
                executor = CoreExecutor(),
                sync = sync,
                storage = storage,
                vaultId = ScratchVault.VAULT_ID,
                scope = scope,
                mapping = ::testMapping,
                clock = { currentNow }
            )
        try {
            store.load()
            block(store, core, sync, storage) { nextNow -> currentNow = nextNow }
        } finally {
            scope.cancel()
            core.close()
        }
    }

    @Test
    fun projectRenamePreservesStatusAndDeletionMovesTasksToInbox() = withStore { store, _, _, _, _ ->
        val form = ProjectForm.from(null).copy(name = "Draft")
        val id = store.saveProject(null, form.draft(null))!!
        store.openProjectScopeLink(id)
        val task = store.createTask(TaskDraft(title = "Keep me"))!!
        val status = store.data.value.items.getValue(task).statusId
        val editing = ProjectForm.from(store.project(id))
        store.saveProject(id, editing.copy(name = "Published").draft(editing))
        assertEquals("Published", store.project(id)?.name)
        assertEquals(status, store.data.value.items.getValue(task).statusId)
        assertTrue(store.deleteProject(id, move = true))
        assertNull(store.view.value.projectId)
        val inbox = store.data.value.projects.single { it.isInbox }
        assertEquals(inbox.id, store.data.value.items.getValue(task).projectId)
        assertFalse(store.deleteProject(inbox.id, move = false))
    }

    @Test
    fun savedRulesStayBesideConfigThroughRename() = withStore { store, core, _, _, _ ->
        val expression = Json.parseToJsonElement(
            """{"match":"all","rules":[{"field":"priority","op":"any","values":["urgent"],"future":true}]}"""
        )
        store.editFilters { it.copy(expression = expression, tags = listOf("work")) }
        assertTrue(store.saveFilter("Travel", null))
        val id = store.activeSavedFilter()!!.id
        assertTrue(store.saveFilter("Trip", id))
        val saved = core.savedFilters().single()
        assertEquals("Trip", saved.name)
        assertFalse(saved.configJson.contains("expression"))
        assertEquals(expression, Json.parseToJsonElement(saved.expressionJson!!))
        store.editFilters { it.copy(tags = emptyList()) }
        assertNull(store.activeSavedFilter())
    }

    @Test
    fun recurringEditDetachesOnceAndUndoRestoresTheSeries() = withStore { store, _, _, _, _ ->
        val daily = repeatPresets(store.clock().toLocalDate()).first()
        val id = store.createTask(TaskDraft(title = "Series", dueDate = store.today(), rule = daily))!!
        val task = store.data.value.items.getValue(id)
        val original = TaskWhenDraft.from(task)
        TaskWhenCommit.write(store, task, original, original.copy(date = "2026-01-20", startDate = "2026-01-18"))
        val prompt = store.prompt.value as TasksPrompt.EditRepeating
        assertEquals(original, TaskWhenDraft.from(store.data.value.items.getValue(id)))
        store.applyEdits(id, prompt.edits, onlyThis = true)
        val detached = store.data.value.items.getValue(id)
        assertFalse(detached.isRepeating)
        assertEquals("2026-01-20", detached.dueDate)
        assertEquals("2026-01-18", detached.startDate)
        store.undo()
        assertEquals(original, TaskWhenDraft.from(store.data.value.items.getValue(id)))
        TaskWhenCommit.write(store, task, original, original.copy(rule = null))
        assertEquals(TasksPrompt.StopRepeating(id), store.prompt.value)
    }

    @Test
    fun recurringCompletionCrossesLocalMidnightWithoutDuplicatingCard() = withStore { store, core, _, _, setNow ->
        // Core stamps completion in real UTC. Place that instant just after local midnight.
        val utc = ZonedDateTime.now(ZoneOffset.UTC)
        val offset = ZoneOffset.ofHours(if (utc.hour < 12) -utc.hour else 24 - utc.hour)
        val local = utc.withZoneSameInstant(offset)
        val day = local.toLocalDate()
        setNow(local.minusHours(1))
        val daily = repeatPresets(day).first()
        val id = store.createTask(TaskDraft(title = "Travel", dueDate = day.toString(), rule = daily))!!
        setNow(local)
        store.refreshIfDayOrZoneChanged()
        store.requestComplete(store.data.value.items.getValue(id))
        store.selectTab(TasksTab.TODAY)
        assertEquals(0 to 1, store.listCounts())
        setNow(local.withZoneSameInstant(ZoneOffset.ofTotalSeconds(offset.totalSeconds - 3600)))
        store.refreshIfDayOrZoneChanged()
        assertEquals(0 to 1, store.listCounts())
        store.selectTab(TasksTab.ALL)
        val snapshot = store.data.value
        val cards = store.view.value.cards(snapshot, emptyMap(), store.today())
        assertEquals(day.plusDays(1).toString(), cards.getValue("todo").single().dueDate)
        assertEquals(id, cards.getValue("done").single().id)
        assertEquals(1 to 1, store.listCounts())
        assertTrue(core.activity(id, emptyList(), 50u, 0u).entries.isNotEmpty())
    }

    @Test
    fun savedFilterLinkResolvesFreshIdsAndTracksPeerChanges() = withStore { store, core, _, _, _ ->
        val config = """{"filters":{"priorities":["high"]},"sort":{"field":"title","direction":"desc"}}"""
        val id = core.createSavedFilter("First", config, null)
        val second = core.createSavedFilter("Second", config, null)
        store.openSavedFilterLink(id)
        assertEquals("First", store.activeSavedFilter()?.name)
        assertEquals("desc", store.view.value.sort.direction)
        store.openSavedFilterLink(id)
        assertEquals(listOf("high"), store.view.value.filters.priorities)
        store.toggleSavedFilter(store.data.value.savedFilters.single { it.id == second })
        assertEquals("Second", store.activeSavedFilter()?.name)
        core.updateSavedFilter(second, "Renamed", null)
        store.refresh()
        assertEquals("Renamed", store.activeSavedFilter()?.name)
        core.deleteSavedFilter(second)
        store.refresh()
        assertNull(store.activeSavedFilter())
        store.selectTab(TasksTab.TODAY)
        assertEquals(listOf("high"), store.view.value.filters.priorities)
        store.openSavedFilterLink(id)
        store.selectTab(TasksTab.TOMORROW)
        assertFalse(store.view.value.filters.isActive)
    }

    @Test
    fun loadCreatesInboxAndPersistsWritesAndSyncRequests() = withStore { store, _, sync, _, _ ->
        assertTrue(store.hasLoaded.value)
        assertTrue(store.data.value.projects.any { it.isInbox })

        val id = store.createTask(TaskDraft(title = "Ship Android Tasks", dueDate = "2026-01-14"))
        assertNotNull(id)
        assertTrue(sync.requestCount >= 1)
        assertEquals("Ship Android Tasks", store.data.value.items[id]?.title)

        // Undo deletes the created task cleanly.
        store.undo()
        assertNull(store.data.value.items[id])
    }

    @Test
    fun quickAddComposerCreatesTaskWithParsedDatePriorityTagAndNoteLink() = withStore { store, _, _, _, _ ->
        val notesWriter = scratch.vault.notesWriter(scratch.secureStore)
        val noteId = notesWriter.create(title = "Release Notes", folderPath = null)
        store.refresh()

        val raw = "Buy milk @tomorrow 5pm !high #errand [[Release Notes]]"
        val parsed = store.parseQuickAdd(raw)
        assertNotNull(parsed)
        val values =
            TaskComposerValues.resolve(
                text = raw,
                parse = parsed,
                draft = TaskComposerDraft(),
                request = TaskComposerRequest(),
                fallbackDue = null,
                resolveProject = { p, pref -> store.resolveProjectId(p, pref) }
            )
        val createdId =
            store.createComposedTask(
                values = values,
                notes = "Whole milk",
                noteTitles = parsed?.noteTitles.orEmpty(),
                picks = QuickAddPicks()
            )
        assertNotNull(createdId)
        val task = store.data.value.items[createdId]!!
        assertEquals("Buy milk", task.title)
        assertEquals("2026-01-15", task.dueDate)
        assertEquals("17:00", task.dueTime)
        assertEquals(3L, task.priority)
        assertEquals(listOf("errand"), task.tags)
        assertEquals(listOf(noteId), task.linkedNoteIds)
        val linked = store.detailLinkedItems(task.id)
        assertEquals(1, linked.size)
        assertEquals("present", linked.first().state)
        assertEquals("Release Notes", linked.first().item?.title)
    }

    @Test
    fun subtasksPromptsTreeMovesReorderAndBulkActionsWorkEndToEnd() = withStore { store, core, _, _, _ ->
        val otherProjectId =
            core.createProject(
                ProjectDraft(name = "Side", description = null, color = "#3b82f6", icon = null, statuses = null)
            )
        store.refresh()

        val parentId = store.createTask(TaskDraft(title = "Parent"))!!
        val siblingId = store.createTask(TaskDraft(title = "Sibling"))!!
        val parent = store.data.value.items[parentId]!!

        assertTrue(store.addSubtask(parent, "First child"))
        assertTrue(store.addSubtask(store.data.value.items[parentId]!!, "Second child"))
        val children = store.subtasks(parentId)
        assertEquals(listOf("First child", "Second child"), children.map { it.title })

        // Reorder subtasks.
        store.reorderSubtasks(listOf(children[1].id, children[0].id))
        assertEquals(listOf("Second child", "First child"), store.subtasks(parentId).map { it.title })

        // Completing parent with open subtasks prompts CompleteParent.
        store.requestComplete(store.data.value.items[parentId]!!)
        assertEquals(TasksPrompt.CompleteParent(parentId), store.prompt.value)
        store.completeParent(parentId, withSubtasks = false)
        assertTrue(store.data.value.items[parentId]!!.isDone)
        assertTrue(store.subtasks(parentId).none { it.isDone })

        // Reopen parent and complete all subtasks -> AllSubtasksDone prompt.
        store.requestComplete(store.data.value.items[parentId]!!)
        store.completeAllSubtasks(parentId)
        assertEquals(TasksPrompt.AllSubtasksDone(parentId), store.prompt.value)
        store.completeParentAfterSubtasks(parentId)
        assertTrue(store.data.value.items[parentId]!!.isDone)

        // Bulk due + priority on subtasks (includeCompleted = true).
        store.setDueForAllSubtasks(parentId, date = "2026-01-20", includeCompleted = true)
        store.setPriorityForAllSubtasks(parentId, priority = 4L, includeCompleted = true)
        assertTrue(store.subtasks(parentId).all { it.dueDate == "2026-01-20" && it.priority == 4L })

        // Tree move under places + moveUnder + subtask indent/outdent + promote + cross-project makeSubtask.
        val secondSiblingId = store.createTask(TaskDraft(title = "Second Sibling"))!!
        val places = store.moveUnderPlaces(store.data.value.items[secondSiblingId]!!)
        assertTrue(places.any { it.taskId == siblingId && it.allowed })
        store.moveUnder(store.data.value.items[secondSiblingId]!!, parentId = siblingId, parentTitle = "Sibling")
        assertEquals(siblingId, store.data.value.items[secondSiblingId]!!.parentId)
        store.promoteToTask(store.data.value.items[secondSiblingId]!!)
        assertNull(store.data.value.items[secondSiblingId]!!.parentId)

        val currentChildren = store.subtasks(parentId)
        store.indent(currentChildren[1])
        assertEquals(currentChildren[0].id, store.data.value.items[currentChildren[1].id]!!.parentId)
        store.outdent(store.data.value.items[currentChildren[1].id]!!)
        assertEquals(parentId, store.data.value.items[currentChildren[1].id]!!.parentId)

        val otherParentId = store.createTask(TaskDraft(title = "Other Parent", projectId = otherProjectId))!!
        store.makeSubtask(store.data.value.items[siblingId]!!, store.data.value.items[otherParentId]!!)
        assertEquals(otherProjectId, store.data.value.items[siblingId]!!.projectId)
        assertEquals(otherParentId, store.data.value.items[siblingId]!!.parentId)

        // Delete parent with subtasks prompts DeleteParent; keepSubtasks promotes them.
        store.requestDelete(store.data.value.items[parentId]!!)
        assertEquals(TasksPrompt.DeleteParent(parentId), store.prompt.value)
        store.deleteParent(parentId, keepSubtasks = true)
        assertNull(store.data.value.items[parentId])
        assertTrue(children.all { store.data.value.items[it.id]?.parentId == null })

        // Delete all subtasks of otherParentId.
        store.deleteAllSubtasks(otherParentId)
        assertTrue(store.subtasks(otherParentId).isEmpty())
    }

    @Test
    fun detailEditsLinkedUpdatesRescheduleAndMidnightRefreshWork() = withStore { store, _, _, _, setNow ->
        val notesWriter = scratch.vault.notesWriter(scratch.secureStore)
        val noteId = notesWriter.create(title = "Spec Doc", folderPath = null)
        store.refresh()

        val id = store.createTask(TaskDraft(title = "Initial", dueDate = "2026-01-14"))!!
        val task = store.data.value.items[id]!!

        // Blank rename dropped; real rename persists.
        assertFalse(store.detailRename(task, "   "))
        assertTrue(store.detailRename(task, "Updated title"))
        assertEquals("Updated title", store.data.value.items[id]!!.title)

        // Reschedule Next Week = +7 days (2026-01-21).
        store.rowReschedule(store.data.value.items[id]!!, TaskRescheduleOption.NEXT_WEEK)
        assertEquals("2026-01-21", store.data.value.items[id]!!.dueDate)

        // When commit writes only changed fields.
        val before = TaskWhenDraft.from(store.data.value.items[id]!!)
        TaskWhenCommit.write(
            store = store,
            task = store.data.value.items[id]!!,
            original = before,
            draft = before.copy(date = "2026-01-14", time = "09:30", startDate = "2026-01-13")
        )
        val updated = store.data.value.items[id]!!
        assertEquals("2026-01-14", updated.dueDate)
        assertEquals("09:30", updated.dueTime)
        assertEquals("2026-01-13", updated.startDate)

        // Clearing due date clears dueTime as well.
        store.detailSetDue(updated, date = null, time = "09:30")
        assertNull(store.data.value.items[id]!!.dueDate)
        assertNull(store.data.value.items[id]!!.dueTime)

        // Tags & linked note round trip.
        store.detailAddTag(store.data.value.items[id]!!, "urgent-fix")
        assertEquals(listOf("urgent-fix"), store.data.value.items[id]!!.tags)
        store.detailRemoveTag(store.data.value.items[id]!!, "urgent-fix")
        assertTrue(store.data.value.items[id]!!.tags.isEmpty())

        val matches = store.detailSearchRelated("Spec", store.data.value.items[id]!!)
        assertEquals(listOf(noteId), matches.map { it.id })
        store.detailAddRelated(matches.first(), store.data.value.items[id]!!)
        val linked = store.detailLinkedItems(id)
        assertEquals(1, linked.size)
        store.detailRemoveRelated(linked.first(), store.data.value.items[id]!!)
        assertTrue(store.detailLinkedItems(id).isEmpty())

        // Midnight rollover refreshes due window without altering stored values.
        store.detailSetDue(store.data.value.items[id]!!, date = "2026-01-14", time = null)
        store.selectTab(TasksTab.TODAY)
        assertEquals(listOf(id), store.data.value.result?.taskIds)
        setNow(ZonedDateTime.of(2026, 1, 15, 0, 5, 0, 0, ZoneId.of("UTC")))
        store.refreshIfDayOrZoneChanged()
        assertEquals("2026-01-14", store.data.value.items[id]!!.dueDate)
        assertEquals(TasksTab.TODAY, store.view.value.tab)

        // Peer changing a different field (priority) preserves title and All subtitle reflects items.
        store.detailSetPriority(store.data.value.items[id]!!, 4L)
        assertEquals("Updated title", store.data.value.items[id]!!.title)
        assertEquals(4L, store.data.value.items[id]!!.priority)

        // Deep-link helpers switch tab & project scope cleanly.
        val projectId = store.data.value.projects.first().id
        store.openProjectScopeLink(projectId)
        assertEquals(TasksTab.ALL, store.view.value.tab)
        assertEquals(projectId, store.view.value.projectId)
        assertTrue(store.listSubtitleParts(Locale.US).isNotEmpty())
        store.openTabLink(TasksTab.TOMORROW)
        assertEquals(TasksTab.TOMORROW, store.view.value.tab)
        assertNull(store.view.value.projectId)
    }

    @Test
    fun loadIfNeededAwaitsInFlightLoadBeforeColdDeepLinkAndEnsureTaskLoaded() = runTest {
        val core = scratch.vault.tasks(scratch.secureStore)
        core.ensureInbox()
        val inboxId = core.projects(includeArchived = false).first { it.isInbox }.id
        val created = core.create(TaskDraft(title = "Cold task", projectId = inboxId).toInput(inboxId)).created.first()
        val filterId =
            core.createSavedFilter(
                name = "High only",
                configJson = """{"filters":{"priorities":["high"]}}""",
                expressionJson = null
            )

        val readStarted = CompletableDeferred<Unit>()
        val releaseRead = CompletableDeferred<Unit>()
        val gatedStorage =
            object : TasksViewStateStorage {
                override suspend fun read(vaultId: String): TasksViewState {
                    readStarted.complete(Unit)
                    releaseRead.await()
                    return TasksViewState(tab = TasksTab.ALL)
                }

                override suspend fun write(vaultId: String, state: TasksViewState) = Unit
            }

        val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)
        val store =
            TasksStore(
                core = core,
                executor = CoreExecutor(),
                sync = null,
                storage = gatedStorage,
                vaultId = ScratchVault.VAULT_ID,
                scope = scope,
                mapping = ::testMapping,
                clock = { ZonedDateTime.of(2026, 1, 14, 12, 0, 0, 0, ZoneId.of("UTC")) }
            )
        try {
            val initialLoad = launch { store.load() }
            readStarted.await()

            val linkJob = async {
                store.loadIfNeeded()
                store.openTabLink(TasksTab.TOMORROW)
                store.view.value.tab
            }
            val ensureJob = async {
                store.ensureTaskLoaded(created)
                store.data.value.items[created]?.title
            }
            val filterJob = async {
                store.loadIfNeeded()
                store.data.value.savedFilters.any { it.id == filterId }
            }

            assertFalse(linkJob.isCompleted)
            assertFalse(ensureJob.isCompleted)
            releaseRead.complete(Unit)

            initialLoad.join()
            assertEquals(TasksTab.TOMORROW, linkJob.await())
            assertEquals("Cold task", ensureJob.await())
            assertTrue(filterJob.await())
            store.openSavedFilterLink(filterId)
            assertEquals(listOf("high"), store.view.value.filters.priorities)
        } finally {
            scope.cancel()
            core.close()
        }
    }

    @Test
    fun showCompletedPersistsAcrossReloadAndDescriptionWriteReturnsResult() = runTest {
        val core = scratch.vault.tasks(scratch.secureStore)
        var failDescription = true
        val wrapped =
            object : TasksInterface by core {
                override fun setDescription(id: String, description: String?): com.memrynote.core.TaskChange {
                    if (failDescription) error("simulated disk failure")
                    return core.setDescription(id, description)
                }
            }
        val storage = MemoryStorage()
        val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)
        val store =
            TasksStore(
                core = wrapped,
                executor = CoreExecutor(),
                sync = null,
                storage = storage,
                vaultId = ScratchVault.VAULT_ID,
                scope = scope,
                mapping = ::testMapping,
                clock = { ZonedDateTime.of(2026, 1, 14, 12, 0, 0, 0, ZoneId.of("UTC")) }
            )
        try {
            store.load()
            val id = store.createTask(TaskDraft(title = "Done item"))!!
            store.requestComplete(store.data.value.items[id]!!)
            assertTrue(store.listSections().any { it.kind == TaskListSection.Kind.DONE })

            store.setShowsCompleted(false)
            assertFalse(store.listSections().any { it.kind == TaskListSection.Kind.DONE })

            // Failed description write returns false; retry succeeds and returns true.
            assertFalse(store.detailSetDescription(id, "Unsaved body"))
            assertNull(store.data.value.items[id]?.description)
            failDescription = false
            assertTrue(store.detailSetDescription(id, "Saved body"))
            assertEquals("Saved body", store.data.value.items[id]?.description)

            // Reload from storage keeps hidesCompleted persisted.
            val reloaded =
                TasksStore.create(
                    core = core,
                    executor = CoreExecutor(),
                    sync = null,
                    storage = storage,
                    vaultId = ScratchVault.VAULT_ID,
                    scope = scope,
                    mapping = ::testMapping,
                    clock = { ZonedDateTime.of(2026, 1, 14, 12, 0, 0, 0, ZoneId.of("UTC")) }
                )
            reloaded.load()
            assertFalse(reloaded.view.value.showsCompleted)
            assertFalse(reloaded.listSections().any { it.kind == TaskListSection.Kind.DONE })
        } finally {
            scope.cancel()
            core.close()
        }
    }
}
