package com.memrynote.app.spike.editor

import android.content.Context
import android.os.Build
import android.view.Choreographer
import android.view.View
import android.view.ViewGroup
import android.view.accessibility.AccessibilityNodeInfo
import android.view.inputmethod.InputConnection
import android.view.inputmethod.InputMethodManager
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.semantics.getOrNull
import androidx.compose.ui.test.junit4.v2.createEmptyComposeRule
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.text.TextRange
import androidx.test.core.app.ActivityScenario
import androidx.test.platform.app.InstrumentationRegistry
import com.memrynote.app.spike.editor.b.BlockEditText
import java.util.Locale
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.junit.runners.Parameterized

@RunWith(Parameterized::class)
class ScaleAndA11yMeasurementsTest(private val candidate: SpikeCandidate) {
    @get:Rule
    val compose = createEmptyComposeRule()

    @Before
    fun gate() {
        SpikeGate.requireEnabled()
    }

    @Test
    fun m9_2000BlockDocument_typingPinningAndInstanceCount() {
        ActivityScenario.launch<EditorSpikeActivity>(
            SpikeGate.spikeIntent(candidate = candidate, blocks = BLOCK_COUNT, scenario = null, caseLabel = "m9-2000")
        ).use { scenario ->
            var ref: EditorSpikeActivity? = null
            scenario.onActivity { ref = it }
            compose.waitForIdle()
            val activity = requireNotNull(ref)
            val firstFrameMs =
                if (activity.firstFrameNanos > activity.createStartNanos) {
                    (activity.firstFrameNanos - activity.createStartNanos) / NANOS_PER_MS
                } else {
                    0.0
                }
            val listState = requireNotNull(activity.listState)
            onMain { runBlocking { listState.scrollToItem(TARGET_BLOCK_INDEX) } }
            compose.waitForIdle()

            val targetId = "blk-$TARGET_BLOCK_INDEX"
            val handle = focusBlock(activity, targetId)
            onMain { handle.setSelection(TextRange(handle.text.length)) }
            compose.waitForIdle()

            val (p50, p95, max) = measureTypingLatencies(obtainIc(activity))
            val pinResult = verifyOffscreenPinning(activity, targetId, handle)
            val passed = p95 <= P95_GATE_MS && pinResult.instanceOk && pinResult.pinningOk

            SpikeGate.recordMeasurement(
                id = "M9",
                candidate = candidate,
                pass = passed,
                detail = String.format(
                    Locale.US,
                    "firstFrameMs=%.1f p50Ms=%.2f p95Ms=%.2f maxMs=%.2f live=%d visible=%d maxAllowed=%d %s",
                    firstFrameMs,
                    p50,
                    p95,
                    max,
                    pinResult.liveAtTop,
                    pinResult.visibleAtTop,
                    pinResult.maxAllowedLive,
                    pinResult.summary
                )
            )
            assertTrue(
                "M9 failed for $candidate: p95=$p95 live=${pinResult.liveAtTop}/${pinResult.maxAllowedLive} " +
                    "pinning=${pinResult.pinningOk}",
                passed
            )
        }
    }

    private data class PinCheckResult(
        val liveAtTop: Int,
        val visibleAtTop: Int,
        val maxAllowedLive: Int,
        val instanceOk: Boolean,
        val pinningOk: Boolean,
        val summary: String
    )

    private fun measureTypingLatencies(ic: InputConnection): Triple<Double, Double, Double> {
        val latenciesMs = ArrayList<Double>(TYPING_CALLS)
        for (i in 0 until TYPING_CALLS) {
            val ch = ('a' + (i % ALPHABET_SIZE)).toString()
            val latch = CountDownLatch(1)
            var startNanos = 0L
            var endNanos = 0L
            onMain {
                startNanos = System.nanoTime()
                ic.commitText(ch, 1)
                Choreographer.getInstance().postFrameCallback {
                    endNanos = System.nanoTime()
                    latch.countDown()
                }
            }
            assertTrue(
                "Timed out waiting for frame commit at keystroke $i",
                latch.await(FRAME_WAIT_SEC, TimeUnit.SECONDS)
            )
            latenciesMs += (endNanos - startNanos) / NANOS_PER_MS
        }
        compose.waitForIdle()

        val sorted = latenciesMs.sorted()
        val p50 = sorted[sorted.size / 2]
        val p95 = sorted[((sorted.size * 95) / 100).coerceAtMost(sorted.lastIndex)]
        val max = sorted.last()
        val csv =
            buildString {
                appendLine("keystroke,latency_ms")
                latenciesMs.forEachIndexed { idx, ms -> appendLine("$idx,${String.format(Locale.US, "%.3f", ms)}") }
            }
        SpikeGate.writeEvidence("frames/${Build.VERSION.SDK_INT}/${candidate.name}-typing.csv", csv)
        return Triple(p50, p95, max)
    }

