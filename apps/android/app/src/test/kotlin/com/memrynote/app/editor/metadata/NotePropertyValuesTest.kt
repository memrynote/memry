package com.memrynote.app.editor.metadata

import com.memrynote.core.NoteProperty
import java.time.Instant
import java.time.LocalDate
import java.time.ZoneOffset
import java.util.Locale
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class NotePropertyValuesTest {
    @Test
    fun numericInputCannotSilentlyBecomeAStringOrNonFiniteValue() {
        fun encode(input: String) = NotePropertyJson.encode(input, NotePropertyKind.NUMBER)
        for (invalid in listOf("", "1d", "1e999", "NaN", "Infinity", "0x1p3", "3,5")) {
            assertNull(invalid, encode(invalid))
        }
        assertEquals("1000", encode(" 1e3 "))
        assertEquals("3", encode("+3.00"))
        assertEquals("-1.25", encode("-1.25"))
    }

    @Test
    fun valuesKeepTheirJsonTypesAndEscaping() {
        assertEquals("true", NotePropertyJson.encode("true", NotePropertyKind.CHECKBOX))
        assertEquals("false", NotePropertyJson.encode("yes", NotePropertyKind.CHECKBOX))
        assertEquals("\"42\"", NotePropertyJson.encode("42", null))
        assertEquals("\"https://example.com\"", NotePropertyJson.encode("https://example.com", NotePropertyKind.URL))
        assertEquals("\"a\\\"b\"", NotePropertyJson.encode("a\"b", NotePropertyKind.TEXT))
        assertEquals("""["a","b"]""", NotePropertyJson.encode("a, , b", NotePropertyKind.MULTISELECT))
        assertEquals("""["memry://note/1"]""", NotePropertyJson.encode("memry://note/1", NotePropertyKind.RELATION))
        assertEquals("", NotePropertyJson.decode("null"))
        assertEquals("false", NotePropertyJson.decode("false"))
        assertEquals("2.5", NotePropertyJson.decode("2.5"))
        assertEquals("a, b", NotePropertyJson.decode("""["a","b"]"""))
        assertEquals("{}", NotePropertyJson.decode("{}"))
        assertEquals(emptyList<String>(), NotePropertyJson.strings("[1]"))
    }

    @Test
    fun editorPriorityIsProjectThenRelationThenDeclarationThenValue() {
        fun kind(value: String, type: String? = null, name: String = "field") =
            NotePropertyKind.of(NoteProperty(name, value, type, null, null))
        val link = """["memry://note/a"]"""
        assertEquals(NotePropertyKind.PROJECT, kind(link, "multiselect", "project"))
        assertEquals(NotePropertyKind.RELATION, kind(link, "multiselect"))
        assertEquals(NotePropertyKind.MULTISELECT, kind("[]", "multiselect"))
        assertEquals(NotePropertyKind.TEXT, kind("false", "text"))
        assertEquals(NotePropertyKind.CHECKBOX, kind("false"))
        assertEquals(NotePropertyKind.NUMBER, kind("4.25"))
        assertEquals(NotePropertyKind.DATE, kind("\"2026-12-31\""))
        assertEquals(NotePropertyKind.URL, kind("\"https://example.com\""))
        listOf("null", "[]", "\"4\"", "\"true\"", "\"2025-02-29\"", "\"https:///a\"").forEach {
            assertNull(it, kind(it))
        }
    }

    @Test
    fun calendarDaysRoundTripAtLocalMidnight() {
        val zone = ZoneOffset.ofHours(3)
        val day = LocalDate.of(2024, 2, 29)
        val stored = "2024-02-28T21:00:00.000Z"
        assertEquals(stored, NotePropertyDate.encode(day, zone))
        for (input in listOf("2024-02-29", stored, "2024-02-28T21:00:00", "2024-02-28T21:00:00Z")) {
            assertEquals(day, NotePropertyDate.parse(input, zone))
        }
        assertNull(NotePropertyDate.parse("2023-02-29", zone))
        assertEquals("\"$stored\"", NotePropertyKind.DATE.defaultJson(Instant.parse(stored)))
    }

    @Test
    fun categoriesUseDesktopOrderWithUnknownGroupsLastAndKeepColors() {
        val json = """{"categories":{"z":{"options":["Last"]},"done":{"options":[{"name":"Closed"}]},
            "todo":{"options":[{"value":"Ready","color":"blue"}]},"in_progress":{"options":["Open"]}}}"""
        assertEquals(
            listOf(
                NotePropertyOption("Ready", "blue"),
                NotePropertyOption("Open", null),
                NotePropertyOption("Closed", null),
                NotePropertyOption("Last", null)
            ),
            NotePropertyOption.read(json)
        )
        assertEquals(
            listOf(NotePropertyOption("A", "red")),
            NotePropertyOption.read("""[{"value":"A","color":"red"}]""")
        )
    }

    @Test
    fun storedNamesAndSuggestionsDoNotDependOnTheDeviceLanguage() {
        val before = Locale.getDefault()
        try {
            Locale.setDefault(Locale.forLanguageTag("tr"))
            val all = listOf("IDEAS", "Mine", "WINE")
            assertEquals(listOf("WINE"), NoteTagSuggestions.matching("in", all, listOf("mine")))
            assertEquals("IDEAS", NoteTagSuggestions.commitTarget(" ideas ", all))
            assertEquals("New", NoteTagSuggestions.commitTarget(" New ", all))
            assertNull(NoteTagSuggestions.createCandidate("wine", all, emptyList()))
            assertNull(NoteTagSuggestions.createCandidate("old", all, listOf("OLD")))
            assertEquals("new", NoteTagSuggestions.createCandidate(" new ", all, emptyList()))
            assertEquals(24, NoteTagSuggestions.matching("", (1..40).map(Int::toString), emptyList()).size)
            assertEquals(
                "Multiselect 3",
                NotePropertyKind.MULTISELECT.newName(" ", listOf("Multiselect", "Multiselect 2"))
            )
            assertEquals("project", NotePropertyKind.PROJECT.newName("ignored", emptyList()))
            assertNull(NotePropertyKind.PROJECT.newName("another", listOf("project")))
        } finally {
            Locale.setDefault(before)
        }
    }

    @Test
    fun replacingNamesAndMovingRowsKeepsUnaffectedItemsInOrder() {
        val list = listOf("A", "B", "C")
        assertEquals(list + "D", NoteNames.replacing(null, " D ", list))
        assertEquals(listOf("A", "X", "C"), NoteNames.replacing("B", "X", list))
        assertEquals(listOf("A", "C"), NoteNames.replacing("B", " ", list))
        assertEquals(listOf("C", "A", "B"), PropertyReorder.move(list, 2, 0))
    }
}
