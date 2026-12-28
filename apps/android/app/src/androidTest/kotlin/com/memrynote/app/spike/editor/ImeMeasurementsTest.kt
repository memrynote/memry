package com.memrynote.app.spike.editor

import android.os.Build
import android.view.KeyEvent
import android.view.inputmethod.InputConnection
import androidx.compose.runtime.snapshots.Snapshot
import androidx.compose.ui.test.junit4.v2.createEmptyComposeRule
import androidx.compose.ui.text.TextRange
import androidx.test.core.app.ActivityScenario
import androidx.test.platform.app.InstrumentationRegistry
import com.memrynote.core.InlineRun
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.junit.runners.Parameterized

@RunWith(Parameterized::class)
class ImeMeasurementsTest(private val candidate: SpikeCandidate) {
    @get:Rule
    val compose = createEmptyComposeRule()

    @Before
    fun gate() {
        SpikeGate.requireEnabled()
    }

    @Test
    fun m1_imeComposition_idleAndRestyle() {
        val failures = mutableListOf<String>()
        for (condition in listOf("idle", "restyle")) {
            val restyle = condition == "restyle"
            for (script in ImeScripts.compositionScripts) {
                runScriptCheck(script, condition, restyle)?.let { failures += it }
            }
        }
        val passed = failures.isEmpty()
        SpikeGate.recordMeasurement(
            id = "M1",
            candidate = candidate,
            pass = passed,
            detail = if (passed) "all 5 scripts x 2 conditions passed" else failures.joinToString("; ")
        )
        assertTrue("M1 failures for $candidate: $failures", passed)
    }

    @Test
    fun m2_peerCrdtEdit_dirtyAndClean() {
        val failures = mutableListOf<String>()
        for (script in listOf(ImeScripts.latinAutocorrect, ImeScripts.pinyin)) {
            runPeerDirtyCheck(script)?.let { failures += it }
            runPeerCleanCheck(script)?.let { failures += it }
        }
        val passed = failures.isEmpty()
        SpikeGate.recordMeasurement(
            id = "M2",
            candidate = candidate,
            pass = passed,
            detail = if (passed) {
                "dirty + clean peer edit passed for latinAutocorrect and pinyin"
            } else {
                failures.joinToString(
                    "; "
                )
            }
        )
        assertTrue("M2 failures for $candidate: $failures", passed)
    }

    @Test
    fun m4_backspaceAtStart_scriptAndHardware() {
        val failures = mutableListOf<String>()
        launch("m4-empty", restyle = false) { activity ->
            runM4BackspaceChecks(activity, failures)
        }
        val passed = failures.isEmpty()
        SpikeGate.recordMeasurement(
            id = "M4",
            candidate = candidate,
            pass = passed,
            detail = if (passed) "all 4 scripted+hw Backspace@0 cases fired once" else failures.joinToString(", ")
        )
        assertTrue("M4 failures for $candidate: $failures", passed)
    }

