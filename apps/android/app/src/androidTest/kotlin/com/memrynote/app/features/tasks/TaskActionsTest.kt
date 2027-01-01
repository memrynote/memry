package com.memrynote.app.features.tasks

import androidx.activity.ComponentActivity
import androidx.compose.ui.input.key.Key
import androidx.compose.ui.test.ExperimentalTestApi
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.assertIsSelected
import androidx.compose.ui.test.junit4.v2.createAndroidComposeRule
import androidx.compose.ui.test.longClick
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performKeyInput
import androidx.compose.ui.test.performTextInput
import androidx.compose.ui.test.performTouchInput
import androidx.compose.ui.test.pressKey
import androidx.datastore.preferences.core.PreferenceDataStoreFactory
import androidx.test.ext.junit.runners.AndroidJUnit4
import com.memrynote.app.R
import com.memrynote.app.core.CoreExecutor
import com.memrynote.app.core.ErrorMapping
import com.memrynote.app.core.ErrorStrings
import com.memrynote.app.core.Log
import com.memrynote.app.design.MemryTheme
import com.memrynote.app.features.notes.CoreNotesReader
import com.memrynote.app.features.notes.CoreNotesWriter
import com.memrynote.app.features.reminders.ReminderScheduler
import com.memrynote.app.features.reminders.RemindersStoreIntegrationTest.MemoryAccess
import com.memrynote.app.features.reminders.RemindersStoreIntegrationTest.MemoryCenter
import com.memrynote.app.features.tasks.list.TaskListScreen
import com.memrynote.app.features.tasks.list.TaskSelection
import com.memrynote.app.features.tasks.store.BulkAction
import com.memrynote.app.features.tasks.store.DraftReminder
import com.memrynote.app.features.tasks.store.TaskDraft
import com.memrynote.app.features.tasks.store.TaskListMove
import com.memrynote.app.features.tasks.store.TasksStore
import com.memrynote.app.features.tasks.store.TasksTab
import com.memrynote.app.features.tasks.store.SavedFilterConfig
import com.memrynote.app.features.tasks.store.TaskFilterSpec
import com.memrynote.app.features.tasks.store.openSavedFilterLink
import com.memrynote.app.features.tasks.store.openTabLink
import com.memrynote.app.features.tasks.list.TaskSelectionBar
import com.memrynote.app.features.tasks.store.activeReminders
import com.memrynote.app.features.tasks.store.addReminder
import com.memrynote.app.features.tasks.store.bulk
import com.memrynote.app.features.tasks.store.createTask
import com.memrynote.app.features.tasks.store.deleteReminder
import com.memrynote.app.features.tasks.store.dismissReminder
import com.memrynote.app.features.tasks.store.listSections
import com.memrynote.app.features.tasks.store.moveRows
import com.memrynote.app.features.tasks.store.rescheduleReminder
import com.memrynote.app.features.tasks.store.snoozeReminder
import com.memrynote.app.testing.ScratchVault
import com.memrynote.core.ProjectDraft
import com.memrynote.core.TaskChange
import com.memrynote.core.TasksInterface
import java.io.File
import java.time.Clock
import java.time.Instant
import java.time.ZoneOffset
import java.time.ZonedDateTime
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.runBlocking
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith

@RunWith(AndroidJUnit4::class)
class TaskActionsTest {
    @get:Rule
    val scratch = ScratchVault()

