package com.memrynote.app.spike.editor

import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.TextRange
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.sp
import com.memrynote.app.spike.editor.b.EditTextSpanTracker
import com.memrynote.app.spike.editor.b.EditTextStyleTracker
import com.memrynote.core.InlineRun
import java.util.concurrent.CountDownLatch
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class SpikeEventLogAndDecoratorTest {
    private val refTagRegex = Regex("(?<=^|\\s)#[A-Za-z][A-Za-z0-9_-]*")

    @Test
    fun spikeEventLogDedupsSnapshotsAndIsThreadSafeUnderConcurrentWrites() {
        val log = SpikeEventLog()
        log.recordEmitted("blk-1", "hello", TextRange(5), null)
        log.recordEmitted("blk-1", "hello", TextRange(5), null)
        log.recordEmitted("blk-1", "hello", TextRange(5), TextRange(0, 5))
        assertEquals(2, log.emitted.size)
        assertEquals(2, log.emittedFor("blk-1").size)
        assertEquals(0, log.emittedFor("blk-2").size)

        log.recordProposed("blk-1", ProposedChange(TextRange(0, 0), "#", false), handled = true)
        assertEquals(1, log.proposedFor("blk-1").size)
        assertTrue(log.formatEmittedLog().contains("block=blk-1"))
        assertTrue(log.formatProposedLog().contains("handled=true"))

        log.clear()
        assertTrue(log.emitted.isEmpty())
        assertTrue(log.proposed.isEmpty())

        val threads = 4
        val perThread = 500
        val pool = Executors.newFixedThreadPool(threads)
        val start = CountDownLatch(1)
        val done = CountDownLatch(threads)
        try {
            repeat(threads) { tid ->
                pool.execute {
                    start.await()
                    for (i in 0 until perThread) {
                        log.recordEmitted("blk-$tid", "v-$tid-$i", TextRange(i), null)
                        log.recordProposed("blk-$tid", ProposedChange(TextRange(i), "x", false), false)
                        if (i % 50 == 0) {
                            log.emitted
                            log.proposed
                        }
                    }
                    done.countDown()
                }
            }
            start.countDown()
            assertTrue(done.await(10, TimeUnit.SECONDS))
        } finally {
            pool.shutdownNow()
        }
        assertEquals(threads * perThread, log.emitted.size)
        assertEquals(threads * perThread, log.proposed.size)
    }

    @Test
    fun hashTagDecoratorMatchesReferenceRegexExactlyAndSkipsCodeMarks() {
        val style =
            BlockFieldStyle(
                text = TextStyle(fontSize = 16.sp),
                ink = Color.Black,
                align = TextAlign.Start,
                source = false,
                decorators = listOf(SpikeSession.HASH_TAG_DECORATOR)
            )
        val samples =
            listOf(
                "",
                "plain paragraph without any hash sign",
                "#start middle #tag_1 #tag-2 #A #end",
                "foo#notatag #123 # ##double #\t#afterTab\n#afterNewline",
                "#a #b #c #",
                "code #ignored and #kept"
            )
        for (sample in samples) {
            val ignoredAt = sample.indexOf("#ignored")
            val codeRange = if (ignoredAt >= 0) ignoredAt until (ignoredAt + 8) else -1..-1
            val marksAt: (Int) -> Set<String> = { idx -> if (idx in codeRange) setOf("code") else emptySet() }

            val expected =
                refTagRegex.findAll(sample).mapNotNull { match ->
                    val start = match.range.first
                    if ("code" in marksAt(start)) return@mapNotNull null
                    BlockDecoration(
                        range = TextRange(start, match.range.last + 1),
                        color = style.ink,
                        background = style.ink.copy(alpha = 0.14f),
                        pill = true,
                        tap = BlockTapTarget.Tag(match.value.removePrefix("#"))
                    )
                }.toList()

            val actual = SpikeSession.HASH_TAG_DECORATOR.decorate(sample, marksAt, style)
            assertEquals("HASH_TAG_DECORATOR mismatch for '$sample'", expected, actual)
        }
    }

    @Test
    fun blockEditTextStyleAndSpanTrackersSkipIdempotentUpdatesAndResetCleanly() {
        val baseStyle =
            BlockFieldStyle(
                text = TextStyle(fontSize = 16.sp, lineHeight = 24.sp, fontWeight = FontWeight.Normal),
                ink = Color.Black,
                align = TextAlign.Start,
                source = false,
                decorators = listOf(SpikeSession.HASH_TAG_DECORATOR)
            )

        val styleTracker = EditTextStyleTracker()
        val firstDiff = styleTracker.diffAndCommit(baseStyle)
        assertNotNull(firstDiff)
        assertTrue(firstDiff!!.anyChanged)

        // Identical style (even a new BlockFieldStyle instance) must be a no-op.
        assertNull(styleTracker.diffAndCommit(baseStyle.copy()))

        // Changing only ink flags only inkChanged.
        val inkDiff = styleTracker.diffAndCommit(baseStyle.copy(ink = Color.Red))
        assertNotNull(inkDiff)
        assertTrue(inkDiff!!.inkChanged)
        assertFalse(inkDiff.textSizeChanged)
        assertFalse(inkDiff.typefaceChanged)
        assertFalse(inkDiff.lineHeightChanged)
        assertFalse(inkDiff.alignChanged)
        assertFalse(inkDiff.sourceChanged)

        // Changing fontFamily/weight flags only typefaceChanged.
        val monoDiff =
            styleTracker.diffAndCommit(
                baseStyle.copy(
                    ink = Color.Red,
                    text = baseStyle.text.copy(fontFamily = FontFamily.Monospace, fontWeight = FontWeight.Bold)
                )
            )
        assertNotNull(monoDiff)
        assertTrue(monoDiff!!.typefaceChanged)
        assertFalse(monoDiff.inkChanged)

        val runs = listOf(InlineRun("hello #tag", emptyList(), emptyMap(), null))
        val spanTracker = EditTextSpanTracker()
        assertTrue(spanTracker.shouldApply("hello #tag", runs, baseStyle, density = 2f))
        spanTracker.hasAppliedMemrySpans = true
        // Repeated recomposition with identical shown/runs/style/density skips span churn.
        assertFalse(spanTracker.shouldApply("hello #tag", runs, baseStyle, density = 2f))
        // Forced restyle (M1 SpikeGate.forceRestyle) must always re-apply even when inputs are unchanged.
        assertTrue(spanTracker.shouldApply("hello #tag", runs, baseStyle, density = 2f, force = true))
        // Subsequent non-forced recomposition remains idempotent after forced restyle.
        assertFalse(spanTracker.shouldApply("hello #tag", runs, baseStyle, density = 2f))
        // Style text, align, or density changes must trigger re-apply.
        assertTrue(spanTracker.shouldApply("hello #tag", runs, baseStyle.copy(align = TextAlign.Center), density = 2f))
        assertTrue(spanTracker.shouldApply("hello #tag", runs, baseStyle.copy(align = TextAlign.Center), density = 3f))
        // revertAndReplay invalidation (clearAppliedFlag=false) forces span re-apply for unchanged pre-revert text.
        spanTracker.hasAppliedMemrySpans = true
        spanTracker.invalidate(clearAppliedFlag = false)
        assertTrue(spanTracker.hasAppliedMemrySpans)
        assertTrue(spanTracker.shouldApply("hello #tag", runs, baseStyle.copy(align = TextAlign.Center), density = 3f))
        // setText invalidation (clearAppliedFlag=true) clears applied flag and forces re-apply.
        spanTracker.invalidate(clearAppliedFlag = true)
        assertFalse(spanTracker.hasAppliedMemrySpans)
        assertTrue(spanTracker.shouldApply("hello #tag", runs, baseStyle.copy(align = TextAlign.Center), density = 3f))
    }
}