    private fun verifyOffscreenPinning(
        activity: EditorSpikeActivity,
        targetId: String,
        handle: BlockFieldHandle
    ): PinCheckResult {
        val listState = requireNotNull(activity.listState)
        val savedText = handle.text
        val savedSel = handle.selection
        val imm = activity.getSystemService(Context.INPUT_METHOD_SERVICE) as InputMethodManager

        onMain { runBlocking { listState.scrollToItem(0) } }
        compose.waitForIdle()
        val liveAtTop = activity.registry.liveFieldCount
        val visibleAtTop = listState.layoutInfo.visibleItemsInfo.size
        val offscreenTextOk = activity.registry.activeHandle(targetId)?.text == savedText
        val offscreenFocusOk = activity.registry.focusedBlockId == targetId
        val offscreenImeActive = imm.isActive

        onMain { runBlocking { listState.scrollToItem(TARGET_BLOCK_INDEX) } }
        compose.waitForIdle()
        val restored = activity.registry.activeHandle(targetId)
        val restoredOk = restored != null && restored.text == savedText && restored.selection == savedSel
        val maxAllowedLive = visibleAtTop * 3 + 1
        return PinCheckResult(
            liveAtTop = liveAtTop,
            visibleAtTop = visibleAtTop,
            maxAllowedLive = maxAllowedLive,
            instanceOk = liveAtTop <= maxAllowedLive,
            pinningOk = offscreenTextOk && offscreenFocusOk && offscreenImeActive && restoredOk,
            summary = "offscreenText=$offscreenTextOk offscreenFocus=$offscreenFocusOk " +
                "offscreenIme=$offscreenImeActive restored=$restoredOk"
        )
    }

    @Test
    fun m10_talkbackSemanticsAndA11yInfo() {
        ActivityScenario.launch<EditorSpikeActivity>(
            SpikeGate.spikeIntent(candidate = candidate, scenario = "showcase", caseLabel = "m10-talkback")
        ).use { scenario ->
            var ref: EditorSpikeActivity? = null
            scenario.onActivity { ref = it }
            compose.waitForIdle()
            val activity = requireNotNull(ref)

            val failures = mutableListOf<String>()
            when (candidate) {
                SpikeCandidate.A1, SpikeCandidate.A2 -> verifyComposeSemantics(failures)
                SpikeCandidate.B -> verifyViewA11y(activity, failures)
            }

            val passed = failures.isEmpty()
            SpikeGate.recordMeasurement(
                id = "M10",
                candidate = candidate,
                pass = passed,
                detail = if (passed) {
                    "heading, chip labels (no U+FFFC), editable, actions, doc order verified"
                } else {
                    failures.joinToString(
                        "; "
                    )
                }
            )
            assertTrue("M10 failures for $candidate: $failures", passed)
        }
    }

    private fun verifyComposeSemantics(failures: MutableList<String>) {
        val headingNode = compose.onNodeWithTag("field.blk-0").fetchSemanticsNode()
        if (SemanticsProperties.Heading !in headingNode.config) {
            failures += "blk-0 missing Heading semantics"
        }
        val chipNode = compose.onNodeWithTag("field.blk-2").fetchSemanticsNode()
        val editableText = chipNode.config.getOrNull(SemanticsProperties.EditableText)?.text.orEmpty()
        val textList =
            chipNode.config.getOrElse(SemanticsProperties.Text) { emptyList() }.joinToString("") { it.text }
        val combined = editableText.ifEmpty { textList }
        if (combined.contains(BlockTextModel.PLACEHOLDER_CHAR)) {
            failures += "blk-2 exposes U+FFFC in semantics: '$combined'"
        }
        if (!combined.contains("#architecture") || !combined.contains("Design Doc")) {
            failures += "blk-2 missing chip labels in semantics: '$combined'"
        }
        if (SemanticsActions.SetText !in chipNode.config) failures += "blk-2 missing SetText action"
        if (SemanticsActions.SetSelection !in chipNode.config) failures += "blk-2 missing SetSelection action"

        val y0 = headingNode.boundsInRoot.top
        val y1 = compose.onNodeWithTag("field.blk-1").fetchSemanticsNode().boundsInRoot.top
        val y2 = chipNode.boundsInRoot.top
        val y3 = compose.onNodeWithTag("field.blk-3").fetchSemanticsNode().boundsInRoot.top
        if (!(y0 < y1 && y1 < y2 && y2 < y3)) {
            failures += "focus/document order broken: y=[$y0, $y1, $y2, $y3]"
        }
    }

