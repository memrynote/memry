package com.memrynote.app.conformance

import androidx.test.ext.junit.runners.AndroidJUnit4
import com.memrynote.app.testing.ScratchVault
import com.memrynote.app.testing.VectorFiles
import com.memrynote.app.testing.assertEveryCase
import com.memrynote.core.ProjectDraft
import com.memrynote.core.RepeatRule
import com.memrynote.core.isTaskTimeInProgress
import com.memrynote.core.nextRepeatDate
import com.memrynote.core.parseTaskDate
import com.memrynote.core.predictTaskDate
import com.memrynote.core.predictTaskRepeat
import com.memrynote.core.predictTaskTime
import com.memrynote.core.repeatPreview
import com.memrynote.core.taskDueWindowsConformance
import com.memrynote.core.taskFilteringConformance
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.boolean
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.int
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.long
import kotlinx.serialization.json.longOrNull
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith

@RunWith(AndroidJUnit4::class)
class TasksConformanceTest {
    @get:Rule
    val scratch = ScratchVault()

    private val json = Json { ignoreUnknownKeys = true }
    private val parsingRoot: JsonObject by lazy { json.parseToJsonElement(VectorFiles.text("task-parsing")).jsonObject }
    private val filteringRaw: String by lazy { VectorFiles.text("task-filtering") }
    private val filteringRoot: JsonObject by lazy { json.parseToJsonElement(filteringRaw).jsonObject }

    @Test
    fun naturalDateParsingMatchesCommittedVectors() {
        val cases = parsingRoot["naturalDate"]!!.jsonArray.map { it.jsonObject }
        assertTrue("Expected >600 naturalDate cases, got ${cases.size}", cases.size > 600)
        assertEveryCase(cases, {
            "${it["input"]?.jsonPrimitive?.content} @${it["now"]?.jsonPrimitive?.content}"
        }) { c ->
            val input = c["input"]!!.jsonPrimitive.content
            val now = c["now"]!!.jsonPrimitive.content
            val expected = c["expected"]!!.jsonObject
            val actual = parseTaskDate(input = input, now = now)
            if (expected["success"]?.jsonPrimitive?.boolean == true) {
                assertNotNull("Expected date for $input @$now", actual)
                assertEquals(expected["date"]?.jsonPrimitive?.contentOrNull, actual!!.date)
                assertEquals(expected["time"]?.jsonPrimitive?.contentOrNull, actual.time)
                assertEquals(expected["displayText"]?.jsonPrimitive?.contentOrNull, actual.displayText)
            } else {
                assertNull("Expected no date for $input @$now, got $actual", actual)
            }
        }
    }

    @Test
    fun ghostCompletionMatchesCommittedVectors() {
        val completion = parsingRoot["completion"]!!.jsonObject
        val dateCases = completion["date"]!!.jsonArray.map { it.jsonObject }
        assertEveryCase(dateCases, { "date:${it["query"]?.jsonPrimitive?.content}" }) { c ->
            val query = c["query"]!!.jsonPrimitive.content
            val now = c["now"]!!.jsonPrimitive.content
            assertEquals(c["predictDateCompletion"]?.jsonPrimitive?.contentOrNull, predictTaskDate(query, now))
            assertEquals(c["predictTime"]?.jsonPrimitive?.contentOrNull, predictTaskTime(query, now))
            assertEquals(c["isTimeInProgress"]?.jsonPrimitive?.booleanOrNull == true, isTaskTimeInProgress(query, now))
        }
        val repeatCases = completion["repeat"]!!.jsonArray.map { it.jsonObject }
        assertEveryCase(repeatCases, { "repeat:${it["query"]?.jsonPrimitive?.content}" }) { c ->
            val query = c["query"]!!.jsonPrimitive.content
            assertEquals(c["expected"]?.jsonPrimitive?.contentOrNull, predictTaskRepeat(query))
        }
    }

