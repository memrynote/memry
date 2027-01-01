package com.memrynote.app.features.tasks

import com.memrynote.app.features.tasks.filters.FilterLabels
import com.memrynote.app.features.tasks.filters.toggled
import com.memrynote.app.features.tasks.store.DueDateFilterSpec
import com.memrynote.app.features.tasks.store.FilterPreset
import com.memrynote.app.features.tasks.store.SavedFilterConfig
import com.memrynote.app.features.tasks.store.TaskFilterNode
import com.memrynote.app.features.tasks.store.TaskFilterSpec
import com.memrynote.app.features.tasks.store.TasksTab
import com.memrynote.app.features.tasks.store.TasksViewState
import com.memrynote.app.features.tasks.store.openingTab
import com.memrynote.app.features.tasks.store.seededWithRules
import com.memrynote.app.features.tasks.store.validFilterName
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonPrimitive
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class TaskFiltersTest {
    @Test
    fun pathEditAndDeleteKeepOpaqueSiblingsAndParentMetadata() {
        val raw = """{"match":"all","version":3,"rules":[false,{"match":"any","rules":[
            {"field":"priority","op":"any","values":["high",7],"extra":null},
            {"field":"future","values":[{"kind":true}]}]}]}"""
        val root = TaskFilterNode(Json.parseToJsonElement(raw))
        val edited = root.updating(listOf(1, 0)) { it.with("op", JsonPrimitive("none")) }
        assertEquals(Json.parseToJsonElement(raw.replace("\"op\":\"any\"", "\"op\":\"none\"")), edited?.json)
        val deleted = edited?.updating(listOf(1, 0)) { null }
        assertEquals("future", deleted?.rules?.last()?.rules?.single()?.field)
        assertEquals(root, root.updating(listOf(9)) { null })
    }

    @Test
    fun chipSeedingKeepsSearchAndCompletionAndNormalizesInclusiveRangeOnce() {
        val filters = TaskFilterSpec(
            search = "archive",
            completion = "all",
            dueDate = DueDateFilterSpec("custom", "2026-10-31T00:00:00Z", "2026-11-01"),
            noteIds = listOf("note")
        )
        val seeded = filters.seededWithRules()
        val rules = Json.parseToJsonElement(
            """{"match":"all","rules":[
                {"field":"due","op":"is","values":["custom"],"dueStart":"2026-10-31","dueEnd":"2026-11-01"},
                {"field":"location","op":"any","folderPaths":[],"noteIds":["note"]}]}"""
        )
        assertEquals(TaskFilterSpec(search = "archive", completion = "all", expression = rules), seeded)
        assertEquals(seeded, seeded.seededWithRules())
    }

    @Test
    fun desktopSavedFilterKeepsLocationAndSortAndReadsBothRangeSpellings() {
        val desktop = """{"filters":{"search":"review","projectIds":["orbit"],"priorities":["urgent"],
            "tags":["team"],"dueDate":{"type":"custom","customStart":"2026-01-14T00:00:00.000Z",
            "customEnd":"2026-01-15T00:00:00.000Z"},"statusIds":["open"],"completion":"all",
            "repeatType":"repeating","hasTime":"with-time","folderPaths":["Work"],"noteIds":["brief"]},
            "sort":{"field":"priority","direction":"desc"},"starred":false}"""
        for (sample in listOf(desktop, desktop.replace("T00:00:00.000Z", ""))) {
            val config = SavedFilterConfig.decode(sample)
            assertEquals(Json.parseToJsonElement(sample), Json.parseToJsonElement(config.toJson()))
            val expression = config.filters.seededWithRules().expression
            val due = TaskFilterNode(requireNotNull(expression)).rules.single { it.field == "due" }
            assertEquals("2026-01-14", due.text("dueStart"))
            assertEquals("2026-01-15", due.text("dueEnd"))
        }
    }

    @Test
    fun summaryGroupsAlternativesAndSkipsUnreadableLeavesWithoutEditingThem() {
        val labels = FilterLabels(
            fields = mapOf("priority" to "Priority", "tags" to "Tags"),
            choices = mapOf("priority" to mapOf("urgent" to "Urgent")),
            operators = emptyMap(),
            matches = emptyMap(),
            and = "and",
            or = "or",
            not = "not %1\$s"
        )
        val group = TaskFilterNode.group("any")
            .append(TaskFilterNode.rule("tags").withValues("values", listOf("home")))
            .append(TaskFilterNode.rule("tags").withValues("values", listOf("work")))
        val root = TaskFilterNode.group()
            .append(TaskFilterNode.rule("priority").withValues("values", listOf("urgent")))
            .append(group)
            .append(TaskFilterNode(Json.parseToJsonElement("""{"field":"unknown","values":[true]}""")))
        assertEquals("Priority Urgent and ( Tags home or Tags work )", labels.summary(root))
    }

    @Test
    fun tagTogglesIgnoreCaseAndLeaveStaleSelectionsAvailable() {
        assertEquals(listOf("old"), listOf("Work", "old").toggled("work", ignoreCase = true))
        assertEquals(listOf("old", "Work"), listOf("old").toggled("Work", ignoreCase = true))
    }

    @Test
    fun highPresetIgnoresPriorityOrderAndCompletionButNotSearch() {
        val spec = TaskFilterSpec(priorities = listOf("high", "urgent"), completion = "all")
        assertTrue(FilterPreset.HIGH.matches(spec))
        assertFalse(FilterPreset.HIGH.matches(spec.copy(search = "urgent")))
    }

    @Test
    fun filterNameLimitCountsUtf16AfterTrimming() {
        val limit = "🌱".repeat(50)
        assertTrue(validFilterName(" $limit "))
        assertFalse(validFilterName(limit + "x"))
        assertFalse(validFilterName("  "))
    }

    @Test
    fun defaultViewDoesNotReplaceAnExplicitScopeOrOpenArchive() {
        assertEquals(TasksTab.NEXT7, openingTab(TasksViewState(), "next7"))
        assertNull(openingTab(TasksViewState(projectId = "inbox"), "today"))
        assertNull(openingTab(TasksViewState(), "archived"))
        assertNull(openingTab(TasksViewState(), "future"))
    }
}
