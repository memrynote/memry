package com.memrynote.app.spike.editor

import androidx.compose.ui.text.TextRange
import com.memrynote.core.BlockProp

private const val MIN_BLOCK_LEN = 2
private const val QUOTE_PREFIX_LEN = 2
private const val MAX_DIVIDER_LEN = 3
private const val MIN_SINGLE_MARK_LEN = 3
private const val MIN_TRAILING_CODE_LEN = 4
private const val CODE_FENCE_MIN_LEN = 4
private const val MIN_DOUBLE_MARK_LEN = 5

object SpikeMarkdownShortcuts {
    data class BlockRule(val kind: String, val props: List<BlockProp>, val prefixLength: Int)

    data class MarkRule(
        val mark: String,
        val matchRange: TextRange,
        val contentRange: TextRange,
        val trailing: String = ""
    )

    internal fun canMatchAtEnd(prefix: CharSequence, prefixLen: Int, inserted: String, kind: String): Boolean {
        val totalLen = prefixLen + inserted.length
        return if (kind == "codeBlock" || totalLen < MIN_BLOCK_LEN) {
            false
        } else {
            val last = charAtCombined(prefix, prefixLen, inserted, totalLen - 1)
            when {
                last == '-' -> totalLen <= MAX_DIVIDER_LEN
                last == '`' || last == '*' || last == '_' || last == '~' -> totalLen >= MIN_SINGLE_MARK_LEN
                isRegexWhitespace(last) -> canWhitespaceTrigger(prefix, prefixLen, inserted, totalLen, last)
                else -> false
            }
        }
    }

    fun matchBlock(before: String, kind: String): BlockRule? = when {
        kind == "codeBlock" || before.length < MIN_BLOCK_LEN -> null

        else -> {
            val last = before[before.length - 1]
            when {
                last == '-' -> BlockShortcutMatcher.matchDivider(before)
                isRegexWhitespace(last) -> BlockShortcutMatcher.matchWhitespace(before, kind)
                else -> null
            }
        }
    }

    fun matchMark(before: String, kind: String): MarkRule? =
        if (kind == "codeBlock" || before.length < MIN_SINGLE_MARK_LEN) {
            null
        } else {
            MarkShortcutMatcher.match(before)
        }

    internal fun isRegexWhitespace(ch: Char): Boolean =
        ch == ' ' || ch == '\t' || ch == '\n' || ch == '\r' || ch == '\u000B' || ch == '\u000C'
}

private fun canWhitespaceTrigger(
    prefix: CharSequence,
    prefixLen: Int,
    inserted: String,
    totalLen: Int,
    last: Char
): Boolean {
    val prev = charAtCombined(prefix, prefixLen, inserted, totalLen - 2)
    val trailingCode = last == ' ' && prev == '`' && totalLen >= MIN_TRAILING_CODE_LEN
    val startsFence =
        totalLen >= CODE_FENCE_MIN_LEN &&
            charAtCombined(prefix, prefixLen, inserted, 0) == '`' &&
            charAtCombined(prefix, prefixLen, inserted, 1) == '`' &&
            charAtCombined(prefix, prefixLen, inserted, 2) == '`'
    return trailingCode || BlockShortcutMatcher.isPrecedingChar(prev, totalLen) || startsFence
}

private fun charAtCombined(prefix: CharSequence, prefixLen: Int, inserted: String, index: Int): Char =
    if (index < prefixLen) prefix[index] else inserted[index - prefixLen]

private object BlockShortcutMatcher {
    private val HEADING_REGEX = Regex("^(#{1,6})\\s$")
    private val BULLET_REGEX = Regex("^\\s?[-+*]\\s$")
    private val NUMBERED_REGEX = Regex("^\\s?(\\d+)\\.\\s$")
    private val CHECK_EMPTY_REGEX = Regex("^\\s?\\[\\s*]\\s$")
    private val CHECK_TICKED_REGEX = Regex("^\\s?\\[[Xx]]\\s$")
    private val QUOTE_REGEX = Regex("^[>\"'\u00AB\u00BB\u2018-\u201F\u2039\u203A]\\s$")
    private val CODE_FENCE_REGEX = Regex("^```(.*?)\\s$")

    fun isPrecedingChar(prev: Char, totalLen: Int): Boolean = when (prev) {
        '#', '-', '+', '*', '.', ']' -> true
        else -> totalLen == QUOTE_PREFIX_LEN && isQuoteTriggerChar(prev)
    }

