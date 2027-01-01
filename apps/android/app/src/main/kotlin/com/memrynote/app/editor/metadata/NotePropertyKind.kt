package com.memrynote.app.editor.metadata

import androidx.annotation.StringRes
import com.memrynote.app.R
import com.memrynote.core.NoteProperty
import java.net.URI
import java.net.URISyntaxException
import java.time.Instant
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.doubleOrNull

enum class NotePropertyKind(val label: String, @StringRes val display: Int) {
    TEXT("Text", R.string.notes_metadata_kind_text),
    NUMBER("Number", R.string.notes_metadata_kind_number),
    DATE("Date", R.string.notes_metadata_kind_date),
    CHECKBOX("Checkbox", R.string.notes_metadata_kind_checkbox),
    URL("URL", R.string.notes_metadata_kind_url),
    STATUS("Status", R.string.notes_metadata_kind_status),
    SELECT("Select", R.string.notes_metadata_kind_select),
    MULTISELECT("Multiselect", R.string.notes_metadata_kind_multiselect),
    RELATION("Relation", R.string.notes_metadata_kind_relation),
    PROJECT("Project", R.string.notes_metadata_kind_project);

    val wire = name.lowercase()
    val needsDefinition get() = this == STATUS || this == SELECT || this == MULTISELECT

    fun defaultJson(now: Instant = Instant.now()): String = when (this) {
        TEXT, URL -> "\"\""
        NUMBER -> "0"
        CHECKBOX -> "false"
        DATE -> JsonPrimitive(NotePropertyDate.format(now)).toString()
        STATUS, SELECT -> "null"
        MULTISELECT, RELATION, PROJECT -> "[]"
    }

    fun newName(typed: String, existing: List<String>): String? {
        if (this == PROJECT) return wire.takeUnless { it in existing }
        val base = typed.trim().ifEmpty { label }
        return if (base !in existing) {
            base
        } else {
            generateSequence(2) { it + 1 }
                .map { "$base $it" }.first { it !in existing }
        }
    }

    companion object {
        fun of(property: NoteProperty): NotePropertyKind? {
            val values = NotePropertyJson.strings(property.valueJson)
            return when {
                property.name == PROJECT.wire -> PROJECT
                values.isNotEmpty() && values.all { it.startsWith("memry://") } -> RELATION
                else -> entries.find { it.wire == property.typeName } ?: infer(property.valueJson)
            }
        }

        private fun infer(json: String): NotePropertyKind? {
            val value = NotePropertyJson.parse(json) as? JsonPrimitive ?: return null
            return when {
                !value.isString && value.booleanOrNull != null -> CHECKBOX
                !value.isString && value.doubleOrNull != null -> NUMBER
                NotePropertyDate.isIso(value.content) -> DATE
                isWebUrl(value.content) -> URL
                else -> null
            }
        }

        private fun isWebUrl(text: String): Boolean = try {
            val uri = URI(text)
            uri.host != null && uri.scheme?.lowercase() in setOf("http", "https")
        } catch (_: URISyntaxException) {
            false
        }
    }
}
