package com.memrynote.app.features.tasks

import androidx.activity.ComponentActivity
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.input.key.Key
import androidx.compose.ui.test.ExperimentalTestApi
import androidx.compose.ui.test.junit4.v2.createAndroidComposeRule
import androidx.compose.ui.test.onAllNodesWithTag
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performKeyInput
import androidx.compose.ui.test.performTextInput
import androidx.compose.ui.test.performTextReplacement
import androidx.compose.ui.test.pressKey
import androidx.test.ext.junit.runners.AndroidJUnit4
import com.memrynote.app.core.CoreExecutor
import com.memrynote.app.core.ErrorMapping
import com.memrynote.app.core.ErrorStrings
import com.memrynote.app.core.Log
import com.memrynote.app.design.MemryTheme
import com.memrynote.app.features.tasks.dates.TaskMonthCalendar
import com.memrynote.app.features.tasks.detail.TaskDetailScreen
import com.memrynote.app.features.tasks.list.TaskListScreen
import com.memrynote.app.features.tasks.store.TaskDraft
import com.memrynote.app.features.tasks.store.TasksStore
import com.memrynote.app.features.tasks.store.addSubtask
import com.memrynote.app.features.tasks.store.createTask
import com.memrynote.app.features.tasks.store.subtasks
import com.memrynote.app.testing.ScratchVault
import com.memrynote.core.Tasks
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

    private fun buildStore(): TasksStore {
        val core = scratch.vault.tasks(scratch.secureStore).also { tasksCore = it }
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

        compose.onNodeWithTag("tasks.subtask.toggle.$subtaskId").performClick()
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
}