    @Test
    fun recurrenceNextAndPreviewMatchCommittedVectors() {
        val recurrence = parsingRoot["recurrence"]!!.jsonObject
        val configs = recurrence["configs"]!!.jsonObject
        val nextCases = recurrence["next"]!!.jsonArray.map { it.jsonObject }
        assertEveryCase(nextCases, {
            "next:${it["config"]?.jsonPrimitive?.content}@${it["from"]?.jsonPrimitive?.content}"
        }) { c ->
            val name = c["config"]!!.jsonPrimitive.content
            val rule = decodeRule(configs[name]!!.jsonObject)
            val from = c["from"]!!.jsonPrimitive.content
            assertEquals(c["expected"]?.jsonPrimitive?.contentOrNull, nextRepeatDate(rule = rule, from = from))
        }
        val occCases = recurrence["occurrences"]!!.jsonArray.map { it.jsonObject }
        assertEveryCase(occCases, { "occ:${it["config"]?.jsonPrimitive?.content}" }) { c ->
            val name = c["config"]!!.jsonPrimitive.content
            val rule = decodeRule(configs[name]!!.jsonObject)
            val start = c["start"]!!.jsonPrimitive.content
            val count = c["count"]!!.jsonPrimitive.int.toUInt()
            val expected = c["expected"]!!.jsonArray.map { it.jsonPrimitive.content }
            assertEquals(expected, repeatPreview(rule = rule, start = start, count = count))
        }
    }

    @Test
    fun dueWindowsViewsAndCountsMatchCommittedVectors() {
        val section = parsingRoot["dueWindows"]!!.jsonObject
        val actualText = taskDueWindowsConformance(sectionJson = section.toString())
        val actual = json.parseToJsonElement(actualText)
        assertEquals(section["at"], actual)
    }

    @Suppress("LongMethod")
    @Test
    fun quickAddOverRealVaultProjectsMatchesCommittedVectors() {
        val tasks = scratch.vault.tasks(scratch.secureStore)
        try {
            val idsByVectorId = LinkedHashMap<String, String>()
            for (proj in parsingRoot["quickAddProjects"]!!.jsonArray.map { it.jsonObject }) {
                val id =
                    tasks.createProject(
                        ProjectDraft(
                            name = proj["name"]!!.jsonPrimitive.content,
                            description = null,
                            color = null,
                            icon = null,
                            statuses = null
                        )
                    )
                if (proj["isArchived"]?.jsonPrimitive?.booleanOrNull == true) {
                    tasks.setProjectArchived(id = id, archived = true)
                }
                idsByVectorId[proj["id"]!!.jsonPrimitive.content] = id
            }

            val quickAddCases =
                parsingRoot["quickAdd"]!!.jsonArray
                    .map { it.jsonObject }
                    .filter { c ->
                        val input = c["input"]!!.jsonPrimitive.content
                        idsByVectorId.keys.none { key -> key.startsWith("p-") && input.contains("+$key") }
                    }
            assertTrue("Expected quickAdd cases", quickAddCases.isNotEmpty())
            assertEveryCase(quickAddCases, { it["input"]!!.jsonPrimitive.content }) { c ->
                val input = c["input"]!!.jsonPrimitive.content
                val now = c["now"]!!.jsonPrimitive.content
                val expected = c["expected"]!!.jsonObject
                val parsed = tasks.parseQuickAdd(input = input, now = now)
                val expectedProject = expected["projectId"]?.jsonPrimitive?.contentOrNull?.let { idsByVectorId[it] }
                val actualSpans =
                    JsonArray(
                        parsed.spans.map { span ->
                            JsonObject(
                                mapOf(
                                    "start" to JsonPrimitive(span.start.toInt()),
                                    "end" to JsonPrimitive(span.end.toInt()),
                                    "kind" to JsonPrimitive(span.kind)
                                )
                            )
                        }
                    )
                assertEquals(expected["title"]?.jsonPrimitive?.contentOrNull, parsed.title)
                assertEquals(expected["dueDate"]?.jsonPrimitive?.contentOrNull, parsed.dueDate)
                assertEquals(expected["dueTime"]?.jsonPrimitive?.contentOrNull, parsed.dueTime)
                assertEquals(expectedProject, parsed.projectId)
                assertEquals(expected["tags"]?.jsonArray?.map { it.jsonPrimitive.content }.orEmpty(), parsed.tags)
                assertEquals(
                    expected["noteTitles"]?.jsonArray?.map {
                        it.jsonPrimitive.content
                    }.orEmpty(),
                    parsed.noteTitles
                )
                val expectNoRepeat = expected["repeat"] == null || expected["repeat"] is JsonNull
                assertEquals(expectNoRepeat, parsed.repeat == null)
                assertEquals(expected["spans"], actualSpans)
            }
        } finally {
            tasks.close()
        }
    }

