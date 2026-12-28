package com.memrynote.app.features.notes.page

import com.memrynote.core.Block
import com.memrynote.core.NoteSummary
import java.time.LocalDate
import java.time.format.DateTimeParseException
import java.util.Locale

data class WikiTargetParts(val note: String, val heading: String?)

object WikiTargets {
    private const val MD_EXTENSION_LENGTH = 3

    fun split(target: String): WikiTargetParts {
        val raw = target.trim()
        val hash = raw.indexOf('#')
        if (hash < 0) return WikiTargetParts(note = raw, heading = null)
        val noteHalf = raw.substring(0, hash).trim()
        val headingTail = raw.substring(hash + 1)
        val heading = headingTail.substringAfterLast('#').trim()
        return WikiTargetParts(note = noteHalf, heading = heading)
    }

    fun pathKey(noteHalf: String): String? {
        var half = noteHalf.trim().lowercase(Locale.ROOT)
        if (!half.contains('/')) return null
        if (half.startsWith('/')) half = half.drop(1)
        if (half.endsWith(".md")) half = half.dropLast(MD_EXTENSION_LENGTH)
        return half
    }

    fun pathKey(note: NoteSummary): String {
        val folder = note.folderPath?.trim('/').orEmpty()
        val combined = if (folder.isEmpty()) note.title else "$folder/${note.title}"
        return combined.lowercase(Locale.ROOT)
    }

    fun names(target: String, titles: Set<String>, paths: Set<String>): Boolean {
        fun known(half: String): Boolean {
            val path = pathKey(half)
            return if (path != null) path in paths else half.lowercase(Locale.ROOT) in titles
        }
        val parts = split(target)
        if (parts.heading != null && parts.note.isNotEmpty() && known(parts.note)) {
            return true
        }
        return known(target.trim())
    }

    fun headingIndex(heading: String, blocks: List<Block>): Int? {
        val wanted = heading.trim().lowercase(Locale.ROOT)
        if (wanted.isEmpty()) return null
        val index =
            blocks.indexOfFirst { block ->
                block.kind == "heading" &&
                    block.inline.joinToString(separator = "") { it.text }.trim().lowercase(Locale.ROOT) == wanted
            }
        return index.takeIf { it >= 0 }
    }
}

object JournalLink {
    private val ISO_DAY_PATTERN = Regex("""^\d{4}-\d{2}-\d{2}$""")

    fun dateFromWikiTarget(target: String): String? {
        val wanted = target.trim()
        if (isValidDay(wanted)) return wanted
        return dateFromJournalId(wanted)
    }

    fun dateFromJournalId(id: String): String? {
        if (!id.startsWith('j')) return null
        val candidate = id.drop(1)
        return candidate.takeIf(::isValidDay)
    }

    private fun isValidDay(value: String): Boolean {
        if (!ISO_DAY_PATTERN.matches(value)) return false
        return try {
            LocalDate.parse(value)
            true
        } catch (_: DateTimeParseException) {
            false
        }
    }
}