    private fun verifyViewA11y(activity: EditorSpikeActivity, failures: MutableList<String>) {
        onMain {
            val byTag = collectBlockEditTexts(activity.window.decorView).associateBy { it.tag as? String }
            val headingView = byTag["field.blk-0"]
            val chipView = byTag["field.blk-2"]
            if (headingView == null || chipView == null) {
                failures += "missing BlockEditText views: tags=${byTag.keys}"
                return@onMain
            }
            verifyHeadingNode(headingView, failures)
            verifyChipNode(chipView, failures)
            verifyViewOrder(byTag, failures)
        }
    }

    private fun verifyHeadingNode(headingView: BlockEditText, failures: MutableList<String>) {
        val info = obtainA11yInfo()
        headingView.onInitializeAccessibilityNodeInfo(info)
        if (!info.isHeading) failures += "blk-0 AccessibilityNodeInfo.isHeading=false"
        if (!info.isEditable) failures += "blk-0 isEditable=false"
    }

    private fun verifyChipNode(chipView: BlockEditText, failures: MutableList<String>) {
        val info = obtainA11yInfo()
        chipView.onInitializeAccessibilityNodeInfo(info)
        val chipText = info.text?.toString().orEmpty()
        if (chipText.contains(BlockTextModel.PLACEHOLDER_CHAR)) {
            failures += "blk-2 exposes U+FFFC in AccessibilityNodeInfo.text: '$chipText'"
        }
        if (!chipText.contains("#architecture") || !chipText.contains("Design Doc")) {
            failures += "blk-2 missing chip labels: '$chipText'"
        }
        val granularities = info.movementGranularities
        val hasCharWord =
            (granularities and AccessibilityNodeInfo.MOVEMENT_GRANULARITY_CHARACTER) != 0 &&
                (granularities and AccessibilityNodeInfo.MOVEMENT_GRANULARITY_WORD) != 0
        if (!hasCharWord) failures += "blk-2 missing char/word granularity: $granularities"
        val actions = info.actionList.map { it.id }
        if (AccessibilityNodeInfo.ACTION_SET_TEXT !in actions) failures += "blk-2 missing ACTION_SET_TEXT"
        if (AccessibilityNodeInfo.ACTION_SET_SELECTION !in actions) failures += "blk-2 missing ACTION_SET_SELECTION"
    }

    private fun verifyViewOrder(byTag: Map<String?, BlockEditText>, failures: MutableList<String>) {
        val ys = listOf("field.blk-0", "field.blk-1", "field.blk-2", "field.blk-3").map { tag ->
            val loc = IntArray(2)
            byTag[tag]?.getLocationOnScreen(loc)
            loc[1]
        }
        if (!(ys[0] < ys[1] && ys[1] < ys[2] && ys[2] < ys[3])) {
            failures += "document order broken: ys=$ys"
        }
    }

    @Suppress("DEPRECATION")
    private fun obtainA11yInfo(): AccessibilityNodeInfo = AccessibilityNodeInfo.obtain()

    private fun collectBlockEditTexts(root: View): List<BlockEditText> {
        val out = mutableListOf<BlockEditText>()
        fun walk(v: View) {
            if (v is BlockEditText) out += v
            if (v is ViewGroup) {
                for (i in 0 until v.childCount) walk(v.getChildAt(i))
            }
        }
        walk(root)
        return out
    }

    private fun focusBlock(activity: EditorSpikeActivity, blockId: String): BlockFieldHandle {
        onMain { activity.registry.requestFocus(blockId) }
        compose.waitUntil(timeoutMillis = TIMEOUT_MS) {
            activity.registry.focusedBlockId == blockId && activity.registry.activeHandle(blockId) != null
        }
        return requireNotNull(activity.registry.activeHandle(blockId))
    }

    private fun obtainIc(activity: EditorSpikeActivity): InputConnection {
        var ic: InputConnection? = null
        onMain { ic = SpikeGate.obtainInputConnection(activity, candidate) }
        return requireNotNull(ic)
    }

    private fun onMain(block: () -> Unit) {
        InstrumentationRegistry.getInstrumentation().runOnMainSync(block)
    }

    companion object {
        private const val BLOCK_COUNT = 2000
        private const val TARGET_BLOCK_INDEX = 1000
        private const val TYPING_CALLS = 200
        private const val ALPHABET_SIZE = 26
        private const val TIMEOUT_MS = 5_000L
        private const val FRAME_WAIT_SEC = 5L
        private const val NANOS_PER_MS = 1_000_000.0
        private const val P95_GATE_MS = 50.0

        @JvmStatic
        @Parameterized.Parameters(name = "candidate={0}")
        fun parameters(): List<Array<Any>> = listOf(arrayOf(SpikeCandidate.A2), arrayOf(SpikeCandidate.B))
    }
}
