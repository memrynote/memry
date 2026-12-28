package com.memrynote.app.spike.editor

import androidx.compose.ui.text.TextRange
import com.memrynote.core.InlineRun
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class BlockTextModelTest {
    private fun plain(text: String, marks: List<String> = emptyList()): InlineRun =
        InlineRun(text = text, marks = marks, markAttrs = emptyMap(), target = null)

    @Test
    fun utf8ByteLengthMatchesJdkEncoderAcrossUnicodeAndSurrogates() {
        val samples =
            listOf(
                "",
                "hello world 123",
                "caf\u00E9 \u00FCber \u0436\u0438\u0437\u043D\u044C \u0634\u0643\u0631\u0627",
                "\u4E2D\u6587\u65E5\u672C\u8A9E\uD55C\uAD6D\uC5B4\u20AC\u2192",
                "\uD83D\uDE00\uD83D\uDE80\uD834\uDD1E",
                "\uD83D\uDC68\u200D\uD83D\uDC69\u200D\uD83D\uDC67\u200D\uD83D\uDC66",
                "a\uD83Db",
                "a\uDC00b",
                "\uDC00\uD83D",
                "\uD83D",
                "\uD83D\uDE00\uD83D"
            )
        for (sample in samples) {
            val expected = sample.toByteArray(Charsets.UTF_8).size
            assertEquals("Full utf8ByteLength mismatch for '$sample'", expected, utf8ByteLength(sample))
            for (end in 0..sample.length) {
                val expectedPrefix = sample.substring(0, end).toByteArray(Charsets.UTF_8).size
                assertEquals(
                    "Prefix utf8ByteLength(0..$end) mismatch for '$sample'",
                    expectedPrefix,
                    utf8ByteLength(sample, 0, end)
                )
            }
        }
    }

    @Test
    fun segmentsCoreBytesAndCoreOffsetMatchUtf8WithUnicodeAndMergedChips() {
        val runs =
            listOf(
                plain("Hi \uD83D\uDE80 "),
                InlineRun("caf\u00E9", listOf("hashTag"), mapOf("hashTag.id" to "1"), "caf\u00E9"),
                InlineRun("-\u4E2D", listOf("hashTag"), mapOf("hashTag.id" to "1"), "caf\u00E9"),
                plain(" \u00E9\uD83D\uDE00!", listOf("bold"))
            )
        val segs = BlockTextModel.segments(runs)
        assertEquals(3, segs.size)
        assertEquals("Hi \uD83D\uDE80 ".toByteArray(Charsets.UTF_8).size, segs[0].coreBytes)
        assertEquals("caf\u00E9-\u4E2D".toByteArray(Charsets.UTF_8).size, segs[1].coreBytes)
        assertEquals(" \u00E9\uD83D\uDE00!".toByteArray(Charsets.UTF_8).size, segs[2].coreBytes)
        assertEquals("Hi \uD83D\uDE80 \uFFFC \u00E9\uD83D\uDE00!", BlockTextModel.shownText(runs))

        val shownLen = BlockTextModel.shownText(runs).length
        val expectedBytes =
            listOf(
                0,
                1,
                2,
                3,
                4, // lone high surrogate of rocket -> '?' (1 byte)
                7, // complete rocket (4 bytes)
                8, // space
                8 + "caf\u00E9-\u4E2D".toByteArray(Charsets.UTF_8).size // merged chip
            )
        for (i in expectedBytes.indices) {
            assertEquals("coreOffset($i)", expectedBytes[i], BlockTextModel.coreOffset(runs, i))
        }
        val totalBytes = segs.sumOf { it.coreBytes }
        assertEquals(totalBytes, BlockTextModel.coreOffset(runs, shownLen))
        assertEquals(totalBytes, BlockTextModel.coreOffset(runs, shownLen + 10))
        assertEquals(0, BlockTextModel.coreOffset(runs, -5))
    }

    @Test
    fun marksAtSegmentsMatchesMarksAtRunsAcrossAllOffsetsIncludingEmptyRunsAndChips() {
        val runs =
            listOf(
                plain("abc"),
                plain("", listOf("italic")),
                plain("def", listOf("bold")),
                InlineRun("tag", listOf("hashTag"), emptyMap(), "tag"),
                plain("ghi", listOf("code", "underline")),
                plain("", listOf("strike"))
            )
        val segs = BlockTextModel.segments(runs)
        val shownLen = BlockTextModel.shownText(runs).length

        for (offset in -2..(shownLen + 2)) {
            val fromRuns = BlockTextModel.marksAt(runs, offset)
            val fromSegs = BlockTextModel.marksAt(segs, offset)
            val ref =
                (
                    segs.firstOrNull { offset in it.shownStart until it.shownEnd }
                        ?: segs.lastOrNull { it.shownEnd == offset && !it.isNode }
                    )?.run?.marks?.toSet().orEmpty()
            assertEquals("marksAt(runs, $offset)", ref, fromRuns)
            assertEquals("marksAt(segs, $offset)", ref, fromSegs)
        }

        // Trailing chip at end must not leak chip marks at shownLen.
        val trailingChipRuns = listOf(plain("ok"), InlineRun("chip", listOf("wikiLink"), emptyMap(), "chip"))
        val trailingChipSegs = BlockTextModel.segments(trailingChipRuns)
        assertEquals(emptySet<String>(), BlockTextModel.marksAt(trailingChipRuns, 3))
        assertEquals(emptySet<String>(), BlockTextModel.marksAt(trailingChipSegs, 3))
        assertEquals(TextRange(2, 3), BlockTextModel.chipRange(trailingChipRuns) { "wikiLink" in it.marks })
        assertNull(BlockTextModel.chipRange(trailingChipRuns) { "hashTag" in it.marks })
    }

    @Test
    fun applyEditPreservesSingleRunFastPathMarkBoundaryAndChipIsolation() {
        // Plain single-run append/mid-insert/delete-to-empty.
        val p1 = listOf(plain("hello"))
        assertEquals(listOf(plain("hello!")), BlockTextModel.applyEdit(p1, TextRange(5, 5), "!"))
        assertEquals(listOf(plain("heXlo")), BlockTextModel.applyEdit(p1, TextRange(2, 3), "X"))
        assertEquals(emptyList<InlineRun>(), BlockTextModel.applyEdit(p1, TextRange(0, 5), ""))

        // Inserting at offset 0 of a bold run does NOT inherit bold; inserting at >0 DOES inherit bold.
        val boldOnly = listOf(plain("bold", listOf("bold")))
        val atZero = BlockTextModel.applyEdit(boldOnly, TextRange(0, 0), "pre ")
        assertEquals(listOf(plain("pre "), plain("bold", listOf("bold"))), atZero)
        val atEnd = BlockTextModel.applyEdit(boldOnly, TextRange(4, 4), "!")
        assertEquals(listOf(plain("bold!", listOf("bold"))), atEnd)

        // Inserting immediately adjacent to a chip never inherits chip marks.
        val withChip = listOf(plain("hi "), InlineRun("tag", listOf("hashTag"), emptyMap(), "tag"))
        val afterChip = BlockTextModel.applyEdit(withChip, TextRange(4, 4), "Z")
        assertEquals(emptySet<String>(), BlockTextModel.marksAt(afterChip, 4))
        assertEquals("hi \uFFFCZ", BlockTextModel.shownText(afterChip))
    }
}
