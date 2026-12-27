package com.memrynote.app.spike.editor

import android.content.Context
import android.os.Build
import android.os.SystemClock
import android.view.KeyEvent
import android.view.inputmethod.InputConnection
import android.view.inputmethod.InputMethodManager
import androidx.compose.ui.test.junit4.v2.createEmptyComposeRule
import androidx.compose.ui.text.TextRange
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.WindowInsetsControllerCompat
import androidx.test.core.app.ActivityScenario
import androidx.test.platform.app.InstrumentationRegistry
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.junit.runners.Parameterized

@RunWith(Parameterized::class)
class FocusAndInputMeasurementsTest(private val candidate: SpikeCandidate) {
    @get:Rule
    val compose = createEmptyComposeRule()

    @Before
    fun gate() {
        SpikeGate.requireEnabled()
    }

    @Test
    fun m3_enterAndBackspace_50Cycles_imeStaysUp_andSplit() {
        launch("m3-50-cycles") { activity ->
            val restingBottom = showImeAndCaptureBottom(activity)
            val imm = activity.getSystemService(Context.INPUT_METHOD_SERVICE) as InputMethodManager
            var immDropped = false
            var focusMismatches = 0

            repeat(M3_CYCLES) {
                val (cycleImmDropped, cycleMismatch) = runSingleM3Cycle(activity, imm)
                if (cycleImmDropped) immDropped = true
                if (cycleMismatch) focusMismatches += 1
            }

            var samples: List<ImeBottomSample> = emptyList()
            onMain { samples = activity.imeInsetTracker.stopSampling() }
            val splitTailLen = runSplitAtCaret(activity)

            val minBottom = samples.minOfOrNull { it.imeBottomPx } ?: restingBottom
            val allVisible = samples.all { it.imeVisible }
            val csv =
                buildString {
                    appendLine("frame_time_ns,ime_bottom_px,ime_visible")
                    for (s in samples) appendLine("${s.frameTimeNanos},${s.imeBottomPx},${s.imeVisible}")
                }
            SpikeGate.writeEvidence("focus/${Build.VERSION.SDK_INT}/${candidate.name}-ime-bottom.csv", csv)

            val passed = !immDropped && focusMismatches == 0 && allVisible && minBottom >= restingBottom
            SpikeGate.recordMeasurement(
                id = "M3",
                candidate = candidate,
                pass = passed,
                detail = "cycles=$M3_CYCLES restingImePx=$restingBottom minImePx=$minBottom " +
                    "allVisible=$allVisible samples=${samples.size} immDropped=$immDropped " +
                    "focusMismatches=$focusMismatches splitTailLen=$splitTailLen"
            )
            assertTrue(
                "M3 failed for $candidate: immDropped=$immDropped allVisible=$allVisible min=$minBottom " +
                    "resting=$restingBottom mismatches=$focusMismatches",
                passed
            )
        }
    }

    private fun showImeAndCaptureBottom(activity: EditorSpikeActivity): Int {
        // Measure resting IME height on empty blk-4 so Gboard's suggestion strip does not inflate baseline.
        val empty = focusBlock(activity, "blk-4")
        onMain {
            empty.setSelection(TextRange.Zero)
            WindowInsetsControllerCompat(activity.window, activity.window.decorView)
                .show(WindowInsetsCompat.Type.ime())
        }
        compose.waitUntil(timeoutMillis = IME_WAIT_MS) {
            var visible = false
            onMain {
                val insets = ViewCompat.getRootWindowInsets(activity.window.decorView)
                visible = (insets?.getInsets(WindowInsetsCompat.Type.ime())?.bottom ?: 0) > 0
            }
            visible
        }
        // Let the show animation settle completely before capturing resting height.
        SystemClock.sleep(IME_SETTLE_MS)
        var restingBottom = 0
        onMain {
            val insets = ViewCompat.getRootWindowInsets(activity.window.decorView)
            restingBottom = insets?.getInsets(WindowInsetsCompat.Type.ime())?.bottom ?: 0
            activity.imeInsetTracker.startSampling()
        }
        return restingBottom
    }

