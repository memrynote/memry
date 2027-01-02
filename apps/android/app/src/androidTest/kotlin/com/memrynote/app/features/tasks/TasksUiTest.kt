package com.memrynote.app.features.tasks

import android.os.SystemClock
import android.view.InputDevice
import android.view.MotionEvent
import android.view.ViewConfiguration
import androidx.activity.ComponentActivity
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.input.key.Key
import androidx.compose.ui.test.ExperimentalTestApi
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.assertTextContains
import androidx.compose.ui.test.click
import androidx.compose.ui.test.hasClickAction
import androidx.compose.ui.test.hasSetTextAction
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.junit4.StateRestorationTester
import androidx.compose.ui.test.junit4.v2.createAndroidComposeRule
import androidx.compose.ui.test.onAllNodesWithTag
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performImeAction
import androidx.compose.ui.test.performKeyInput
import androidx.compose.ui.test.performScrollTo
import androidx.compose.ui.test.performTextInput
import androidx.compose.ui.test.performTextReplacement
import androidx.compose.ui.test.performTouchInput
import androidx.compose.ui.test.pressKey
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import com.memrynote.app.R
import com.memrynote.app.core.CoreExecutor
import com.memrynote.app.core.ErrorMapping
import com.memrynote.app.core.ErrorStrings
import com.memrynote.app.core.Log
import com.memrynote.app.design.MemryTheme
import com.memrynote.app.features.tasks.dates.TaskMonthCalendar
import com.memrynote.app.features.tasks.dates.repeatPresets
import com.memrynote.app.features.tasks.detail.TaskDetailScreen
import com.memrynote.app.features.tasks.list.TaskListScreen
import com.memrynote.app.features.tasks.settings.TaskSettingsScreen
import com.memrynote.app.features.tasks.store.TaskDraft
import com.memrynote.app.features.tasks.store.TasksStore
import com.memrynote.app.features.tasks.store.addSubtask
import com.memrynote.app.features.tasks.store.createTask
import com.memrynote.app.features.tasks.store.requestComplete
import com.memrynote.app.features.tasks.store.setShowsCompleted
import com.memrynote.app.features.tasks.store.subtasks
import com.memrynote.app.testing.ScratchVault
import com.memrynote.core.TaskChange
import com.memrynote.core.Tasks
import com.memrynote.core.TasksInterface
import java.time.LocalDate
import java.time.ZoneId
import java.time.ZonedDateTime
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.runBlocking
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith

@RunWith(AndroidJUnit4::class)
class TasksUiTest {
    @get:Rule
    val scratch = ScratchVault()

    @get:Rule
    val compose = createAndroidComposeRule<ComponentActivity>()

    private var scope: CoroutineScope? = null
    private var tasksCore: Tasks? = null

    @After
    fun tearDown() {
        scope?.cancel()
        tasksCore?.close()
    }