    fun matchWhitespace(before: String, kind: String): SpikeMarkdownShortcuts.BlockRule? {
        val prev = before[before.length - 2]
        val startsFence =
            before.length >= CODE_FENCE_MIN_LEN && before[0] == '`' && before[1] == '`' && before[2] == '`'
        val eligible =
            (isPrecedingChar(prev, before.length) || startsFence) &&
                before.indexOf(BlockTextModel.PLACEHOLDER_CHAR) < 0
        return if (!eligible) {
            null
        } else {
            dispatchRule(before, kind, prev) ?: if (startsFence) matchCodeFence(before) else null
        }
    }

    fun matchDivider(before: String): SpikeMarkdownShortcuts.BlockRule? = if (before == "---" || before == "\u2014-") {
        SpikeMarkdownShortcuts.BlockRule("divider", emptyList(), before.length)
    } else {
        null
    }

    private fun dispatchRule(before: String, kind: String, prev: Char): SpikeMarkdownShortcuts.BlockRule? =
        when (prev) {
            '#' -> matchHeading(before)
            '-', '+', '*' -> matchBullet(before, kind)
            '.' -> matchNumbered(before, kind)
            ']' -> matchCheck(before)
            else -> if (before.length == QUOTE_PREFIX_LEN && isQuoteTriggerChar(prev)) matchQuote(before) else null
        }

    private fun isQuoteTriggerChar(ch: Char): Boolean = ch == '>' ||
        ch == '"' ||
        ch == '\'' ||
        ch == '\u00AB' ||
        ch == '\u00BB' ||
        ch in '\u2018'..'\u201F' ||
        ch == '\u2039' ||
        ch == '\u203A'

    private fun matchHeading(before: String): SpikeMarkdownShortcuts.BlockRule? {
        val match = HEADING_REGEX.find(before) ?: return null
        val level = match.groupValues[1].length
        return SpikeMarkdownShortcuts.BlockRule("heading", listOf(BlockProp("level", level.toString())), before.length)
    }

    private fun matchBullet(before: String, kind: String): SpikeMarkdownShortcuts.BlockRule? =
        if (kind != "heading" && BULLET_REGEX.containsMatchIn(before)) {
            SpikeMarkdownShortcuts.BlockRule("bulletListItem", emptyList(), before.length)
        } else {
            null
        }

    private fun matchNumbered(before: String, kind: String): SpikeMarkdownShortcuts.BlockRule? {
        val match = if (kind != "heading") NUMBERED_REGEX.find(before) else null
        return match?.let {
            val start = it.groupValues[1].toIntOrNull() ?: 1
            val props = if (start == 1) emptyList() else listOf(BlockProp("start", start.toString()))
            SpikeMarkdownShortcuts.BlockRule("numberedListItem", props, before.length)
        }
    }

    private fun matchCheck(before: String): SpikeMarkdownShortcuts.BlockRule? = when {
        CHECK_EMPTY_REGEX.containsMatchIn(before) ->
            SpikeMarkdownShortcuts.BlockRule("checkListItem", listOf(BlockProp("checked", "false")), before.length)

        CHECK_TICKED_REGEX.containsMatchIn(before) ->
            SpikeMarkdownShortcuts.BlockRule("checkListItem", listOf(BlockProp("checked", "true")), before.length)

        else -> null
    }

    private fun matchQuote(before: String): SpikeMarkdownShortcuts.BlockRule? =
        if (QUOTE_REGEX.containsMatchIn(before)) {
            SpikeMarkdownShortcuts.BlockRule("quote", emptyList(), before.length)
        } else {
            null
        }

    private fun matchCodeFence(before: String): SpikeMarkdownShortcuts.BlockRule? =
        CODE_FENCE_REGEX.find(before)?.let { match ->
            val language = match.groupValues[1].trim()
            val props = if (language.isEmpty()) emptyList() else listOf(BlockProp("language", language))
            SpikeMarkdownShortcuts.BlockRule("codeBlock", props, before.length)
        }
}

private object MarkShortcutMatcher {
    private data class MarkPattern(val mark: String, val regex: Regex, val trailing: String = "")

