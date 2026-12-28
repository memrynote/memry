package com.memrynote.app.features.tasks.composer

import com.memrynote.app.features.tasks.store.CoreTaskParsing
import com.memrynote.app.features.tasks.store.TaskParsing
import com.memrynote.core.ParsedDate
import java.util.Locale

data class QuickAddTrigger(val kind: Kind, val query: String, val start: Int) {
    enum class Kind {
        DATE_PHRASE,
        PRIORITY,
        PROJECT,
        TAG,
        NOTE_LINK,
        REPEAT
    }

    companion object {
        private val everyRegex = Regex("\\bevery\\b", RegexOption.IGNORE_CASE)

        @Suppress("ReturnCount")
        fun detect(value: String): QuickAddTrigger? {
            val linkIndex = value.lastIndexOf("[[")
            if (linkIndex >= 0) {
                val after = value.substring(linkIndex + 2)
                if (!after.contains("]]")) {
                    return QuickAddTrigger(kind = Kind.NOTE_LINK, query = after, start = linkIndex)
                }
            }

            var tokenStart = value.length
            while (tokenStart > 0 && !value[tokenStart - 1].isWhitespace()) {
                tokenStart -= 1
            }
            if (tokenStart < value.length) {
                val sigil = sigilKind(value[tokenStart])
                if (sigil != null) {
                    return QuickAddTrigger(
                        kind = sigil,
                        query = value.substring(tokenStart + 1),
                        start = tokenStart
                    )
                }
            }

            val newline = value.lastIndexOf('\n')
            val lineStart = if (newline < 0) 0 else newline + 1
            val atStart = atTrigger(value, lineStart)
            val everyStart = everyTrigger(value, lineStart)
            if (atStart == null && everyStart == null) return null
            if (atStart != null && atStart > (everyStart ?: -1)) {
                return QuickAddTrigger(
                    kind = Kind.DATE_PHRASE,
                    query = value.substring(atStart + 1),
                    start = atStart
                )
            }
            val foundEvery = everyStart ?: return null
            return QuickAddTrigger(
                kind = Kind.REPEAT,
                query = value.substring(foundEvery),
                start = foundEvery
            )
        }

        private fun sigilKind(ch: Char): Kind? = when (ch) {
            '!' -> Kind.PRIORITY
            '+' -> Kind.PROJECT
            '#' -> Kind.TAG
            else -> null
        }

        private fun atTrigger(value: String, lineStart: Int): Int? {
            val found = value.lastIndexOf('@')
            return when {
                found < lineStart -> null
                found == lineStart -> found
                value[found - 1].isWhitespace() -> found
                else -> null
            }
        }

        private fun everyTrigger(value: String, lineStart: Int): Int? {
            val line = value.substring(lineStart)
            val match = everyRegex.findAll(line).lastOrNull() ?: return null
            return lineStart + match.range.first
        }

        fun replace(value: String, start: Int, replacement: String): String {
            val safeStart = start.coerceIn(0, value.length)
            return value.substring(0, safeStart) + replacement + " "
        }
    }
}

data class QuickAddGhost(val start: Int, val text: String, val remainder: String) {
    fun accept(value: String): String = QuickAddTrigger.replace(value, start = start, replacement = text)

    companion object {
        @Suppress("ReturnCount")
        fun predict(
            value: String,
            trigger: QuickAddTrigger?,
            now: String,
            parsing: TaskParsing = CoreTaskParsing
        ): QuickAddGhost? {
            if (trigger == null) return null
            val completion =
                when (trigger.kind) {
                    QuickAddTrigger.Kind.DATE_PHRASE ->
                        parsing.predictDate(query = trigger.query, now = now)?.let { "@$it" }

                    QuickAddTrigger.Kind.REPEAT ->
                        parsing.predictRepeat(query = trigger.query)

                    QuickAddTrigger.Kind.PRIORITY,
                    QuickAddTrigger.Kind.PROJECT,
                    QuickAddTrigger.Kind.TAG,
                    QuickAddTrigger.Kind.NOTE_LINK -> null
                } ?: return null
            val safeStart = trigger.start.coerceIn(0, value.length)
            val typed = value.substring(safeStart)
            if (completion.length <= typed.length) return null
            if (!completion.lowercase(Locale.ROOT).startsWith(typed.lowercase(Locale.ROOT))) return null
            return QuickAddGhost(
                start = trigger.start,
                text = completion,
                remainder = completion.substring(typed.length)
            )
        }
    }
}

object QuickAddDateHint {
    fun resolve(
        trigger: QuickAddTrigger?,
        now: String,
        previous: ParsedDate?,
        parsing: TaskParsing = CoreTaskParsing
    ): ParsedDate? = if (trigger == null || trigger.kind != QuickAddTrigger.Kind.DATE_PHRASE) {
        null
    } else {
        parsing.parseDate(input = trigger.query, now = now)
            ?: if (parsing.isTimeInProgress(query = trigger.query, now = now)) previous else null
    }
}