    @Test
    fun filteringEverySectionThroughCoreConformanceSeam() {
        val actualText = taskFilteringConformance(fileJson = filteringRaw)
        val actual = json.parseToJsonElement(actualText).jsonObject

        val dimensions = filteringRoot["dimensions"]!!.jsonObject
        val computedDimensions = actual["dimensions"]!!.jsonObject
        assertTrue(dimensions.isNotEmpty())
        for ((name, rawCases) in dimensions) {
            val expected = JsonArray(rawCases.jsonArray.map { it.jsonObject["expected"]!! })
            assertEquals("dimension $name", expected, computedDimensions[name])
        }

        for (section in listOf("sorts", "groups", "applied")) {
            val expected = JsonArray(filteringRoot[section]!!.jsonArray.map { it.jsonObject["expected"]!! })
            assertEquals(section, expected, actual[section])
        }

        val expressions = filteringRoot["expressions"]!!.jsonArray.map { it.jsonObject }
        assertTrue(expressions.isNotEmpty())
        val expectedExpressions =
            JsonArray(
                expressions.map { c ->
                    JsonObject(
                        mapOf(
                            "expected" to c["expected"]!!,
                            "ruleCount" to c["ruleCount"]!!
                        )
                    )
                }
            )
        assertEquals("expressions", expectedExpressions, actual["expressions"])

        val locationCases = filteringRoot["locationOptions"]!!.jsonObject["cases"]!!.jsonArray.map { it.jsonObject }
        assertTrue(locationCases.isNotEmpty())
        val expectedLocations = JsonArray(locationCases.map { it["expected"]!! })
        assertEquals("locationOptions", expectedLocations, actual["locationOptions"])
    }

    private fun decodeRule(obj: JsonObject): RepeatRule = RepeatRule(
        frequency = obj["frequency"]?.jsonPrimitive?.contentOrNull.orEmpty(),
        interval = obj["interval"]?.jsonPrimitive?.longOrNull ?: 1L,
        daysOfWeek = obj["daysOfWeek"]?.takeIf { it !is JsonNull }?.jsonArray?.map { it.jsonPrimitive.long },
        monthlyType = obj["monthlyType"]?.jsonPrimitive?.contentOrNull,
        dayOfMonth = obj["dayOfMonth"]?.jsonPrimitive?.longOrNull,
        weekOfMonth = obj["weekOfMonth"]?.jsonPrimitive?.longOrNull,
        dayOfWeekForMonth = obj["dayOfWeekForMonth"]?.jsonPrimitive?.longOrNull,
        endType = obj["endType"]?.jsonPrimitive?.contentOrNull ?: "never",
        endDate = obj["endDate"]?.jsonPrimitive?.contentOrNull,
        endCount = obj["endCount"]?.jsonPrimitive?.longOrNull,
        completedCount = obj["completedCount"]?.jsonPrimitive?.longOrNull ?: 0L,
        createdAt = obj["createdAt"]?.jsonPrimitive?.contentOrNull
    )
}
