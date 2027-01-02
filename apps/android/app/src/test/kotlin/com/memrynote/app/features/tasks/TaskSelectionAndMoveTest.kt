package com.memrynote.app.features.tasks

import androidx.datastore.preferences.core.PreferenceDataStoreFactory
import com.memrynote.app.core.UiText
import com.memrynote.app.features.reminders.ReminderPresets
import com.memrynote.app.features.tasks.list.TaskListDrag
import com.memrynote.app.features.tasks.list.TaskSelection
import com.memrynote.app.features.tasks.list.selectRange
import com.memrynote.app.features.tasks.store.TaskDueBucket
import com.memrynote.app.features.tasks.store.TaskListMove
import com.memrynote.app.features.tasks.store.TaskListOrders
import com.memrynote.app.features.tasks.store.TaskListRow
import com.memrynote.app.features.tasks.store.TaskListSection
import com.memrynote.app.features.tasks.store.TaskReorder
import java.io.File
import java.time.Instant
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder

class TaskSelectionAndMoveTest {
    @get:Rule
    val temp = TemporaryFolder()

    private val roots = listOf("a", "b", "c", "d")
    private val rows = roots.map { TaskListRow(it, 0) }.toMutableList().apply { add(1, TaskListRow("child", 1)) }

    @Test
    fun rangeExtendsButAllReplacesAndEmptyPagesDoNotClear() {
        val prior = setOf("hidden")
        for ((from, to) in listOf("b" to "d", "d" to "b")) {
            assertEquals(prior + listOf("b", "c", "d"), prior.selectRange(from, to, roots))
        }
        for (anchor in listOf(null, "gone")) assertEquals(prior + "c", prior.selectRange(anchor, "c", roots))
        val selection = TaskSelection("one", prior)
        selection.toggleAll(emptyList())
        assertEquals(prior, selection.ids)
        selection.toggleAll(roots)
        assertEquals(roots.toSet(), selection.ids)
        selection.toggleAll(roots)
        assertEquals(emptySet<String>(), selection.ids)
    }

    @Test
    fun selectedRootsTravelTogetherAndSubtasksAreNotPositions() {
        val selected = setOf("a", "child", "c", "elsewhere")
        assertEquals(listOf("b", "d", "a", "c"), TaskReorder.topLevelOrder(rows, 0, 5, selected))
        assertEquals(listOf("d", "a", "b", "c"), TaskReorder.topLevelOrder(rows, 4, 0, selected))
        assertEquals(roots, TaskReorder.topLevelOrder(rows, 1, 5, emptySet()))
    }

    @Test
    fun dropUsesOriginalIndicesInBothDirectionsAndRejectsNonDateTargets() {
        val title = UiText.Literal("Today")
        val today = TaskListSection("today", TaskListSection.Kind.GROUP, title, null, 4, false, rows)
        val tomorrow = today.copy(id = "tomorrow", rows = listOf(TaskListRow("e", 0)))
        val overdue = tomorrow.copy(id = "overdue", rows = listOf(TaskListRow("f", 0)))
        val items = TaskListDrag(listOf(today, tomorrow, overdue)).items
        fun move(from: Int, to: Int, sort: String = "dueDate") = TaskListMove.resolve(items, from, to, sort)
        assertEquals(TaskListMove.Reorder(today, 0, 3), move(1, 3))
        assertEquals(TaskListMove.Reorder(today, 2, 0), move(3, 1))
        assertEquals(TaskListMove.Reschedule(TaskDueBucket.TOMORROW, title, "a"), move(1, 7))
        for (invalid in listOf(move(0, 1), move(1, 6), move(2, 7), move(1, 9), move(1, 7, "priority"))) {
            assertEquals(TaskListMove.None, invalid)
        }
        assertEquals(
            listOf("today", "tomorrow", "in 3 days", "in 14 days", null),
            TaskDueBucket.entries.map {
                it.phrase
            }
        )
    }

    @Test
    fun orderSurvivesRereadAndAppendsNewRowsWithoutCrossingVaults() = runTest {
        val prefs = PreferenceDataStoreFactory.create(scope = backgroundScope) {
            File(temp.root, "tasks.preferences_pb")
        }
        TaskListOrders.apply(prefs, "one", "today", listOf("c", "gone", "a"))
        TaskListOrders.apply(prefs, "one", "later", listOf("b"))
        TaskListOrders.apply(prefs, "two", "today", listOf("d"))
        assertEquals(listOf("c", "a", "b", "d"), TaskListOrders.read(prefs, "one").ordered(roots, "today"))
        assertEquals(listOf("d", "a", "b", "c"), TaskListOrders.read(prefs, "two").ordered(roots, "today"))
    }

    @Test
    fun reminderWritesUseUtcMillisecondsEvenOnTheSecond() {
        assertEquals("2027-02-01T09:00:00.000Z", ReminderPresets.iso(Instant.parse("2027-02-01T09:00:00Z")))
    }
}