    @get:Rule
    val compose = createAndroidComposeRule<ComponentActivity>()

    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)
    private val executor = CoreExecutor()
    private val core by lazy { scratch.vault.tasks(scratch.secureStore) }
    private val prefs by lazy {
        PreferenceDataStoreFactory.create(scope = scope) { File(scratch.directory, "tasks.preferences_pb") }
    }

    @After
    fun close() {
        scope.cancel()
        core.close()
    }

    private suspend fun open(tasks: TasksInterface = core, scheduler: ReminderScheduler? = null) = TasksStore(
        core = tasks,
        executor = executor,
        sync = null,
        storage = null,
        preferences = prefs,
        scheduler = scheduler,
        vaultId = ScratchVault.VAULT_ID,
        scope = scope,
        mapping = {
            ErrorMapping(ErrorStrings { id, _ -> "Error $id" }, log = Log.capturing { _, _ -> })
        },
        clock = { ZonedDateTime.of(2027, 1, 14, 12, 0, 0, 0, ZoneOffset.UTC) }
    ).also { it.load() }

    private suspend fun TasksStore.create(title: String, time: String? = null): String =
        requireNotNull(createTask(TaskDraft(title = title, dueDate = today(), dueTime = time, tags = listOf("keep"))))

    @Test
    fun archiveActionFollowsTabAndSavedFilter() {
        val config = SavedFilterConfig(TaskFilterSpec(completion = "archived"))
        val filter = core.createSavedFilter("Stored", config.toJson(), null)
        val store = runBlocking { open() }
        val id = runBlocking { store.create("Review") }
        val selection = TaskSelection(store.vaultId, setOf(id), true)
        compose.setContent { MemryTheme { TaskSelectionBar(selection, store) } }
        fun choose(label: Int) {
            compose.onNodeWithText(compose.activity.getString(R.string.tasks_more)).performClick()
            compose.onNodeWithText(compose.activity.getString(label)).performClick()
            compose.waitUntil(5_000L) { selection.ids.isEmpty() }
            compose.runOnIdle { selection.begin(id) }
        }
        choose(R.string.tasks_row_archive)
        runBlocking { store.openTabLink(TasksTab.ARCHIVED) }
        choose(R.string.tasks_row_unarchive)
        runBlocking { store.openTabLink(TasksTab.ALL) }
        choose(R.string.tasks_row_archive)
        runBlocking { store.openSavedFilterLink(filter) }
        choose(R.string.tasks_row_unarchive)
        assertNull(core.get(id)?.archivedAt)
    }

    @Test
    fun completeThreeRowsIsOneUndo() {
        val store = runBlocking { open() }
        val ids = runBlocking { listOf("First", "Second", "Third").map { store.create(it) } }
        compose.setContent {
            MemryTheme {
                TaskListScreen(store, null, {}, {}, {}, { _, _ -> })
            }
        }
        compose.onNodeWithTag("tasks.more").performClick()
        compose.onNodeWithTag("tasks.select").performClick()
        for (id in ids) compose.onNodeWithTag("tasks.row.$id").performClick()
        compose.onNodeWithText(compose.activity.getString(R.string.tasks_row_complete)).performClick()
        compose.waitUntil(5_000L) { ids.all { store.data.value.items[it]?.isDone == true } }
        val completed = compose.activity.resources.getQuantityString(R.plurals.tasks_bulk_complete, ids.size, ids.size)
        compose.waitUntil(5_000L) { compose.onAllNodesWithText(completed).fetchSemanticsNodes().size == 1 }
        compose.onNodeWithTag("tasks.toast.undo").performClick()
        compose.waitUntil(5_000L) { ids.all { store.data.value.items[it]?.isDone == false } }
    }

    @Test
    fun longPressOpensSheetAndDraggingSelectedRowsReschedulesBoth() {
        val store = runBlocking { open() }
        val first = runBlocking { store.create("Early", "08:00") }
        val second = runBlocking { store.create("Late", "13:00") }
        val target = runBlocking {
            requireNotNull(store.createTask(TaskDraft("Target", dueDate = "2027-01-15")))
        }
        compose.setContent {
            MemryTheme { TaskListScreen(store, null, {}, {}, {}, { _, _ -> }) }
        }
        fun row(id: String) = compose.onNodeWithTag("tasks.row.$id")
        row(first).performTouchInput { longClick() }
        compose.onNodeWithText(compose.activity.getString(R.string.tasks_date_natural_select)).performClick()
        row(first).assertIsSelected()
        row(second).performClick()
        val distance =
            row(target).fetchSemanticsNode().boundsInRoot.center - row(first).fetchSemanticsNode().boundsInRoot.center
        row(first).performTouchInput {
            down(center)
            advanceEventTime(800)
            moveTo(center)
            for (step in 1..20) moveBy(distance / 20f, 40)
            up()
        }
        compose.waitUntil(5_000L) {
            listOf(first, second).all { store.data.value.items[it]?.dueDate == "2027-01-15" }
        }
        row(first).assertIsSelected()
        row(second).assertIsSelected()
        assertEquals("08:00", core.get(first)?.dueTime)
        assertEquals("13:00", core.get(second)?.dueTime)
    }

    @OptIn(ExperimentalTestApi::class)
    @Test
    fun keyboardSelectAllConfirmsDeleteAndCancelPreservesSelection() {
        val store = runBlocking { open() }
        val ids = runBlocking { (1..6).map { store.create("Review $it") } }
        compose.setContent {
            MemryTheme { TaskListScreen(store, null, {}, {}, {}, { _, _ -> }) }
        }
        fun shortcut(key: Key) {
            compose.onNodeWithTag("tasks.screen").performKeyInput {
                keyDown(Key.CtrlLeft)
                pressKey(key)
                keyUp(Key.CtrlLeft)
            }
        }
        shortcut(Key.A)
        shortcut(Key.Backspace)
        compose.onNodeWithText(compose.activity.getString(R.string.tasks_one_more)).assertIsDisplayed()
        compose.onNodeWithText(compose.activity.getString(R.string.tasks_row_cancel)).performClick()
        compose.onNodeWithTag("tasks.row.${ids.first()}").assertIsSelected()
        shortcut(Key.Enter)
        compose.waitUntil(5_000L) { ids.all { store.data.value.items[it]?.isDone == true } }
    }

    @Test
    fun composerCustomReminderDoesNotClearParsedRepeatOrTime() {
        val store = runBlocking { open() }
        compose.setContent {
            MemryTheme { TaskListScreen(store, null, {}, {}, {}, { _, _ -> }) }
        }
        compose.onNodeWithTag("tasks.addButton").performClick()
        compose.onNodeWithTag("tasks.addTask.title").performTextInput("Walk @today 9am every day")
        compose.onNodeWithTag("tasks.addTask.date").performClick()
        compose.onNodeWithText(compose.activity.getString(R.string.reminders_remind_me)).performClick()
        compose.onNodeWithText(compose.activity.getString(R.string.tasks_custom)).performClick()
        compose.onNodeWithText(compose.activity.getString(R.string.reminders_set_title)).performClick()
        compose.onNodeWithTag("tasks.when.done").performClick()
        compose.onNodeWithTag("tasks.addTask.submit").performClick()
        compose.waitUntil(5_000L) { store.data.value.ordered.isNotEmpty() }
        val id = store.data.value.ordered.single().id
        compose.waitUntil(5_000L) { core.taskReminders(id, true).size == 1 }
        val saved = runBlocking { open() }.data.value.items.getValue(id)
        assertTrue(saved.isRepeating)
        assertEquals("09:00", saved.dueTime)
        assertEquals(listOf(id), store.undoable.value?.change?.created)
    }

    @Test
    fun failedTimeGroupStaysSelectedAndSuccessfulGroupCanUndo() {
        val tasks = object : TasksInterface by core {
            override fun bulkSetDue(ids: List<String>, date: String?, time: String?): TaskChange {
                if (time == "11:00") error("write refused")
                return core.bulkSetDue(ids, date, time)
            }
        }
        val store = runBlocking { open(tasks) }
        val first = runBlocking { store.create("Early", "09:00") }
        val second = runBlocking { store.create("Late", "11:00") }
        val selection = TaskSelection(store.vaultId, setOf(first, second), true)
        compose.runOnIdle { selection.write(store, BulkAction.Preset("tomorrow")) }
        compose.waitUntil(5_000L) { !selection.writing }
        assertNotNull(store.failure.value)
        assertEquals(setOf(second), selection.ids)
        assertEquals("2027-01-15", core.get(first)?.dueDate)
        assertEquals(store.today(), core.get(second)?.dueDate)
        runBlocking { store.undo() }
        assertEquals(store.today(), core.get(first)?.dueDate)
    }

    @Test
    fun presetReadsPeerTimeAndSkipsVanishedRowsWithoutUndoingPeerChanges() = runBlocking {
        val seed = open()
        val first = seed.create("Early", "09:00")
        val second = seed.create("Late", "11:00")
        val gone = seed.create("Removed", "11:00")
        val store = open(object : TasksInterface by core {
            override fun bulkSetDue(ids: List<String>, date: String?, time: String?): TaskChange {
                val result = core.bulkSetDue(ids, date, time)
                if (first in ids) {
                    core.setDue(second, seed.today(), "16:30")
                    core.setTags(second, listOf("keep", "peer"))
                    core.delete(gone, false)
                }
                return result
            }
        })
        val edited = store.bulk(setOf(first, second, gone), BulkAction.Preset("tomorrow"))
        assertEquals(setOf(first, second), edited)
        val reopened = open()
        for ((id, time) in listOf(first to "09:00", second to "16:30")) {
            val task = reopened.data.value.items.getValue(id)
            assertEquals("2027-01-15", task.dueDate)
            assertEquals(time, task.dueTime)
            assertTrue(reopened.listSections().single { it.id == "tomorrow" }.rows.any { it.id == id })
        }
        store.undo()
        assertTrue(edited.all { core.get(it)?.dueDate == store.today() })
        assertEquals(listOf("keep", "peer"), core.get(second)?.tags)
        assertEquals("16:30", core.get(second)?.dueTime)
    }

    @Test
    fun manualOrderSurvivesRefreshAndReopeningWithNewTasks() = runBlocking {
        val store = open()
        for (title in listOf("A", "B", "C")) store.create(title)
        val section = store.listSections().single { it.rows.size == 3 }
        val ids = section.rows.map { it.id }
        val expected = listOf(ids[2], ids[0], ids[1])
        store.moveRows(TaskListMove.Reorder(section, 2, 0), emptySet())
        store.refresh()
        assertEquals(expected, store.listSections().first { it.id == section.id }.rows.map { it.id })
        assertEquals(listOf(0L, 1L, 2L), expected.map { core.get(it)?.position })
        val extra = store.create("Extra")
        assertEquals(expected + extra, open().listSections().first { it.id == section.id }.rows.map { it.id })
    }

    @Test
    fun projectStatusPriorityArchiveAndDeleteRestoreTheirPriorValues() = runBlocking {
        val store = open()
        val project = core.createProject(ProjectDraft("Target", null, "#3b82f6", null, null))
        val id = store.create("Parent")
        val original = requireNotNull(core.get(id))
        val ids = setOf(id)
        store.bulk(ids, BulkAction.Move(project, "Target"))
        assertEquals(project, core.get(id)?.projectId)
        val status = store.project(project)!!.statuses.first { it.id != core.get(id)?.statusId }
        store.bulk(ids, BulkAction.Status(status.id, status.name, project))
        assertEquals(status.id, core.get(id)?.statusId)
        store.undo()
        store.bulk(ids, BulkAction.Priority(4))
        assertEquals(4L, core.get(id)?.priority)
        store.undo()
        assertEquals(original.priority, core.get(id)?.priority)
        store.bulk(ids, BulkAction.Archive(false))
        assertNotNull(core.get(id)?.archivedAt)
        store.bulk(ids, BulkAction.Archive(true))
        assertNull(core.get(id)?.archivedAt)
        val child = requireNotNull(store.createTask(TaskDraft("Child", projectId = project, parentId = id)))
        store.bulk(ids, BulkAction.Delete)
        assertNull(core.get(child))
        store.undo()
        val restored = core.all()
        val parent = restored.single { it.title == "Parent" }
        assertEquals(parent.id, restored.single { it.title == "Child" }.parentId)
    }

    @Test
    fun remindersAreOrderedRefusePastDatesAndDoNotUndoTaskCreation() = runBlocking {
        val center = MemoryCenter()
        val scheduler = ReminderScheduler(
            due = { executor.run { core.dueReminders(null) } },
            center = center,
            access = MemoryAccess(),
            tasksOn = { true },
            clock = Clock.systemUTC(),
            scope = scope,
            vaultId = ScratchVault.VAULT_ID
        )
        val store = open(scheduler = scheduler)
        val id = store.create("Call")
        val now = Instant.now()
        val later = Instant.ofEpochMilli(now.plusSeconds(7200).toEpochMilli())
        assertTrue(store.addReminder(id, DraftReminder(later.toEpochMilli()), composing = true))
        assertNotNull(store.undoable.value)
        assertTrue(store.addReminder(id, DraftReminder(now.plusSeconds(3600).toEpochMilli(), note = "  private  ")))
        assertNull(store.undoable.value)
        val reminders = requireNotNull(store.activeReminders(id))
        assertEquals("private", reminders.first().note)
        assertFalse(store.addReminder(id, DraftReminder(0)))
        assertNotNull(store.failure.value)
        compose.waitUntil(5_000L) { scheduler.scheduled.value.size == 2 }
        val first = reminders.first().id
        val second = reminders.last().id
        store.rescheduleReminder(first, later)
        assertEquals(later, Instant.parse(core.taskReminders(id, true).first { it.id == first }.remindAt))
        store.snoozeReminder(first, later)
        assertEquals("snoozed", core.taskReminders(id, true).first { it.id == first }.status)
        store.dismissReminder(first)
        store.deleteReminder(second)
        compose.waitUntil(5_000L) { scheduler.scheduled.value.isEmpty() }
        assertEquals(emptyList<Any>(), store.activeReminders(id))
    }

    @Test
    fun desktopDefinedFieldAndLinkedNoteSurviveBulkRescheduling() = runBlocking {
        scratch.seedDesktopTaskField()
        val store = open()
        val note = CoreNotesWriter(scratch.vault, scratch.secureStore, executor).create("Contact", null)
        val id =
            requireNotNull(store.createTask(TaskDraft("Meet", tags = listOf("keep"), linkedNoteIds = listOf(note))))
        store.perform(null) { it.setFieldValue(id, "Office", "\"North\"") }
        store.bulk(setOf(id), BulkAction.Preset("tomorrow"))
        assertEquals("\"North\"", core.tagFields(id).single().fields.single().property.valueJson)
        val linked = CoreNotesReader(scratch.vault, executor).linkedTasks(note).single()
        assertEquals(id, linked.id)
        assertEquals("2027-01-15", linked.dueDate)
        store.perform(null) { it.setFieldValue(id, "Office", null) }
        assertFalse(core.tagFields(id).single().fields.single().hasValue)
    }
}