    private fun runM4BackspaceChecks(activity: EditorSpikeActivity, failures: MutableList<String>) {
        val obs = mutableListOf<ImeStepObservation>()
        val emptyField = focusBlock(activity, "blk-4")
        onMain { emptyField.setSelection(TextRange.Zero) }
        compose.waitForIdle()
        val icEmpty = obtainIc(activity)
        val softEmpty = measureBackspace(activity) { onMain { icEmpty.deleteSurroundingText(1, 0) } }
        obs += observeStep(0, "deleteSurroundingText(1,0)[empty]", emptyField)

        val nonEmpty = focusBlock(activity, "blk-0")
        val origText = nonEmpty.text
        onMain { nonEmpty.setSelection(TextRange.Zero) }
        compose.waitForIdle()
        val icNonEmpty = obtainIc(activity)

        val softNonEmpty = measureBackspace(activity) { onMain { icNonEmpty.deleteSurroundingText(1, 0) } }
        obs += observeStep(1, "deleteSurroundingText(1,0)[nonEmpty]", nonEmpty)

        val sendKeyCount =
            measureBackspace(activity) {
                onMain {
                    icNonEmpty.sendKeyEvent(KeyEvent(KeyEvent.ACTION_DOWN, KeyEvent.KEYCODE_DEL))
                    icNonEmpty.sendKeyEvent(KeyEvent(KeyEvent.ACTION_UP, KeyEvent.KEYCODE_DEL))
                }
            }
        obs += observeStep(2, "sendKeyEvent(KEYCODE_DEL)", nonEmpty)

        val hwCount =
            measureBackspace(activity) {
                InstrumentationRegistry.getInstrumentation().sendKeyDownUpSync(KeyEvent.KEYCODE_DEL)
            }
        obs += observeStep(3, "hardware(KEYCODE_DEL)", nonEmpty)

        SpikeGate.writeEvidence(
            "ime/${Build.VERSION.SDK_INT}/${candidate.name}/deleteAtStart-idle.log",
            ImeScripts.formatObservations("deleteAtStart", "idle", candidate, obs)
        )
        if (softEmpty != 1) failures += "softEmpty=$softEmpty"
        if (softNonEmpty != 1) failures += "softNonEmpty=$softNonEmpty"
        if (sendKeyCount != 1) failures += "sendKey=$sendKeyCount"
        if (hwCount != 1) failures += "hw=$hwCount"
        if (nonEmpty.text != origText) failures += "textMutated"
    }

    private fun measureBackspace(activity: EditorSpikeActivity, trigger: () -> Unit): Int {
        activity.session.resetCounters()
        trigger()
        compose.waitForIdle()
        return activity.session.backspaceAtStartCount
    }

    private fun observeStep(index: Int, call: String, field: BlockFieldHandle): ImeStepObservation =
        ImeStepObservation(index, call, field.text, field.selection, field.isComposing, false)

    @Test
    fun m6_markdownShortcuts_blockAndMarkAndComposingGuard() {
        val blockCases =
            listOf(
                "# " to "heading",
                "- " to "bulletListItem",
                "1. " to "numberedListItem",
                "[] " to "checkListItem",
                "> " to "quote",
                "``` " to "codeBlock",
                "---" to "divider"
            )
        val markCases =
            listOf(
                Triple("**bold**", "bold", "bold"),
                Triple("_it_", "it", "italic"),
                Triple("~~s~~", "s", "strike"),
                Triple("`code`", "code", "code")
            )
        val logLines = mutableListOf("# M6 markdown shortcuts candidate=${candidate.name} api=${Build.VERSION.SDK_INT}")
        val failures = mutableListOf<String>()

        for ((trigger, expectedKind) in blockCases) {
            runBlockShortcutCase(trigger, expectedKind, logLines)?.let { failures += it }
        }
        runHeadingWithTenChars(logLines)?.let { failures += it }
        for ((typed, expectedText, expectedMark) in markCases) {
            runMarkShortcutCase(typed, expectedText, expectedMark, logLines)?.let { failures += it }
        }
        runComposingGuardCase(logLines)?.let { failures += it }

        SpikeGate.writeEvidence(
            "ime/${Build.VERSION.SDK_INT}/${candidate.name}/markdown-shortcuts.log",
            logLines.joinToString("\n")
        )
        val passed = failures.isEmpty()
        SpikeGate.recordMeasurement(
            id = "M6",
            candidate = candidate,
            pass = passed,
            detail = if (passed) {
                "all block, mark, heading+10chars, and composing-guard cases passed"
            } else {
                failures.joinToString(
                    "; "
                )
            }
        )
        assertTrue("M6 failures for $candidate: $failures", passed)
    }

