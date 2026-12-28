package com.memrynote.app.features.tasks

import androidx.compose.runtime.saveable.SaverScope
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.LinkAnnotation
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextDecoration
import com.memrynote.app.R
import com.memrynote.app.core.UiText
import com.memrynote.app.design.DraftCommits
import com.memrynote.app.features.tasks.composer.QuickAddGhost
import com.memrynote.app.features.tasks.composer.QuickAddPicksSaver
import com.memrynote.app.features.tasks.composer.QuickAddTrigger
import com.memrynote.app.features.tasks.composer.TaskComposerDraft
import com.memrynote.app.features.tasks.composer.TaskComposerRequest
import com.memrynote.app.features.tasks.composer.TaskComposerValues
import com.memrynote.app.features.tasks.detail.TaskDescriptionMarkdown
import com.memrynote.app.features.tasks.store.DueDateFilterSpec
import com.memrynote.app.features.tasks.store.QuickAddPicks
import com.memrynote.app.features.tasks.store.TaskDates
import com.memrynote.app.features.tasks.store.TaskDueLabel
import com.memrynote.app.features.tasks.store.TaskFilterSpec
import com.memrynote.app.features.tasks.store.TaskListRules
import com.memrynote.app.features.tasks.store.TaskListSection
import com.memrynote.app.features.tasks.store.TaskMeta
import com.memrynote.app.features.tasks.store.TaskParsing
import com.memrynote.app.features.tasks.store.TaskRepeatProgress
import com.memrynote.app.features.tasks.store.TaskSortSpec
import com.memrynote.app.features.tasks.store.TasksTab
import com.memrynote.app.features.tasks.store.TasksTelemetry
import com.memrynote.app.features.tasks.store.TasksViewState
import com.memrynote.core.ParsedDate
import com.memrynote.core.ProjectItem
import com.memrynote.core.QuickAddParse
import com.memrynote.core.RepeatRule
import com.memrynote.core.TaskGroupItem
import com.memrynote.core.TaskItem
import com.memrynote.core.TaskTabCounts
import com.memrynote.core.TaskViewResult
import java.time.LocalDate
import java.util.Locale
import kotlinx.serialization.json.JsonPrimitive
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class TasksPureRulesTest {
    @Test
    fun viewStateJsonRoundTripPreservesUnknownFieldsAndExpression() {
        val json =
            """
            {
              "tab": "next7",
              "projectId": "p1",
              "filters": {
                "search": "ship",
                "priorities": ["urgent", "high"],
                "dueDate": { "type": "custom", "customStart": "2026-01-14", "customEnd": "2026-01-21" },
                "expression": { "op": "and", "rules": [] },
                "unknownFilterKey": true
              },
              "sort": { "field": "priority", "direction": "desc" },
              "collapsedGroups": ["done", "overdue"],
              "hidesCompleted": true,
              "futureField": 42
            }
            """.trimIndent()
        val decoded = TasksViewState.decode(json)
        assertNotNull(decoded)
        assertEquals(TasksTab.NEXT7, decoded?.tab)
        assertEquals("p1", decoded?.projectId)
        assertEquals("ship", decoded?.filters?.search)
        assertEquals(listOf("urgent", "high"), decoded?.filters?.priorities)
        assertEquals(
            DueDateFilterSpec(type = "custom", customStart = "2026-01-14", customEnd = "2026-01-21"),
            decoded?.filters?.dueDate
        )
        assertNotNull(decoded?.filters?.expression)
        assertTrue(decoded?.filters?.isActive == true)
        assertFalse(decoded?.showsCompleted == true)
        assertEquals(setOf("done", "overdue"), decoded?.collapsedGroups)

        val reencoded = TasksViewState.decode(decoded?.toJson().orEmpty())
        assertEquals(decoded, reencoded)
    }

    @Test
    fun sectionsFoldSubtasksOnAllTabAndSurfaceOnDateWindows() {
        val parent = sampleTask(id = "parent", dueDate = "2026-01-14")
        val child = sampleTask(id = "child", parentId = "parent", dueDate = "2026-01-14")
        val overdue = sampleTask(id = "over", dueDate = "2026-01-12")
        val done = sampleTask(id = "done", completedAt = "2026-01-14T10:00:00Z")
        val items = listOf(parent, child, overdue, done).associateBy { it.id }

        assertEquals(listOf("parent"), TaskListRules.rowIds(listOf("parent", "child"), TasksTab.ALL, items))
        assertEquals(listOf("parent", "child"), TaskListRules.rowIds(listOf("parent", "child"), TasksTab.TODAY, items))

        val result =
            TaskViewResult(
                taskIds = listOf("over", "parent", "child"),
                groups = emptyList(),
                doneIds = listOf("done"),
                cardIds = listOf("over", "parent", "done"),
                counts = TaskTabCounts(all = 3u, archived = 0u, today = 3u, tomorrow = 0u, next7 = 3u),
                totalCount = 4u,
                filteredCount = 3u,
                ruleCount = 0u
            )

        val todaySections =
            TaskListRules.sections(
                result = result,
                view = TasksViewState(tab = TasksTab.TODAY, sort = TaskSortSpec(field = "dueDate", direction = "asc")),
                items = items,
                today = "2026-01-14"
            )
        assertEquals(
            listOf(TaskListSection.Kind.OVERDUE, TaskListSection.Kind.FLAT, TaskListSection.Kind.DONE),
            todaySections.map { it.kind }
        )
        assertEquals(listOf("over"), todaySections[0].ids)
        assertEquals(listOf("parent", "child"), todaySections[1].ids)
        assertEquals(listOf("done"), todaySections[2].ids)

        val grouped =
            result.copy(
                groups =
                    listOf(
                        TaskGroupItem(
                            key = "today",
                            labelKey = "dueDate.today",
                            name = null,
                            color = null,
                            variant = null,
                            taskIds = listOf("parent")
                        )
                    )
            )
        val allSections =
            TaskListRules.sections(
                result = grouped,
                view = TasksViewState(tab = TasksTab.ALL, sort = TaskSortSpec(field = "dueDate", direction = "asc")),
                items = items,
                today = "2026-01-14"
            )
        assertEquals(listOf("today", "done"), allSections.map { it.id })
    }

    @Test
    fun hidingCompletedOmitsDoneSectionAndRestoresWhenShown() {
        val open = sampleTask(id = "open", dueDate = "2026-01-14")
        val done = sampleTask(id = "done", completedAt = "2026-01-14T10:00:00Z")
        val items = listOf(open, done).associateBy { it.id }
        val result =
            TaskViewResult(
                taskIds = listOf("open"),
                groups = emptyList(),
                doneIds = listOf("done"),
                cardIds = listOf("open", "done"),
                counts = TaskTabCounts(all = 1u, archived = 0u, today = 1u, tomorrow = 0u, next7 = 1u),
                totalCount = 2u,
                filteredCount = 1u,
                ruleCount = 0u
            )

        val hidden =
            TaskListRules.sections(
                result = result,
                view = TasksViewState(tab = TasksTab.ALL, hidesCompleted = true),
                items = items,
                today = "2026-01-14"
            )
        assertEquals(listOf("flat"), hidden.map { it.id })

        val shown =
            TaskListRules.sections(
                result = result,
                view = TasksViewState(tab = TasksTab.ALL, hidesCompleted = null),
                items = items,
                today = "2026-01-14"
            )
        assertEquals(listOf("flat", "done"), shown.map { it.id })
    }

    @Test
    fun composerAndDraftSaversRoundTripAcrossRecreation() {
        val scope = SaverScope { true }

        val request = TaskComposerRequest(id = "req-1", projectId = "p1", dueDate = "2026-01-15", priority = 3L)
        val savedRequest = with(TaskComposerRequest.NullableSaver) { scope.save(request) }
        assertEquals(request, TaskComposerRequest.NullableSaver.restore(savedRequest!!))
        val savedNull = with(TaskComposerRequest.NullableSaver) { scope.save(null) }
        assertNull(TaskComposerRequest.NullableSaver.restore(savedNull!!))

        val draft =
            TaskComposerDraft(
                notes = "Keep across rotation",
                due = TaskComposerDraft.Due.Set("2026-01-20", "14:30"),
                priority = 4L,
                projectId = "p1",
                statusId = "s1",
                parentId = "parent1",
                tags = listOf("ops", "android"),
                rule = TaskComposerDraft.Rule.Set(sampleRepeatRule("never", null, 0), "due"),
                startDate = "2026-01-14"
            )
        val savedDraft = with(TaskComposerDraft.Saver) { scope.save(draft) }
        assertEquals(draft, TaskComposerDraft.Saver.restore(savedDraft!!))

        val picks = QuickAddPicks(notes = mapOf("spec" to "n1"), projects = mapOf("work" to "p1"))
        val savedPicks = with(QuickAddPicksSaver) { scope.save(picks) }
        assertEquals(picks, QuickAddPicksSaver.restore(savedPicks!!))

        val commits = DraftCommits()
        commits.begin("Original")
        val savedCommits = with(DraftCommits.Saver) { scope.save(commits) }
        val restoredCommits = DraftCommits.Saver.restore(savedCommits!!)!!
        assertTrue(restoredCommits.editing)
        assertEquals("Dirty", restoredCommits.follow(draft = "Dirty", stored = "Original"))
        assertEquals("Dirty", restoredCommits.take(draft = "Dirty", explicit = true))
    }

    @Test
    fun dueLabelTracksMidnightRolloverAndLocaleWithoutChangingStoredKey() {
        val beforeMidnight = TaskDueLabel.make(
            date = "2026-01-14",
            time = "23:30",
            today = "2026-01-14",
            isDone = false,
            is24Hour = true,
            locale = Locale.US
        )
        assertEquals(TaskDueLabel.Tone.TODAY, beforeMidnight?.tone)
        assertEquals("23:30", beforeMidnight?.time)

        val afterMidnight = TaskDueLabel.make(
            date = "2026-01-14",
            time = "23:30",
            today = "2026-01-15",
            isDone = false,
            is24Hour = true,
            locale = Locale.US
        )
        assertEquals(TaskDueLabel.Tone.OVERDUE, afterMidnight?.tone)

        val doneOverdue = TaskDueLabel.make(
            date = "2026-01-14",
            time = null,
            today = "2026-01-15",
            isDone = true,
            locale = Locale.US
        )
        assertEquals(TaskDueLabel.Tone.DONE, doneOverdue?.tone)

        val localizedDe = TaskDates.subtitleDay(LocalDate.of(2026, 1, 14), Locale.GERMANY)
        val localizedUs = TaskDates.subtitleDay(LocalDate.of(2026, 1, 14), Locale.US)
        assertTrue(
            "Expected distinct localized subtitle for DE vs US: $localizedDe vs $localizedUs",
            localizedDe != localizedUs
        )
        assertEquals("2026-01-14", TaskDates.key(LocalDate.of(2026, 1, 14)))
    }

    @Test
    fun taskMetaAndRepeatProgressRespectContextFlags() {
        val rule = sampleRepeatRule(endType = "count", endCount = 5, completedCount = 2)
        assertEquals("3/5", TaskRepeatProgress.text(rule))

        val due = TaskDueLabel.make(
            date = "2026-01-14",
            time = "14:00",
            today = "2026-01-14",
            isDone = false,
            is24Hour = true
        )
        val project =
            ProjectItem(
                id = "p1",
                name = "Work",
                description = null,
                color = "#3b82f6",
                icon = null,
                position = 0L,
                isInbox = false,
                archivedAt = null,
                homeNoteId = null,
                statuses = emptyList()
            )

        val full =
            TaskMeta.make(
                due = due,
                rule = rule,
                isRepeating = true,
                subtasksDone = 1,
                subtasksTotal = 3,
                notes = 2,
                project = project,
                context = TaskMeta.Context(omitsDay = false, showsProject = true, omitsSubtasks = false)
            )
        assertEquals(listOf("due", "repeats", "subtasks", "notes", "project"), full.items.map { it.key })

        val trimmed =
            TaskMeta.make(
                due = TaskDueLabel.make(date = "2026-01-14", time = null, today = "2026-01-14", isDone = false),
                rule = null,
                isRepeating = false,
                subtasksDone = 1,
                subtasksTotal = 3,
                notes = 0,
                project = project,
                context = TaskMeta.Context(omitsDay = true, showsProject = false, omitsSubtasks = true)
            )
        assertTrue(trimmed.isEmpty)
    }

    @Test
    fun quickAddTriggerAndGhostDetectionHandlesSigilsAndDates() {
        assertEquals(
            QuickAddTrigger(kind = QuickAddTrigger.Kind.DATE_PHRASE, query = "tom", start = 9),
            QuickAddTrigger.detect("Buy milk @tom")
        )
        assertEquals(
            QuickAddTrigger(kind = QuickAddTrigger.Kind.PRIORITY, query = "hi", start = 5),
            QuickAddTrigger.detect("Ship !hi")
        )
        assertEquals(
            QuickAddTrigger(kind = QuickAddTrigger.Kind.NOTE_LINK, query = "Road", start = 4),
            QuickAddTrigger.detect("See [[Road")
        )
        assertNull(QuickAddTrigger.detect("See [[Road]]"))

        val fakeParsing =
            object : TaskParsing {
                override fun parseDate(input: String, now: String): ParsedDate? = null

                override fun predictDate(query: String, now: String): String? = if (query == "tom") "tomorrow" else null

                override fun isTimeInProgress(query: String, now: String): Boolean = false

                override fun predictRepeat(query: String): String? = if (query == "every m") "every monday" else null
            }

        val trigger = QuickAddTrigger.detect("Buy milk @tom")
        val ghost = QuickAddGhost.predict("Buy milk @tom", trigger, "2026-01-14T12:00:00", fakeParsing)
        assertNotNull(ghost)
        assertEquals("orrow", ghost?.remainder)
        assertEquals("Buy milk @tomorrow ", ghost?.accept("Buy milk @tom"))
    }

    @Test
    fun composerValuesResolvePrecedenceAndResetForNext() {
        val parse =
            QuickAddParse(
                title = "Ship build",
                dueDate = "2026-01-15",
                dueTime = "10:00",
                priority = 3L,
                projectId = "p-parsed",
                tags = listOf("release"),
                noteTitles = emptyList(),
                repeat = null,
                spans = emptyList()
            )
        val draft =
            TaskComposerDraft(
                notes = "Keep notes",
                due = TaskComposerDraft.Due.Set(date = "2026-01-20", time = "14:00"),
                priority = 4L,
                projectId = "p-draft",
                statusId = "s1",
                parentId = "parent1",
                tags = listOf("android"),
                startDate = "2026-01-14"
            )
        val resolved =
            TaskComposerValues.resolve(
                text = "Ship build @tomorrow !high",
                parse = parse,
                draft = draft,
                request = TaskComposerRequest(projectId = "p-req", dueDate = "2026-01-16"),
                fallbackDue = "2026-01-14",
                resolveProject = { parsed, preferred -> parsed ?: preferred }
            )
        assertEquals("Ship build", resolved.title)
        assertEquals("2026-01-20", resolved.dueDate)
        assertEquals("14:00", resolved.dueTime)
        assertEquals(4L, resolved.priority)
        assertEquals("p-draft", resolved.projectId)
        assertEquals(listOf("release", "android"), resolved.tags)

        val next = draft.resetForNext()
        assertEquals("", next.notes)
        assertEquals(TaskComposerDraft.Due.Set(date = "2026-01-20", time = null), next.due)
        assertEquals("p-draft", next.projectId)
        assertEquals("s1", next.statusId)
        assertEquals("parent1", next.parentId)
        assertNull(next.priority)
        assertTrue(next.tags.isEmpty())
        assertNull(next.startDate)
    }

    @Test
    fun telemetryChangedFieldsAreSortedDeduplicatedAndCapped() {
        val manyFields =
            setOf(
                "tags",
                "dueDate",
                "title",
                "priority",
                "statusId",
                "description",
                "projectId",
                "startDate",
                "parentId",
                "linkedNoteIds"
            )
        val formatted = TasksTelemetry.changedFields(manyFields)
        assertTrue("Expected <= 64 chars, got ${formatted.length}: $formatted", formatted.length <= 64)
        assertTrue(formatted.startsWith("description_dueDate_"))
        assertFalse("modifiedAt" in TasksTelemetry.EDITABLE_FIELDS)
    }

    @Test
    fun descriptionMarkdownRendersInlineConstructsAndPreservesBlockSyntaxVerbatim() {
        val styles = TaskDescriptionMarkdown.Styles(codeBackground = Color.LightGray, linkColor = Color.Blue)

        val rendered =
            TaskDescriptionMarkdown.render(
                "**bold** *it* ~~strike~~ `code` [docs](https://example.com) \\*lit\\*\n# Heading\n- item",
                styles
            )
        assertEquals("bold it strike code docs *lit*\n# Heading\n- item", rendered.text)
        assertTrue(rendered.spanStyles.any { it.item.fontWeight == FontWeight.Bold })
        assertTrue(rendered.spanStyles.any { it.item.fontStyle == FontStyle.Italic })
        assertTrue(rendered.spanStyles.any { it.item.textDecoration == TextDecoration.LineThrough })
        assertTrue(rendered.spanStyles.any { it.item.fontFamily == FontFamily.Monospace })
        val links = rendered.getLinkAnnotations(0, rendered.length)
        assertEquals(1, links.size)
        assertEquals("https://example.com", (links.first().item as LinkAnnotation.Url).url)

        val unclosed = TaskDescriptionMarkdown.render("keep **unclosed and `tick verbatim", styles)
        assertEquals("keep **unclosed and `tick verbatim", unclosed.text)
    }

    @Test
    fun viewStateActiveFilterDetectsExpressionOnly() {
        val exprOnly = TaskFilterSpec(expression = JsonPrimitive("expr"))
        assertTrue(exprOnly.isActive)
        assertFalse(TaskFilterSpec().isActive)
        assertEquals(UiText.Resource(R.string.tasks_tab_today), TaskListRules.tabTitle(TasksTab.TODAY))
    }

    private fun sampleTask(
        id: String,
        parentId: String? = null,
        dueDate: String? = null,
        completedAt: String? = null
    ): TaskItem = TaskItem(
        id = id,
        projectId = "p1",
        statusId = "s1",
        statusType = if (completedAt != null) "done" else "todo",
        parentId = parentId,
        title = "Task $id",
        description = null,
        priority = 0L,
        position = 0L,
        dueDate = dueDate,
        dueTime = null,
        startDate = null,
        repeat = null,
        repeatFrom = null,
        isRepeating = false,
        sourceNoteId = null,
        linkedNoteIds = emptyList(),
        linkedCanvasIds = emptyList(),
        tags = emptyList(),
        completedAt = completedAt,
        archivedAt = null,
        createdAt = "2026-01-14T08:00:00Z",
        modifiedAt = "2026-01-14T08:00:00Z",
        isDone = completedAt != null
    )

    private fun sampleRepeatRule(endType: String, endCount: Long?, completedCount: Long): RepeatRule = RepeatRule(
        frequency = "daily",
        interval = 1L,
        daysOfWeek = null,
        monthlyType = null,
        dayOfMonth = null,
        weekOfMonth = null,
        dayOfWeekForMonth = null,
        endType = endType,
        endDate = null,
        endCount = endCount,
        completedCount = completedCount,
        createdAt = null
    )
}
