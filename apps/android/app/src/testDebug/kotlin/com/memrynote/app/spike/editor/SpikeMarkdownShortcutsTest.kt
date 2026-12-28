package com.memrynote.app.spike.editor

import androidx.compose.ui.text.TextRange
import com.memrynote.core.BlockProp
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class SpikeMarkdownShortcutsTest {
    private val refHeading = Regex("^(#{1,6})\\s$")
    private val refBullet = Regex("^\\s?[-+*]\\s$")
    private val refNumbered = Regex("^\\s?(\\d+)\\.\\s$")
    private val refCheckEmpty = Regex("^\\s?\\[\\s*]\\s$")
    private val refCheckTicked = Regex("^\\s?\\[[Xx]]\\s$")
    private val refQuote = Regex("^[>\"'\u00AB\u00BB\u2018-\u201F\u2039\u203A]\\s$")
    private val refCodeFence = Regex("^```(.*?)\\s$")
    private val refDivider = Regex("^(---|\u2014-)$")

    private val refMarkPatterns =
        listOf(
            Triple("code", Regex("(?:^|[^`])(`([^`]+)`)$"), ""),
            Triple("code", Regex("(?:^|[^`])(`([^`]+)` )$"), " "),
            Triple("bold", Regex("(?:^|\\s)(\\*\\*(?!\\s+\\*\\*)([^*]+)\\*\\*(?!\\s+\\*\\*))$"), ""),
            Triple("bold", Regex("(?:^|\\s)(__(?!\\s+__)([^_]+)__(?!\\s+__))$"), ""),
            Triple("italic", Regex("(?:^|\\s)(\\*(?!\\s+\\*)([^*]+)\\*(?!\\s+\\*))$"), ""),
            Triple("italic", Regex("(?:^|\\s)(_(?!\\s+_)([^_]+)_(?!\\s+_))$"), ""),
            Triple("strike", Regex("(?:^|\\s)(~~(?!\\s+~~)([^~]+)~~(?!\\s+~~))$"), "")
        )

    private fun refMatchBlock(before: String, kind: String): SpikeMarkdownShortcuts.BlockRule? {
        if (kind == "codeBlock" || before.contains(BlockTextModel.PLACEHOLDER_CHAR)) return null
        refHeading.find(before)?.let {
            return SpikeMarkdownShortcuts.BlockRule(
                "heading",
                listOf(BlockProp("level", it.groupValues[1].length.toString())),
                before.length
            )
        }
        if (kind != "heading" && refBullet.containsMatchIn(before)) {
            return SpikeMarkdownShortcuts.BlockRule("bulletListItem", emptyList(), before.length)
        }
        if (kind != "heading") {
            refNumbered.find(before)?.let {
                val start = it.groupValues[1].toIntOrNull() ?: 1
                val props = if (start == 1) emptyList() else listOf(BlockProp("start", start.toString()))
                return SpikeMarkdownShortcuts.BlockRule("numberedListItem", props, before.length)
            }
        }
        if (refCheckEmpty.containsMatchIn(before)) {
            return SpikeMarkdownShortcuts.BlockRule(
                "checkListItem",
                listOf(BlockProp("checked", "false")),
                before.length
            )
        }
        if (refCheckTicked.containsMatchIn(before)) {
            return SpikeMarkdownShortcuts.BlockRule(
                "checkListItem",
                listOf(BlockProp("checked", "true")),
                before.length
            )
        }
        if (refQuote.containsMatchIn(before)) {
            return SpikeMarkdownShortcuts.BlockRule("quote", emptyList(), before.length)
        }
        refCodeFence.find(before)?.let {
            val lang = it.groupValues[1].trim()
            val props = if (lang.isEmpty()) emptyList() else listOf(BlockProp("language", lang))
            return SpikeMarkdownShortcuts.BlockRule("codeBlock", props, before.length)
        }
        if (refDivider.containsMatchIn(before)) {
            return SpikeMarkdownShortcuts.BlockRule("divider", emptyList(), before.length)
        }
        return null
    }

    private fun refMatchMark(before: String, kind: String): SpikeMarkdownShortcuts.MarkRule? {
        if (kind == "codeBlock") return null
        for ((mark, regex, trailing) in refMarkPatterns) {
            val m = regex.find(before) ?: continue
            val outer = m.groups[1] ?: continue
            val content = m.groups[2] ?: continue
            if (content.value.isBlank()) continue
            return SpikeMarkdownShortcuts.MarkRule(
                mark = mark,
                matchRange = TextRange(outer.range.first, outer.range.last + 1),
                contentRange = TextRange(content.range.first, content.range.last + 1),
                trailing = trailing
            )
        }
        return null
    }

    @Test
    fun allBlockAndMarkPatternsMatchReferenceRegexesExactly() {
        val longPrefix = "The quick brown fox jumps over the lazy dog with **notes** and_words ".repeat(30)
        val samples =
            listOf(
                "",
                "a",
                "#",
                "# ",
                "## ",
                "###### ",
                "####### ",
                "#\t",
                "- ",
                " - ",
                "+ ",
                "* ",
                "1. ",
                " 12. ",
                "12345678901234567890. ",
                "[] ",
                "[ ] ",
                "[   ] ",
                " [] ",
                "[x] ",
                "[X] ",
                " [x] ",
                "> ",
                "\" ",
                "' ",
                "\u00AB ",
                "\u00BB ",
                "\u201C ",
                "\u2039 ",
                "``` ",
                "```kotlin ",
                "```some-very-long-language-identifier-name-beyond-32-chars ",
                "```a# ",
                "```a] ",
                "```a. ",
                "```a- ",
                "---",
                "----",
                "\u2014-",
                "-\u2014",
                "# \uFFFC ",
                "```\uFFFC ",
                "`a`",
                "`code`",
                "`code` ",
                "``code`",
                "hello `code`",
                "hello `code` ",
                "hello ` `",
                "hello ` ` ",
                "`a` `b`",
                "**bold**",
                "hello **bold**",
                "a**bold**",
                "** **",
                "***bold**",
                "**a*b**",
                "foo **a **bar**",
                "__bold__",
                "hello __bold__",
                "foo_bar_baz",
                "a__bold__",
                "__ __",
                "*italic*",
                "hello *italic*",
                "* *",
                "a*b*",
                "_italic_",
                "hello _italic_",
                "_ _",
                "~~strike~~",
                "hello ~~strike~~",
                "a~~strike~~",
                "~~ ~~",
                "~~~strike~~",
                longPrefix + "x",
                longPrefix + " ",
                longPrefix + "**tail**",
                longPrefix + "_tail_",
                longPrefix + "~~tail~~",
                longPrefix + "`tail`",
                longPrefix + "`tail` ",
                longPrefix + "**unclosed*",
                longPrefix + "foo_bar_"
            )

        for (kind in listOf("paragraph", "heading", "bulletListItem", "codeBlock")) {
            for (before in samples) {
                val expectedBlock = refMatchBlock(before, kind)
                val actualBlock = SpikeMarkdownShortcuts.matchBlock(before, kind)
                assertEquals("matchBlock mismatch for kind=$kind before='$before'", expectedBlock, actualBlock)

                val expectedMark = refMatchMark(before, kind)
                val actualMark = SpikeMarkdownShortcuts.matchMark(before, kind)
                assertEquals("matchMark mismatch for kind=$kind before='$before'", expectedMark, actualMark)

                // Whenever either rule matches, canMatchAtEnd must never reject it regardless of split point.
                if (expectedBlock != null || expectedMark != null) {
                    val split = (before.length - 1).coerceAtLeast(0)
                    val prefix = before.substring(0, split)
                    val inserted = before.substring(split)
                    assertTrue(
                        "canMatchAtEnd false negative for kind=$kind before='$before'",
                        SpikeMarkdownShortcuts.canMatchAtEnd(prefix, prefix.length, inserted, kind)
                    )
                }
            }
        }
    }

    @Test
    fun plainKeystrokesAndSpacesAfterWordsAreRejectedByFastGuard() {
        val para = "The quick brown fox jumps over the lazy dog"
        for (ch in 'a'..'z') {
            assertFalse(SpikeMarkdownShortcuts.canMatchAtEnd(para, para.length, ch.toString(), "paragraph"))
            assertNull(SpikeMarkdownShortcuts.matchBlock(para + ch, "paragraph"))
            assertNull(SpikeMarkdownShortcuts.matchMark(para + ch, "paragraph"))
        }
        assertFalse(SpikeMarkdownShortcuts.canMatchAtEnd(para, para.length, " ", "paragraph"))
        assertNotNull(SpikeMarkdownShortcuts.matchBlock("# ", "paragraph"))
        assertNotNull(SpikeMarkdownShortcuts.matchMark("hi **ok**", "paragraph"))
    }
}
