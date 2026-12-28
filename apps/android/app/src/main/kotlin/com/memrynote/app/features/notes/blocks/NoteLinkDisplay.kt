package com.memrynote.app.features.notes.blocks

import com.memrynote.app.features.notes.NoteInlineLabel
import com.memrynote.core.Block
import com.memrynote.core.InlineRun
import com.memrynote.core.NoteProperty
import java.util.Locale
import kotlinx.serialization.SerializationException
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.contentOrNull

data class NoteLinkDisplay(val size: Size = Size.NONE, val cover: Boolean = false, val preview: Boolean = false) {
    enum class Size(val raw: String) {
        NONE("none"),
        SMALL("small"),
        MEDIUM("medium");

        companion object {
            fun fromRaw(raw: String?): Size = entries.firstOrNull { it.raw == raw } ?: NONE
        }
    }

    data class Card(val target: String, val title: String, val display: NoteLinkDisplay) {
        val isBoxed: Boolean
            get() = display.size != Size.NONE
    }

    companion object {
        fun from(run: InlineRun): NoteLinkDisplay = NoteLinkDisplay(
            size = Size.fromRaw(run.markAttrs["wikiLink.size"]),
            cover = flag(run.markAttrs["wikiLink.cover"]),
            preview = flag(run.markAttrs["wikiLink.preview"])
        )

        fun card(block: Block): Card? {
            val meaningful =
                if (block.kind == "paragraph") {
                    block.inline.filter { !(it.marks.isEmpty() && it.text.trim().isEmpty()) }
                } else {
                    emptyList()
                }
            val run = meaningful.singleOrNull()?.takeIf { "wikiLink" in it.marks }
            val target = run?.let { (it.markAttrs["wikiLink.target"] ?: it.target)?.takeIf(String::isNotEmpty) }
            val display = run?.let(::from)?.takeIf { it.size != Size.NONE || it.preview }
            return if (run != null && target != null && display != null) {
                Card(target = target, title = NoteInlineLabel.text(run), display = display)
            } else {
                null
            }
        }

        private fun flag(value: String?): Boolean {
            val lowered = value?.lowercase(Locale.ROOT) ?: return false
            return lowered == "true" || lowered == "1"
        }
    }
}

object NoteLinkPreview {
    private const val DEFAULT_LINES = 3
    private const val DEFAULT_LIMIT = 240
    private val json = Json { ignoreUnknownKeys = true }

    fun description(properties: List<NoteProperty>): String? {
        val property = properties.firstOrNull { it.name == "description" } ?: return null
        val element =
            try {
                json.parseToJsonElement(property.valueJson)
            } catch (_: SerializationException) {
                null
            } catch (_: IllegalArgumentException) {
                null
            }
        return (element as? JsonPrimitive)?.takeIf { it.isString }?.contentOrNull?.trim()?.takeIf { it.isNotEmpty() }
    }

    fun snippet(bodyText: String, lines: Int = DEFAULT_LINES, limit: Int = DEFAULT_LIMIT): String? {
        val cleaned =
            bodyText.lineSequence()
                .map { raw ->
                    var line = raw.trim()
                    while (line.startsWith('#')) {
                        line = line.drop(1)
                    }
                    when {
                        line.startsWith("- ") -> line = line.drop(2)
                        line.startsWith("* ") -> line = line.drop(2)
                    }
                    line.trim()
                }
                .filter { it.isNotEmpty() }
                .take(lines)
                .joinToString(separator = " ")
        return cleaned.takeIf { it.isNotEmpty() }?.take(limit)
    }
}