    private fun runSingleM3Cycle(activity: EditorSpikeActivity, imm: InputMethodManager): Pair<Boolean, Boolean> {
        val anchorId = "blk-1"
        var immDropped = false
        val anchor = focusBlock(activity, anchorId)
        onMain { anchor.setSelection(TextRange(anchor.text.length)) }
        compose.waitForIdle()
        val icEnter = obtainIc(activity)
        onMain { icEnter.commitText("\n", 1) }
        compose.waitForIdle()

        val newId = requireNotNull(activity.document.blocks.value[activity.document.indexOf(anchorId) + 1].id)
        compose.waitUntil(timeoutMillis = TIMEOUT_MS) { activity.registry.focusedBlockId == newId }
        compose.waitForIdle()
        if (!imm.isActive) immDropped = true

        val icEmpty = obtainIc(activity)
        onMain { icEmpty.deleteSurroundingText(1, 0) }
        compose.waitUntil(timeoutMillis = TIMEOUT_MS) { activity.registry.focusedBlockId == anchorId }
        compose.waitForIdle()
        if (!imm.isActive) immDropped = true

        val icEnter2 = obtainIc(activity)
        onMain { icEnter2.commitText("\n", 1) }
        compose.waitForIdle()
        val joinBlockId = requireNotNull(activity.document.blocks.value[activity.document.indexOf(anchorId) + 1].id)
        compose.waitUntil(timeoutMillis = TIMEOUT_MS) { activity.registry.focusedBlockId == joinBlockId }
        compose.waitForIdle()
        val joinHandle = requireNotNull(activity.registry.activeHandle(joinBlockId))
        val icJoin = obtainIc(activity)
        onMain {
            icJoin.commitText("x", 1)
            joinHandle.setSelection(TextRange.Zero)
        }
        compose.waitForIdle()
        onMain { icJoin.deleteSurroundingText(1, 0) }
        compose.waitUntil(timeoutMillis = TIMEOUT_MS) { activity.registry.focusedBlockId == anchorId }
        val restored = activity.registry.activeHandle(anchorId)
        val mismatch = restored == null || !restored.text.endsWith("x")
        onMain {
            val h = activity.registry.activeHandle(anchorId)
            if (h != null && h.text.endsWith("x")) h.replace(TextRange(h.text.length - 1, h.text.length), "")
        }
        compose.waitForIdle()
        if (!imm.isActive) immDropped = true
        return immDropped to mismatch
    }

    private fun runSplitAtCaret(activity: EditorSpikeActivity): Int {
        val splitAnchor = focusBlock(activity, "blk-1")
        onMain { splitAnchor.setSelection(TextRange(5)) }
        compose.waitForIdle()
        var splitNewId = ""
        onMain { splitNewId = activity.session.splitAtCaret(splitAnchor).id.orEmpty() }
        compose.waitUntil(timeoutMillis = TIMEOUT_MS) { activity.registry.focusedBlockId == splitNewId }
        return activity.registry.activeHandle(splitNewId)?.text?.length ?: 0
    }