    private fun runScriptCheck(script: ImeScript, condition: String, restyle: Boolean): String? {
        var error: String? = null
        launch("m1-${script.name}-$condition", restyle = restyle) { activity ->
            activity.session.enableMarkdownShortcuts = false
            val handle = focusBlock(activity, "blk-4")
            val ic = obtainIc(activity)
            val bias = if (candidate == SpikeCandidate.A2) 1 else 0
            val obs = mutableListOf<ImeStepObservation>()
            var composingMismatch: String? = null

            onMain {
                script.steps.forEachIndexed { idx, step ->
                    ImeScripts.executeStep(ic, step, offsetBias = bias)
                    if (restyle) SpikeGate.forceRestyle(activity, candidate, "blk-4")
                    Snapshot.sendApplyNotifications()
                    val actualComposing = handle.isComposing
                    obs +=
                        ImeStepObservation(
                            idx,
                            step.label,
                            handle.text,
                            handle.selection,
                            actualComposing,
                            step.expectedComposing
                        )
                    if (actualComposing != step.expectedComposing && composingMismatch == null) {
                        composingMismatch =
                            "${script.name}/$condition step $idx (${step.label}): " +
                            "isComposing=$actualComposing expected=${step.expectedComposing}"
                    }
                }
            }
            compose.waitForIdle()
            SpikeGate.writeEvidence(
                "ime/${Build.VERSION.SDK_INT}/${candidate.name}/${script.name}-$condition.log",
                ImeScripts.formatObservations(script.name, condition, candidate, obs)
            )
            if (handle.text != script.expectedFinalText) {
                error = "${script.name}/$condition text='${handle.text}' expected='${script.expectedFinalText}'"
            } else if (composingMismatch != null) {
                error = composingMismatch
            }
        }
        return error
    }

    private fun runPeerDirtyCheck(script: ImeScript): String? {
        var error: String? = null
        launch("m2-dirty-${script.name}", restyle = false) { activity ->
            activity.session.enableMarkdownShortcuts = false
            val handle = focusBlock(activity, "blk-1")
            val preTypingText = handle.text
            onMain { handle.setSelection(TextRange(preTypingText.length)) }
            compose.waitForIdle()
            val ic = obtainIc(activity)
            val obs = mutableListOf<ImeStepObservation>()
            val bias = (if (candidate == SpikeCandidate.A2) 1 else 0) + preTypingText.length

            onMain {
                script.steps.forEachIndexed { idx, step ->
                    ImeScripts.executeStep(ic, step, offsetBias = bias)
                    Snapshot.sendApplyNotifications()
                    obs +=
                        ImeStepObservation(
                            idx,
                            step.label,
                            handle.text,
                            handle.selection,
                            handle.isComposing,
                            step.expectedComposing
                        )
                    if (idx == 1) {
                        val peerRuns = listOf(InlineRun("Peer overwrite", emptyList(), emptyMap(), null))
                        activity.document.applyPeerEdit("blk-1", peerRuns)
                        handle.render(handle.block.copy(inline = peerRuns))
                        Snapshot.sendApplyNotifications()
                    }
                }
            }
            compose.waitForIdle()
            val expectedText = preTypingText + script.expectedFinalText
            val baseBeforeBlur = handle.base
            // Blur to trigger commit(text, base).
            focusBlock(activity, "blk-4")
            compose.waitForIdle()
            val commit = activity.document.commits.lastOrNull { it.blockId == "blk-1" }

            SpikeGate.writeEvidence(
                "ime/${Build.VERSION.SDK_INT}/${candidate.name}/${script.name}-peer.log",
                ImeScripts.formatObservations(script.name, "peer-dirty", candidate, obs)
            )
            val commitMatches = commit != null && commit.text == expectedText && commit.base == preTypingText
            if (!commitMatches || baseBeforeBlur != preTypingText) {
                error =
                    "dirty/${script.name}: commit=$commit expectedText='$expectedText' expectedBase='$preTypingText'"
            }
        }
        return error
    }

    private fun runPeerCleanCheck(script: ImeScript): String? {
        var error: String? = null
        launch("m2-clean-${script.name}", restyle = false) { activity ->
            activity.session.enableMarkdownShortcuts = false
            val handle = focusBlock(activity, "blk-1")
            onMain {
                handle.dirty = false
                handle.setSelection(TextRange(handle.text.length))
                activity.document.applyPeerEdit(
                    "blk-1",
                    listOf(InlineRun("Peer", emptyList(), emptyMap(), null))
                )
            }
            compose.waitForIdle()
            val afterPeerText = handle.text
            val afterPeerSel = handle.selection
            val ic = obtainIc(activity)
            onMain { ic.commitText("!", 1) }
            compose.waitForIdle()
            if (afterPeerText != "Peer" || afterPeerSel != TextRange(4) || handle.text != "Peer!") {
                error = "clean/${script.name}: afterPeer='$afterPeerText' sel=$afterPeerSel final='${handle.text}'"
            }
        }
        return error
    }

