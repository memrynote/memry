package com.memrynote.app.editor.metadata

import java.time.Instant
import java.time.LocalDate
import java.time.ZoneId
import java.time.format.DateTimeFormatterBuilder
import java.time.format.DateTimeParseException
import java.util.Locale
import kotlin.math.abs
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.contentOrNull

object NotePropertyDate {
    private val iso = Regex("""\d{4}-\d{2}-\d{2}(T\d{2}:\d{2}:\d{2}(\.\d{3})?Z?)?""")
    private val utc = DateTimeFormatterBuilder().appendInstant(3).toFormatter(Locale.ROOT)

    fun format(instant: Instant): String = utc.format(instant)

    fun encode(day: LocalDate, zone: ZoneId): String = format(day.atStartOfDay(zone).toInstant())

    fun isIso(text: String): Boolean = iso.matches(text) && parse(text) != null

    fun parse(text: String, zone: ZoneId = ZoneId.systemDefault()): LocalDate? = try {
        val raw = text.trim()
        if ('T' !in raw) {
            LocalDate.parse(raw)
        } else {
            val instant = if (raw.endsWith('Z') || '+' in raw || '-' in raw.substringAfter('T')) raw else raw + "Z"
            Instant.parse(instant).atZone(zone).toLocalDate()
        }
    } catch (_: DateTimeParseException) {
        null
    }
}

object NotePropertyJson {
    private val decimal = Regex("""[+-]?\d+(\.\d+)?([eE][+-]?\d+)?""")
    private const val INTEGER_LIMIT = 1e15

    fun parse(json: String): JsonElement? = try {
        Json.parseToJsonElement(json)
    } catch (_: IllegalArgumentException) {
        null
    }

    fun strings(json: String): List<String> {
        val values = (parse(json) as? JsonArray).orEmpty()
        return values.map { (it as? JsonPrimitive)?.takeIf { item -> item.isString }?.content ?: return emptyList() }
    }

    fun array(values: List<String>): String = JsonArray(values.map(::JsonPrimitive)).toString()

    fun encode(input: String, kind: NotePropertyKind?): String? = when (kind) {
        NotePropertyKind.NUMBER -> number(input.trim())

        NotePropertyKind.CHECKBOX -> (input == "true").toString()

        NotePropertyKind.RELATION, NotePropertyKind.MULTISELECT, NotePropertyKind.PROJECT ->
            array(input.split(',').map(String::trim).filter(String::isNotEmpty))

        NotePropertyKind.TEXT, NotePropertyKind.URL, NotePropertyKind.DATE,
        NotePropertyKind.SELECT, NotePropertyKind.STATUS, null -> JsonPrimitive(input).toString()
    }

    private fun number(raw: String): String? {
        val value = raw.takeIf(decimal::matches)?.toDoubleOrNull()?.takeIf(Double::isFinite) ?: return null
        return if (abs(value) < INTEGER_LIMIT && value == value.toLong().toDouble()) {
            value.toLong().toString()
        } else {
            value.toString()
        }
    }

    fun decode(json: String): String = when (val value = parse(json)) {
        JsonNull -> ""
        is JsonPrimitive -> value.content
        is JsonArray -> value.joinToString(", ") { (it as? JsonPrimitive)?.content ?: it.toString() }
        is JsonObject, null -> json
    }
}

data class NotePropertyOption(val value: String, val color: String?) {
    companion object {
        private val categoryOrder = listOf("todo", "in_progress", "done")

        fun read(json: String?): List<NotePropertyOption> {
            val root = json?.let(NotePropertyJson::parse)
            if (root is JsonArray) return options(root)
            val categories = ((root as? JsonObject)?.get("categories") as? JsonObject).orEmpty()
            return (categoryOrder + (categories.keys - categoryOrder.toSet()).sorted()).flatMap { key ->
                options((categories[key] as? JsonObject)?.get("options") as? JsonArray)
            }
        }

        private fun options(items: JsonArray?): List<NotePropertyOption> = items.orEmpty().mapNotNull { item ->
            val obj = item as? JsonObject
            val value = ((obj?.get("value") ?: obj?.get("name") ?: item) as? JsonPrimitive)
                ?.takeIf { it.isString }?.content ?: return@mapNotNull null
            NotePropertyOption(value, (obj?.get("color") as? JsonPrimitive)?.contentOrNull)
        }
    }
}