    @Test
    fun m5_selectionAndFormatItems() {
        launch("m5-selection") { activity ->
            val handle = focusBlock(activity, "blk-1")
            val blockText = handle.text
            onMain { handle.setSelection(TextRange(0, blockText.length)) }
            compose.waitForIdle()
            val selectAllStaysInBlock = handle.selection == TextRange(0, blockText.length)

            // Select first word "Hello" and run Format: Bold callback.
            onMain { handle.setSelection(TextRange(0, 5)) }
            compose.waitForIdle()
            val items = activity.session.formatItems(handle)
            val boldItem = items.firstOrNull { it.label.contains("Bold") }
            onMain { boldItem?.run?.invoke() }
            compose.waitForIdle()
            val boldApplied = "bold" in handle.marksAt(0) && activity.session.formatActionCount == 1

            SpikeGate.recordMeasurement(
                id = "M5",
                candidate = candidate,
                pass = selectAllStaysInBlock && boldApplied,
                detail = "selectAllInBlock=$selectAllStaysInBlock formatItems=${items.map {
                    it.label
                }} boldApplied=$boldApplied"
            )
            assertTrue(selectAllStaysInBlock)
            assertTrue(boldApplied)
        }
    }

    @Test
    fun m7_undoGrouping() {
        launch("m7-undo") { activity ->
            val handle = focusBlock(activity, "blk-4")
            val ic = obtainIc(activity)
            onMain {
                ic.commitText("one ", 1)
                ic.commitText("two ", 1)
                ic.commitText("three ", 1)
            }
            compose.waitForIdle()
            SystemClock.sleep(UNDO_PAUSE_MS)
            onMain {
                ic.commitText("four ", 1)
                ic.commitText("five", 1)
            }
            compose.waitForIdle()
            onMain { handle.replace(TextRange(0, 3), "ONE") }
            compose.waitForIdle()

            val restoredStates = mutableListOf<String>()
            var guard = 0
            while (handle.canUndoTyping && guard < MAX_UNDO_STEPS) {
                onMain { handle.undoTyping() }
                compose.waitForIdle()
                restoredStates += handle.text
                guard += 1
            }

            // After commit + render, canUndoTyping must be false.
            onMain {
                handle.insertAtCaret("committed")
                activity.session.commitField(handle)
            }
            compose.waitForIdle()
            val canUndoAfterCommit = handle.canUndoTyping

            SpikeGate.recordMeasurement(
                id = "M7",
                candidate = candidate,
                pass = !canUndoAfterCommit,
                detail =
                    "undoSteps=${restoredStates.size} restored=$restoredStates " +
                        "canUndoAfterCommit=$canUndoAfterCommit"
            )
            assertFalse("canUndoTyping must be false after commit+render", canUndoAfterCommit)
        }
    }

    @Test
    fun m8_hardwareKeyboard() {
        launch("m8-hardware") { activity ->
            val handle = focusBlock(activity, "blk-1")
            onMain { handle.setSelection(TextRange(0, 5)) }
            compose.waitForIdle()
            activity.session.resetCounters()

            val inst = InstrumentationRegistry.getInstrumentation()
            fun sendChord(keyCode: Int, metaState: Int = 0) {
                val now = SystemClock.uptimeMillis()
                inst.sendKeySync(KeyEvent(now, now, KeyEvent.ACTION_DOWN, keyCode, 0, metaState))
                inst.sendKeySync(KeyEvent(now, now, KeyEvent.ACTION_UP, keyCode, 0, metaState))
                compose.waitForIdle()
            }

            sendChord(KeyEvent.KEYCODE_TAB)
            sendChord(KeyEvent.KEYCODE_TAB, KeyEvent.META_SHIFT_ON)
            sendChord(KeyEvent.KEYCODE_B, KeyEvent.META_CTRL_ON)
            sendChord(KeyEvent.KEYCODE_I, KeyEvent.META_CTRL_ON)
            sendChord(KeyEvent.KEYCODE_U, KeyEvent.META_CTRL_ON)
            sendChord(KeyEvent.KEYCODE_Z, KeyEvent.META_CTRL_ON)
            sendChord(KeyEvent.KEYCODE_Z, KeyEvent.META_CTRL_ON or KeyEvent.META_SHIFT_ON)
            sendChord(KeyEvent.KEYCODE_ESCAPE)
            sendChord(KeyEvent.KEYCODE_ENTER, KeyEvent.META_SHIFT_ON)

            // Arrows at first/last block edge must neither crash nor drop focus.
            val firstBlock = focusBlock(activity, "blk-0")
            onMain { firstBlock.setSelection(TextRange.Zero) }
            compose.waitForIdle()
            sendChord(KeyEvent.KEYCODE_DPAD_UP)
            val focusedAfterUp = activity.registry.focusedBlockId != null

            val lastBlock = focusBlock(activity, "blk-4")
            onMain { lastBlock.setSelection(TextRange(lastBlock.text.length)) }
            compose.waitForIdle()
            sendChord(KeyEvent.KEYCODE_DPAD_DOWN)
            val focusedAfterDown = activity.registry.focusedBlockId != null

            // Hardware Enter must reach key or proposed (inserting a new block).
            focusBlock(activity, "blk-1")
            compose.waitForIdle()
            val beforeBlocks = activity.document.blocks.value.size
            sendChord(KeyEvent.KEYCODE_ENTER)
            compose.waitForIdle()
            val afterBlocks = activity.document.blocks.value.size

            val keys = activity.session.receivedKeys.map { it.second }.distinct()
            val enterHandled = EditorKey.Enter in keys || afterBlocks > beforeBlocks
            val tabHandled = EditorKey.Tab in keys
            val passed = enterHandled && tabHandled && focusedAfterUp && focusedAfterDown

            SpikeGate.recordMeasurement(
                id = "M8",
                candidate = candidate,
                pass = passed,
                detail = "keys=$keys enterHandled=$enterHandled tabHandled=$tabHandled " +
                    "focusedAfterUp=$focusedAfterUp focusedAfterDown=$focusedAfterDown"
            )
            assertTrue("M8 failed for $candidate: keys=$keys enter=$enterHandled tab=$tabHandled", passed)
        }
    }

    private fun launch(caseName: String, body: (EditorSpikeActivity) -> Unit) {
        ActivityScenario.launch<EditorSpikeActivity>(
            SpikeGate.spikeIntent(candidate = candidate, scenario = "showcase", caseLabel = caseName)
        ).use { scenario ->
            var ref: EditorSpikeActivity? = null
            scenario.onActivity { ref = it }
            compose.waitForIdle()
            body(requireNotNull(ref))
        }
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
        private const val TIMEOUT_MS = 5_000L
        private const val IME_WAIT_MS = 8_000L
        private const val IME_SETTLE_MS = 400L
        private const val M3_CYCLES = 50
        private const val UNDO_PAUSE_MS = 650L
        private const val MAX_UNDO_STEPS = 20

        @JvmStatic
        @Parameterized.Parameters(name = "candidate={0}")
        fun parameters(): List<Array<Any>> = listOf(arrayOf(SpikeCandidate.A2), arrayOf(SpikeCandidate.B))
    }
}