    private fun runBlockShortcutCase(trigger: String, expectedKind: String, log: MutableList<String>): String? {
        var error: String? = null
        launch("m6-block-$expectedKind", restyle = false) { activity ->
            focusBlock(activity, "blk-4")
            val ic = obtainIc(activity)
            onMain {
                for (ch in trigger) ic.commitText(ch.toString(), 1)
            }
            compose.waitForIdle()
            val kind = activity.document.blockById("blk-4")?.kind
            val proposed = activity.registry.eventLog.proposedFor("blk-4")
            log += "block trigger='$trigger' -> kind=$kind proposedCount=${proposed.size}"
            if (kind != expectedKind) error = "trigger '$trigger': got kind=$kind expected=$expectedKind"
        }
        return error
    }

    private fun runHeadingWithTenChars(log: MutableList<String>): String? {
        var error: String? = null
        launch("m6-heading-10chars", restyle = false) { activity ->
            focusBlock(activity, "blk-4")
            val ic = obtainIc(activity)
            onMain {
                ic.commitText("#", 1)
                ic.commitText(" ", 1)
                for (ch in "QuickTitle") ic.commitText(ch.toString(), 1)
            }
            compose.waitForIdle()
            val kind = activity.document.blockById("blk-4")?.kind
            val text = activity.registry.activeHandle("blk-4")?.text
            val focused = activity.registry.focusedBlockId
            log += "heading+10chars -> kind=$kind text='$text' focused=$focused"
            if (kind != "heading" || text != "QuickTitle" || focused != "blk-4") {
                error = "heading+10chars: kind=$kind text='$text' focused=$focused"
            }
        }
        return error
    }

    private fun runMarkShortcutCase(
        typed: String,
        expectedText: String,
        expectedMark: String,
        log: MutableList<String>
    ): String? {
        var error: String? = null
        launch("m6-mark-$expectedMark", restyle = false) { activity ->
            val handle = focusBlock(activity, "blk-4")
            val ic = obtainIc(activity)
            onMain {
                for (ch in typed) ic.commitText(ch.toString(), 1)
            }
            compose.waitForIdle()
            val marks = handle.marksAt(0)
            log += "mark typed='$typed' -> text='${handle.text}' marks=$marks"
            if (handle.text != expectedText || expectedMark !in marks) {
                error = "mark '$typed': text='${handle.text}' marks=$marks"
            }
        }
        return error
    }

    private fun runComposingGuardCase(log: MutableList<String>): String? {
        var error: String? = null
        launch("m6-composing-guard", restyle = false) { activity ->
            val handle = focusBlock(activity, "blk-4")
            val ic = obtainIc(activity)
            onMain {
                ic.setComposingText("# ", 1)
            }
            compose.waitForIdle()
            val kind = activity.document.blockById("blk-4")?.kind
            log += "composingGuard '# ' -> kind=$kind composing=${handle.isComposing}"
            if (kind != "paragraph") {
                error = "composingGuard fired shortcut during composition: kind=$kind"
            }
        }
        return error
    }

    private fun launch(caseName: String, restyle: Boolean, body: (EditorSpikeActivity) -> Unit) {
        ActivityScenario.launch<EditorSpikeActivity>(
            SpikeGate.spikeIntent(
                candidate = candidate,
                scenario = "showcase",
                caseLabel = caseName,
                restyleOnEdit = restyle
            )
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

        @JvmStatic
        @Parameterized.Parameters(name = "candidate={0}")
        fun parameters(): List<Array<Any>> =
            listOf(arrayOf(SpikeCandidate.A1), arrayOf(SpikeCandidate.A2), arrayOf(SpikeCandidate.B))
    }
}