    private fun buildStore(coreOverride: TasksInterface? = null): TasksStore {
        val core = coreOverride ?: scratch.vault.tasks(scratch.secureStore).also { tasksCore = it }
        val storeScope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate).also { scope = it }
        val store =
            TasksStore(
                core = core,
                executor = CoreExecutor(),
                sync = null,
                storage = null,
                vaultId = ScratchVault.VAULT_ID,
                scope = storeScope,
                mapping = {
                    ErrorMapping(
                        strings = ErrorStrings { id, _ -> "Error $id" },
                        log = Log.capturing { _, _ -> }
                    )
                },
                clock = { ZonedDateTime.of(2026, 1, 14, 12, 0, 0, 0, ZoneId.of("UTC")) }
            )
        runBlocking { store.load() }
        return store
    }

    @Test
    fun repeatMenuDistinguishesTheStoredWeekendRuleFromWeekdayPresets() {
        val store = buildStore()
        val weekends = repeatPresets(store.clock().toLocalDate())[3].copy(daysOfWeek = listOf(0, 6))
        val id = runBlocking {
            store.createTask(TaskDraft(title = "Saturday", dueDate = "2026-01-17", rule = weekends))!!
        }
        compose.setContent {
            MemryTheme { TaskDetailScreen(id, store, {}, {}, {}, null) }
        }
        compose.onNodeWithTag("tasks.detail.dueDate").performClick()
        val summary = compose.activity.resources.getQuantityString(R.plurals.tasks_repeat_weeks_weekends, 2, 2)
        compose.onNodeWithTag("tasks.when.menu.repeat").assertTextContains(summary, substring = true).performClick()
        compose.onNodeWithText(compose.activity.getString(R.string.tasks_repeat_weekdays)).assertIsDisplayed()
    }

    @Test
    fun activityMenuShowsPriorityLabelsAndFiltersOutUpdates() {
        val store = buildStore()
        val id = runBlocking { store.createTask(TaskDraft(title = "Release"))!! }
        store.core.setPriority(id, 3)
        compose.setContent {
            MemryTheme { TaskDetailScreen(id, store, {}, {}, {}, null) }
        }
        compose.onNodeWithTag("tasks.detail.more").performClick()
        compose.onNodeWithTag("tasks.detail.menu.activity").performClick()
        val high = "→ " + compose.activity.getString(R.string.tasks_priority_high)
        compose.waitUntil(timeoutMillis = 5_000L) {
            compose.onAllNodesWithText(high).fetchSemanticsNodes().isNotEmpty()
        }
        val filter = compose.activity.getString(R.string.tasks_activity_filter)
        compose.onNodeWithText(filter, substring = true).performClick()
        val created = compose.activity.getString(R.string.tasks_activity_created)
        compose.onNode(hasText(created) and hasClickAction()).performClick()
        compose.waitUntil(timeoutMillis = 5_000L) {
            compose.onAllNodesWithText(high).fetchSemanticsNodes().isEmpty() &&
                compose.onAllNodesWithText("→ Release").fetchSemanticsNodes().isNotEmpty()
        }
    }

    @Test
    fun settingsControlsPersistNestedSubtasksAndTheFinalStaleThreshold() {
        val store = buildStore()
        val initial = requireNotNull(store.data.value.settings)
        compose.setContent { MemryTheme { TaskSettingsScreen(store) {} } }
        compose.onNodeWithTag("tasks.settings.nestedSubtasks").performClick()
        compose.onNodeWithText("+").performClick().performClick()
        val expected = initial.copy(
            nestedSubtasks = !initial.nestedSubtasks,
            staleInboxDays =
                initial.staleInboxDays + 2
        )
        compose.waitUntil(timeoutMillis = 5_000L) { store.data.value.settings == expected }
        assertEquals(expected, store.core.taskSettings())
    }

    @Test
    fun successiveColumnAddsStartWithAnEmptyTitle() {
        val store = buildStore()
        compose.setContent {
            MemryTheme { TaskListScreen(store, null, {}, {}, {}, { _, _ -> }) }
        }
        compose.onNodeWithTag("tasks.more").performClick()
        compose.onNodeWithTag("tasks.more.board").performClick()
        val todo = compose.activity.getString(R.string.tasks_status_todo)
        val add = compose.activity.getString(R.string.tasks_board_add, todo)
        val titles = listOf("Alpha", "Beta")
        for ((index, title) in titles.withIndex()) {
            compose.onNodeWithContentDescription(add).performClick()
            val field = compose.onNode(hasSetTextAction())
            field.performTextInput(title)
            field.performImeAction()
            compose.waitUntil(timeoutMillis = 5_000L) { store.data.value.items.size == index + 1 }
        }
        assertEquals(titles, store.data.value.items.values.map { it.title }.sorted())
    }

    @Test
    fun tappingTheCardBodyOpensItsTaskWithoutDragging() {
        val store = buildStore()
        val id = runBlocking { store.createTask(TaskDraft(title = "Open me"))!! }
        var opened: String? = null
        compose.setContent {
            MemryTheme { TaskListScreen(store, null, {}, { opened = it }, {}, { _, _ -> }) }
        }
        compose.onNodeWithTag("tasks.more").performClick()
        compose.onNodeWithTag("tasks.more.board").performClick()
        compose.onNodeWithTag("tasks.kanban.card.$id").performTouchInput { click() }
        compose.runOnIdle { assertEquals(id, opened) }
    }

    @Test
    fun draggingACardToThePeekingColumnChangesItsStatus() {
        val store = buildStore()
        val id = runBlocking { store.createTask(TaskDraft(title = "Move this card"))!! }
        compose.setContent {
            MemryTheme { TaskListScreen(store, null, {}, {}, {}, { _, _ -> }) }
        }
        compose.onNodeWithTag("tasks.more").performClick()
        compose.onNodeWithTag("tasks.more.board").performClick()
        compose.waitUntil(timeoutMillis = 5_000L) {
            compose.onAllNodesWithTag("tasks.kanban.card.$id").fetchSemanticsNodes().isNotEmpty()
        }
        val start = compose.onNodeWithTag("tasks.kanban.card.$id").fetchSemanticsNode().boundsInWindow.center
        val peek = compose.onNodeWithTag("tasks.kanban.column.in_progress").fetchSemanticsNode().boundsInWindow
        val instrumentation = InstrumentationRegistry.getInstrumentation()
        compose.waitUntil(timeoutMillis = 5_000L) { compose.activity.hasWindowFocus() }
        val down = SystemClock.uptimeMillis()
        fun send(action: Int, x: Float) {
            val event = MotionEvent.obtain(down, SystemClock.uptimeMillis(), action, x, start.y, 0)
            event.source = InputDevice.SOURCE_TOUCHSCREEN
            instrumentation.uiAutomation.injectInputEvent(event, true)
            event.recycle()
        }
        send(MotionEvent.ACTION_DOWN, start.x)
        val hold = ViewConfiguration.getLongPressTimeout().toLong() + 150L
        compose.mainClock.advanceTimeBy(hold)
        SystemClock.sleep(hold)
        val end = peek.center.x
        val dropLabel = compose.activity.getString(R.string.tasks_board_drop)
        for (step in 1..20) {
            send(MotionEvent.ACTION_MOVE, start.x + (end - start.x) * step / 20)
            SystemClock.sleep(16)
        }
        try {
            compose.waitUntil(timeoutMillis = 5_000L) {
                compose.onAllNodesWithText(dropLabel).fetchSemanticsNodes().isNotEmpty()
            }
        } finally {
            send(MotionEvent.ACTION_UP, end)
        }
        compose.waitUntil(timeoutMillis = 5_000L) { store.data.value.items[id]?.statusType == "in_progress" }
    }

    @Test
    fun filterCanBeSavedClearedAndReapplied() {
        val store = buildStore()
        compose.setContent {
            MemryTheme {
                TaskListScreen(store, null, {}, {}, {}, { _, _ -> })
            }
        }
        fun tap(label: Int) {
            compose.onNodeWithText(compose.activity.getString(label), substring = true).performScrollTo().performClick()
        }
        compose.onNodeWithTag("tasks.filterButton").performClick()
        tap(R.string.tasks_filter_high)
        tap(R.string.tasks_filter_save)
        compose.onNodeWithTag("tasks.filter.saveName").performTextInput("Priority view")
        compose.onNodeWithTag("tasks.filter.saveConfirm").performClick()
        compose.waitUntil(timeoutMillis = 5_000L) { store.data.value.activeSavedFilterId != null }
        tap(R.string.tasks_empty_clear_all_filters)
        compose.waitUntil(timeoutMillis = 5_000L) { !store.view.value.filters.isActive }
        tap(R.string.tasks_filter_saved)
        compose.onNodeWithTag("tasks.filter.saved.${store.data.value.savedFilters.single().id}").performClick()
        compose.waitUntil(timeoutMillis = 5_000L) { store.view.value.filters.priorities.size == 2 }
        compose.onNodeWithText("Priority view").assertIsDisplayed()
    }

    @OptIn(ExperimentalTestApi::class)
    @Test
    fun quickAddReadsSyntaxCreatesTaskAndCompletingRepeatingTaskSpawnsNext() {
        val store = buildStore()
        compose.setContent {
            MemryTheme {
                TaskListScreen(
                    store = store,
                    externalComposerRequest = null,
                    onExternalComposerConsumed = {},
                    onOpenTask = {},
                    onOpenBranch = {},
                    onOpenPathTask = { _, _ -> }
                )
            }
        }

        // Open composer and quick-add a repeating task with priority & tag.
        compose.onNodeWithTag("tasks.addButton").performClick()
        compose.onNodeWithTag("tasks.addTask.title")
            .performTextInput("Standup @today !high #daily every day")
        compose.onNodeWithTag("tasks.addTask.submit").performClick()

        compose.waitUntil(timeoutMillis = 5_000L) {
            store.data.value.ordered.any { it.title == "Standup" }
        }
        val created = store.data.value.ordered.first { it.title == "Standup" }
        assertEquals("2026-01-14", created.dueDate)
        assertEquals(3L, created.priority)
        assertEquals(listOf("daily"), created.tags)
        assertTrue(created.isRepeating)

        // Close composer sheet with Escape and complete the repeating task via its checkbox.
        compose.onNodeWithTag("tasks.addTask.title").performKeyInput { pressKey(Key.Escape) }
        compose.waitUntil(timeoutMillis = 5_000L) {
            compose.onAllNodesWithTag("tasks.addTask.sheet")
                .fetchSemanticsNodes()
                .isEmpty()
        }
        compose.waitUntil(timeoutMillis = 5_000L) {
            compose.onAllNodesWithTag("tasks.row.toggle.${created.id}")
                .fetchSemanticsNodes()
                .isNotEmpty()
        }
        compose.onNodeWithTag("tasks.row.toggle.${created.id}").performClick()

        compose.waitUntil(timeoutMillis = 5_000L) {
            store.data.value.ordered.count { it.title == "Standup" } >= 2
        }
        val nextOccurrence = store.data.value.ordered.first { it.title == "Standup" && !it.isDone }
        assertEquals("2026-01-15", nextOccurrence.dueDate)
    }

    @Test
    fun completingEverySubtaskPromptsAndCompletesParent() {
        val store = buildStore()
        val parentId =
            runBlocking {
                val id = store.createTask(TaskDraft(title = "Release checklist"))!!
                store.addSubtask(store.data.value.items[id]!!, "Run checks")
                id
            }
        val subtaskId = store.subtasks(parentId).first().id
        // The fixture's “Subtask added” snackbar can cover the first toggle on compact screens.
        store.toast.value?.let(store::dismissToast)

        compose.setContent {
            MemryTheme {
                TaskDetailScreen(
                    taskId = parentId,
                    store = store,
                    onBack = {},
                    onOpenTask = {},
                    onOpenNote = {},
                    onOpenJournalDay = null
                )
            }
        }

        compose.onNodeWithTag("tasks.subtask.toggle.$subtaskId").assertIsDisplayed().performClick()
        compose.waitUntil(timeoutMillis = 5_000L) {
            compose.onAllNodesWithTag("tasks.prompt.completeParentNow")
                .fetchSemanticsNodes()
                .isNotEmpty()
        }
        compose.onNodeWithTag("tasks.prompt.completeParentNow").performClick()

        compose.waitUntil(timeoutMillis = 5_000L) {
            store.data.value.items[parentId]?.isDone == true
        }
    }

    @Test
    fun detailTitleEditSurvivesRapidBackOnStoreScope() {
        val store = buildStore()
        val taskId = runBlocking { store.createTask(TaskDraft(title = "Draft title"))!! }
        var showDetail by mutableStateOf(true)

        compose.setContent {
            MemryTheme {
                if (showDetail) {
                    TaskDetailScreen(
                        taskId = taskId,
                        store = store,
                        onBack = { showDetail = false },
                        onOpenTask = {},
                        onOpenNote = {},
                        onOpenJournalDay = null
                    )
                }
            }
        }

        compose.onNodeWithTag("tasks.detail.title").performClick()
        compose.onNodeWithTag("tasks.detail.title").performTextReplacement("Committed on back")
        // Immediately leave detail screen without pressing Done — DisposableEffect commits on store.scope.
        compose.runOnUiThread { showDetail = false }

        compose.waitUntil(timeoutMillis = 5_000L) {
            store.data.value.items[taskId]?.title == "Committed on back"
        }
    }

    @Test
    fun monthCalendarHonorsSundayAndMondayWeekStartIndependently() {
        var weekStartsOn by mutableStateOf(1)
        compose.setContent {
            MemryTheme {
                TaskMonthCalendar(
                    selectedDate = LocalDate.of(2026, 1, 14),
                    today = LocalDate.of(2026, 1, 14),
                    weekStartsOn = weekStartsOn,
                    onSelectDate = {}
                )
            }
        }
        // Jan 14, 2026 is a Wednesday. On Monday-first (col 2) vs Sunday-first (col 3),
        // the day cell shifts right when week start changes from Monday to Sunday.
        val mondayStartLeft =
            compose.onNodeWithTag("tasks.date.calendar.day.2026-01-14").fetchSemanticsNode().boundsInRoot.left
        compose.runOnUiThread { weekStartsOn = 0 }
        compose.waitForIdle()
        val sundayStartLeft =
            compose.onNodeWithTag("tasks.date.calendar.day.2026-01-14").fetchSemanticsNode().boundsInRoot.left
        assertTrue(
            "Expected Wednesday cell to move right under Sunday-first ($sundayStartLeft > $mondayStartLeft)",
            sundayStartLeft > mondayStartLeft
        )
    }

    @Test
    fun uncheckingShowCompletedHidesDoneSectionImmediately() {
        val store = buildStore()
        runBlocking {
            val id = store.createTask(TaskDraft(title = "Completed item"))!!
            store.requestComplete(store.data.value.items[id]!!)
        }

        compose.setContent {
            MemryTheme {
                TaskListScreen(
                    store = store,
                    externalComposerRequest = null,
                    onExternalComposerConsumed = {},
                    onOpenTask = {},
                    onOpenBranch = {},
                    onOpenPathTask = { _, _ -> }
                )
            }
        }

        compose.onNodeWithTag("tasks.group.done").assertIsDisplayed()
        compose.runOnUiThread { store.setShowsCompleted(false) }
        compose.waitUntil(timeoutMillis = 5_000L) {
            compose.onAllNodesWithTag("tasks.group.done").fetchSemanticsNodes().isEmpty()
        }
        compose.runOnUiThread { store.setShowsCompleted(true) }
        compose.waitUntil(timeoutMillis = 5_000L) {
            compose.onAllNodesWithTag("tasks.group.done").fetchSemanticsNodes().isNotEmpty()
        }
    }

    @Test
    fun localDeleteFromDetailPopsOnceAndRemoteDeleteShowsMissingState() {
        val store = buildStore()
        val localId = runBlocking { store.createTask(TaskDraft(title = "Delete locally"))!! }
        val remoteId = runBlocking { store.createTask(TaskDraft(title = "Deleted remotely"))!! }
        var currentTaskId by mutableStateOf<String?>(localId)
        var backCount = 0

        compose.setContent {
            MemryTheme {
                val activeId = currentTaskId
                if (activeId != null) {
                    TaskDetailScreen(
                        taskId = activeId,
                        store = store,
                        onBack = {
                            backCount += 1
                            currentTaskId = null
                        },
                        onOpenTask = {},
                        onOpenNote = {},
                        onOpenJournalDay = null
                    )
                }
            }
        }

        compose.onNodeWithTag("tasks.detail.more").performClick()
        compose.onNodeWithTag("tasks.detail.menu.delete").performClick()
        compose.onNodeWithTag("tasks.detail.delete.confirm").performClick()
        compose.waitUntil(timeoutMillis = 5_000L) { currentTaskId == null }
        compose.waitForIdle()
        assertEquals(1, backCount)

        // Open remoteId and delete it behind the screen's back — must show missing state, not pop.
        compose.runOnUiThread { currentTaskId = remoteId }
        compose.waitUntil(timeoutMillis = 5_000L) {
            compose.onAllNodesWithTag("tasks.detail.title").fetchSemanticsNodes().isNotEmpty()
        }
        runBlocking {
            tasksCore!!.delete(remoteId, promoteSubtasks = false)
            store.refresh()
        }
        compose.waitUntil(timeoutMillis = 5_000L) {
            compose.onAllNodesWithTag("tasks.detail.missing").fetchSemanticsNodes().isNotEmpty()
        }
        compose.onNodeWithTag("tasks.detail.missing").assertIsDisplayed()
        assertEquals(1, backCount)
    }

    @Test
    fun failedDescriptionWriteRetainsDraftAcrossReloadAndRetriesCleanly() {
        val realCore = scratch.vault.tasks(scratch.secureStore).also { tasksCore = it }
        var shouldFail = true
        val flakyCore =
            object : TasksInterface by realCore {
                override fun setDescription(id: String, description: String?): TaskChange {
                    if (shouldFail) error("transient write failure")
                    return realCore.setDescription(id, description)
                }
            }
        val store = buildStore(coreOverride = flakyCore)
        val taskId = runBlocking { store.createTask(TaskDraft(title = "Description retry"))!! }

        compose.setContent {
            MemryTheme {
                TaskDetailScreen(
                    taskId = taskId,
                    store = store,
                    onBack = {},
                    onOpenTask = {},
                    onOpenNote = {},
                    onOpenJournalDay = null
                )
            }
        }

        compose.onNodeWithTag("tasks.detail.description.preview").performClick()
        compose.onNodeWithTag("tasks.detail.description.field").performTextInput("Draft body kept")
        compose.onNodeWithTag("tasks.detail.description.done").performClick()
        compose.waitUntil(timeoutMillis = 5_000L) { store.failure.value != null }

        // Reload from core (which still has null description): draft must stay visible.
        runBlocking { store.refresh() }
        compose.waitForIdle()
        compose.onNodeWithTag("tasks.detail.description.preview").assertTextContains("Draft body kept")

        // Retry after failure clears: opening and pressing Done commits cleanly.
        shouldFail = false
        compose.onNodeWithTag("tasks.detail.description.edit").performClick()
        compose.onNodeWithTag("tasks.detail.description.done").performClick()
        compose.waitUntil(timeoutMillis = 5_000L) {
            store.data.value.items[taskId]?.description == "Draft body kept"
        }
    }

    @Test
    fun openComposerAndDetailDraftSurviveStateRestoration() {
        val store = buildStore()
        val taskId = runBlocking { store.createTask(TaskDraft(title = "Rotate target"))!! }
        val restoration = StateRestorationTester(compose)
        var showDetail by mutableStateOf(false)

        restoration.setContent {
            MemryTheme {
                if (showDetail) {
                    TaskDetailScreen(
                        taskId = taskId,
                        store = store,
                        onBack = {},
                        onOpenTask = {},
                        onOpenNote = {},
                        onOpenJournalDay = null
                    )
                } else {
                    TaskListScreen(
                        store = store,
                        externalComposerRequest = null,
                        onExternalComposerConsumed = {},
                        onOpenTask = {},
                        onOpenBranch = {},
                        onOpenPathTask = { _, _ -> }
                    )
                }
            }
        }

        compose.onNodeWithTag("tasks.addButton").performClick()
        compose.onNodeWithTag("tasks.addTask.title").performTextInput("Survives rotation")
        compose.onNodeWithTag("tasks.addTask.notes").performTextInput("Composer notes")

        restoration.emulateSavedInstanceStateRestore()
        compose.onNodeWithTag("tasks.addTask.sheet").assertIsDisplayed()
        compose.onNodeWithTag("tasks.addTask.title").assertTextContains("Survives rotation")
        compose.onNodeWithTag("tasks.addTask.notes").assertTextContains("Composer notes")

        // Switch to detail screen, start editing description, and restore state.
        compose.runOnUiThread { showDetail = true }
        compose.waitUntil(timeoutMillis = 5_000L) {
            compose.onAllNodesWithTag("tasks.detail.description.preview").fetchSemanticsNodes().isNotEmpty()
        }
        compose.onNodeWithTag("tasks.detail.description.preview").performClick()
        compose.onNodeWithTag("tasks.detail.description.field").performTextInput("Surviving desc")

        restoration.emulateSavedInstanceStateRestore()
        compose.onNodeWithTag("tasks.detail.description.field").assertIsDisplayed()
        compose.onNodeWithTag("tasks.detail.description.field").assertTextContains("Surviving desc")
    }
}