    private val CODE_PATTERN = MarkPattern("code", Regex("(?:^|[^`])(`([^`]+)`)$"))
    private val CODE_TRAILING_SPACE_PATTERN = MarkPattern("code", Regex("(?:^|[^`])(`([^`]+)` )$"), trailing = " ")
    private val BOLD_STAR_PATTERN =
        MarkPattern("bold", Regex("(?:^|\\s)(\\*\\*(?!\\s+\\*\\*)([^*]+)\\*\\*(?!\\s+\\*\\*))$"))
    private val BOLD_UNDER_PATTERN = MarkPattern("bold", Regex("(?:^|\\s)(__(?!\\s+__)([^_]+)__(?!\\s+__))$"))
    private val ITALIC_STAR_PATTERN = MarkPattern("italic", Regex("(?:^|\\s)(\\*(?!\\s+\\*)([^*]+)\\*(?!\\s+\\*))$"))
    private val ITALIC_UNDER_PATTERN = MarkPattern("italic", Regex("(?:^|\\s)(_(?!\\s+_)([^_]+)_(?!\\s+_))$"))
    private val STRIKE_PATTERN = MarkPattern("strike", Regex("(?:^|\\s)(~~(?!\\s+~~)([^~]+)~~(?!\\s+~~))$"))

    fun match(before: String): SpikeMarkdownShortcuts.MarkRule? = when (before[before.length - 1]) {
        '`' -> matchDelimited(before, CODE_PATTERN, '`', delimiterWidth = 1, trailingLen = 0)

        ' ' ->
            if (before.length >= MIN_TRAILING_CODE_LEN && before[before.length - 2] == '`') {
                matchDelimited(before, CODE_TRAILING_SPACE_PATTERN, '`', delimiterWidth = 1, trailingLen = 1)
            } else {
                null
            }

        '*' -> matchDoubleOrSingle(before, '*', BOLD_STAR_PATTERN, ITALIC_STAR_PATTERN)

        '_' -> matchDoubleOrSingle(before, '_', BOLD_UNDER_PATTERN, ITALIC_UNDER_PATTERN)

        '~' ->
            if (before.length >= MIN_DOUBLE_MARK_LEN && before[before.length - 2] == '~') {
                matchDelimited(before, STRIKE_PATTERN, '~', delimiterWidth = 2, trailingLen = 0)
            } else {
                null
            }

        else -> null
    }

    private fun matchDoubleOrSingle(
        before: String,
        delimiter: Char,
        doublePattern: MarkPattern,
        singlePattern: MarkPattern
    ): SpikeMarkdownShortcuts.MarkRule? {
        val doubleMatch =
            if (before.length >= MIN_DOUBLE_MARK_LEN && before[before.length - 2] == delimiter) {
                matchDelimited(before, doublePattern, delimiter, delimiterWidth = 2, trailingLen = 0)
            } else {
                null
            }
        return doubleMatch ?: matchDelimited(before, singlePattern, delimiter, delimiterWidth = 1, trailingLen = 0)
    }

    private fun matchDelimited(
        before: String,
        pattern: MarkPattern,
        delimiter: Char,
        delimiterWidth: Int,
        trailingLen: Int
    ): SpikeMarkdownShortcuts.MarkRule? {
        val closeStart = before.length - trailingLen - delimiterWidth
        val openEnd = before.lastIndexOf(delimiter, closeStart - 1)
        val openStart = openEnd - (delimiterWidth - 1)
        val boundsOk = openEnd >= delimiterWidth - 1 && openEnd < closeStart - 1
        val doubleOk = delimiterWidth != 2 || (boundsOk && before[openStart] == delimiter)
        val valid =
            boundsOk &&
                doubleOk &&
                hasValidOpenBoundary(before, openStart, delimiter) &&
                hasNonWhitespace(before, openEnd + 1, closeStart)
        return if (!valid) {
            null
        } else {
            matchPattern(before, pattern, searchFrom = if (openStart > 0) openStart - 1 else 0)
        }
    }

    private fun hasValidOpenBoundary(before: String, openStart: Int, delimiter: Char): Boolean {
        if (openStart == 0) return true
        val prev = before[openStart - 1]
        return if (delimiter == '`') prev != '`' else SpikeMarkdownShortcuts.isRegexWhitespace(prev)
    }

    private fun hasNonWhitespace(text: String, start: Int, end: Int): Boolean {
        for (i in start until end) {
            if (!text[i].isWhitespace()) return true
        }
        return false
    }

    private fun matchPattern(before: String, pattern: MarkPattern, searchFrom: Int): SpikeMarkdownShortcuts.MarkRule? {
        val match = pattern.regex.find(before, searchFrom) ?: return null
        val outer = match.groups[1]
        val content = match.groups[2]
        return if (outer == null || content == null || content.value.isBlank()) {
            null
        } else {
            SpikeMarkdownShortcuts.MarkRule(
                mark = pattern.mark,
                matchRange = TextRange(outer.range.first, outer.range.last + 1),
                contentRange = TextRange(content.range.first, content.range.last + 1),
                trailing = pattern.trailing
            )
        }
    }
}
