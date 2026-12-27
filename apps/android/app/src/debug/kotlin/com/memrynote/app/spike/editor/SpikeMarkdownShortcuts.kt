package com.memrynote.app.spike.editor

import androidx.compose.ui.text.TextRange
import com.memrynote.core.BlockProp

object SpikeMarkdownShortcuts {
    data class BlockRule(val kind: String, val props: List<BlockProp>, val prefixLength: Int)

    data class MarkRule(
        val mark: String,
        val matchRange: TextRange,
        val contentRange: TextRange,
        val trailing: String = ""
    )

    private val HEADING_REGEX = Regex("^(#{1,6})\\s$")
    private val BULLET_REGEX = Regex("^\\s?[-+*]\\s$")
    private val NUMBERED_REGEX = Regex("^\\s?(\\d+)\\.\\s$")
    private val CHECK_EMPTY_REGEX = Regex("^\\s?\\[\\s*]\\s$")
    private val CHECK_TICKED_REGEX = Regex("^\\s?\\[[Xx]]\\s$")
    private val QUOTE_REGEX = Regex("^[>\"'\u00AB\u00BB\u2018-\u201F\u2039\u203A]\\s$")
    private val CODE_FENCE_REGEX = Regex("^```(.*?)\\s$")
    private val DIVIDER_REGEX = Regex("^(---|\u2014-)$")

    private data class MarkPattern(val mark: String, val regex: Regex, val trailing: String = "")

    private val MARK_PATTERNS =
        listOf(
            MarkPattern("code", Regex("(?:^|[^`])(`([^`]+)`)$")),
            MarkPattern("code", Regex("(?:^|[^`])(`([^`]+)` )$"), trailing = " "),
            MarkPattern("bold", Regex("(?:^|\\s)(\\*\\*(?!\\s+\\*\\*)([^*]+)\\*\\*(?!\\s+\\*\\*))$")),
            MarkPattern("bold", Regex("(?:^|\\s)(__(?!\\s+__)([^_]+)__(?!\\s+__))$")),
            MarkPattern("italic", Regex("(?:^|\\s)(\\*(?!\\s+\\*)([^*]+)\\*(?!\\s+\\*))$")),
            MarkPattern("italic", Regex("(?:^|\\s)(_(?!\\s+_)([^_]+)_(?!\\s+_))$")),
            MarkPattern("strike", Regex("(?:^|\\s)(~~(?!\\s+~~)([^~]+)~~(?!\\s+~~))$"))
        )

    private val BLOCK_MATCHERS: List<(String, String) -> BlockRule?> =
        listOf(
            { before, _ -> matchHeading(before) },
            ::matchBullet,
            ::matchNumbered,
            { before, _ -> matchCheckEmpty(before) },
            { before, _ -> matchCheckTicked(before) },
            { before, _ -> matchQuote(before) },
            { before, _ -> matchCodeFence(before) },
            { before, _ -> matchDivider(before) }
        )

    fun matchBlock(before: String, kind: String): BlockRule? {
        val eligible = kind != "codeBlock" && !before.contains(BlockTextModel.PLACEHOLDER_CHAR)
        return if (!eligible) null else BLOCK_MATCHERS.firstNotNullOfOrNull { it(before, kind) }
    }

    fun matchMark(before: String, kind: String): MarkRule? = if (kind == "codeBlock") {
        null
    } else {
        MARK_PATTERNS.firstNotNullOfOrNull { pattern -> matchMarkPattern(before, pattern) }
    }

    private fun matchMarkPattern(before: String, pattern: MarkPattern): MarkRule? {
        val match = pattern.regex.find(before) ?: return null
        val outer = match.groups[1]
        val content = match.groups[2]
        return if (outer == null || content == null || content.value.isBlank()) {
            null
        } else {
            MarkRule(
                mark = pattern.mark,
                matchRange = TextRange(outer.range.first, outer.range.last + 1),
                contentRange = TextRange(content.range.first, content.range.last + 1),
                trailing = pattern.trailing
            )
        }
    }

    private fun matchHeading(before: String): BlockRule? {
        val match = HEADING_REGEX.find(before) ?: return null
        val level = match.groupValues[1].length
        return BlockRule("heading", listOf(BlockProp("level", level.toString())), before.length)
    }

    private fun matchBullet(before: String, kind: String): BlockRule? =
        if (kind != "heading" && BULLET_REGEX.containsMatchIn(before)) {
            BlockRule("bulletListItem", emptyList(), before.length)
        } else {
            null
        }

    private fun matchNumbered(before: String, kind: String): BlockRule? {
        val match = if (kind != "heading") NUMBERED_REGEX.find(before) else null
        return match?.let {
            val start = it.groupValues[1].toIntOrNull() ?: 1
            val props = if (start == 1) emptyList() else listOf(BlockProp("start", start.toString()))
            BlockRule("numberedListItem", props, before.length)
        }
    }

    private fun matchCheckEmpty(before: String): BlockRule? = if (CHECK_EMPTY_REGEX.containsMatchIn(before)) {
        BlockRule("checkListItem", listOf(BlockProp("checked", "false")), before.length)
    } else {
        null
    }

    private fun matchCheckTicked(before: String): BlockRule? = if (CHECK_TICKED_REGEX.containsMatchIn(before)) {
        BlockRule("checkListItem", listOf(BlockProp("checked", "true")), before.length)
    } else {
        null
    }

    private fun matchQuote(before: String): BlockRule? = if (QUOTE_REGEX.containsMatchIn(before)) {
        BlockRule("quote", emptyList(), before.length)
    } else {
        null
    }

    private fun matchCodeFence(before: String): BlockRule? = CODE_FENCE_REGEX.find(before)?.let { match ->
        val language = match.groupValues[1].trim()
        val props = if (language.isEmpty()) emptyList() else listOf(BlockProp("language", language))
        BlockRule("codeBlock", props, before.length)
    }

    private fun matchDivider(before: String): BlockRule? = if (DIVIDER_REGEX.containsMatchIn(before)) {
        BlockRule("divider", emptyList(), before.length)
    } else {
        null
    }
}
