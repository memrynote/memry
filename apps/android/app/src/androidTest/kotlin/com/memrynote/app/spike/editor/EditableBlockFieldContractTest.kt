package com.memrynote.app.spike.editor

import android.view.KeyEvent
import androidx.compose.ui.test.junit4.v2.createEmptyComposeRule
import androidx.compose.ui.text.TextRange
import androidx.test.core.app.ActivityScenario
import androidx.test.platform.app.InstrumentationRegistry
import com.memrynote.core.Block
import com.memrynote.core.InlineRun
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.junit.runners.Parameterized

@RunWith(Parameterized::class)
class EditableBlockFieldContractTest(private val candidate: SpikeCandidate) {
    @get:Rule
    val compose = createEmptyComposeRule()

    @Before
    fun gate() {
        SpikeGate.requireEnabled()
    }

    @Test
    fun rule1_proposed_seesPreChangeState_andDropsWhenHandled() {
        launchScenario("rule1") { activity ->
            val handle = focusBlock(activity, "blk-4")
            val ic = obtainIcOnMain(activity)

            // Unhandled change applies untouched.
            onMain { ic.commitText("hello", 1) }
            compose.waitForIdle()
            assertEquals("hello", handle.text)

            // Handled change via markdown shortcut drops intermediate text and leaves final state.
            activity.registry.eventLog.clear()
            onMain {
                handle.replace(TextRange(0, handle.text.length), "#")
                handle.setSelection(TextRange(1))
            }
            compose.waitForIdle()
            activity.registry.eventLog.clear()

            onMain { ic.commitText(" ", 1) }
            compose.waitForIdle()

            val proposedEntry = activity.registry.eventLog.proposedFor("blk-4").lastOrNull()
            assertNotNull("Expected proposed call for space after #", proposedEntry)
            assertTrue("Expected heading shortcut to handle change", proposedEntry!!.handled)
            assertFalse("Expected composing=false for commitText", proposedEntry.change.composing)
            assertEquals("heading", activity.document.blockById("blk-4")?.kind)
            assertFalse(
                "No intermediate '# ' text may be emitted when proposed returns true",
                activity.registry.eventLog.emittedFor("blk-4").any { it.text == "# " }
            )
        }
    }

    @Test
    fun rule2_backspaceAtStart_firesForSoftAndHardwareWithoutChangingText() {
        launchScenario("rule2") { activity ->
            val handle = focusBlock(activity, "blk-1")
            val originalText = handle.text
            onMain { handle.setSelection(TextRange.Zero) }
            compose.waitForIdle()
            activity.session.resetCounters()

            val ic = obtainIcOnMain(activity)
            onMain { ic.deleteSurroundingText(1, 0) }
            compose.waitForIdle()
            val afterSoft = activity.session.backspaceAtStartCount

            // Refocus blk-1 if joined, test hardware KEYCODE_DEL on blk-0 (first block, text unchanged).
            val first = focusBlock(activity, "blk-0")
            val firstText = first.text
            onMain { first.setSelection(TextRange.Zero) }
            compose.waitForIdle()
            activity.session.resetCounters()
            InstrumentationRegistry.getInstrumentation().sendKeyDownUpSync(KeyEvent.KEYCODE_DEL)
            compose.waitForIdle()
            val afterHardware = activity.session.backspaceAtStartCount

            val passed = afterSoft == 1 && afterHardware == 1 && first.text == firstText
            SpikeGate.recordMeasurement(
                id = "Rule2",
                candidate = candidate,
                pass = passed,
                detail =
                    "soft=$afterSoft hardware=$afterHardware origLen=${originalText.length} " +
                        "firstUnchanged=${first.text == firstText}"
            )
            assertEquals("Expected soft deleteSurroundingText(1,0) at 0 to fire backspaceAtStart", 1, afterSoft)
            assertEquals("Expected hardware KEYCODE_DEL at 0 to fire backspaceAtStart", 1, afterHardware)
            assertEquals("Expected text unchanged on blk-0", firstText, first.text)
        }
    }

    @Test
    fun rule3_render_clampsSelection_appliesPending_andSkipsWhenDirty() {
        launchScenario("rule3") { activity ->
            val handle = focusBlock(activity, "blk-1")
            onMain {
                handle.dirty = false
                handle.pendingSelection = TextRange(2, 5)
                handle.render(
                    Block(
                        id = "blk-1",
                        kind = "paragraph",
                        depth = 0u,
                        props = emptyList(),
                        inline = listOf(InlineRun("Short", emptyList(), emptyMap(), null))
                    )
                )
            }
            compose.waitForIdle()
            assertEquals("Short", handle.text)
            assertEquals(TextRange(2, 5), handle.selection)

            // Selection clamps when new text is shorter.
            onMain {
                handle.render(
                    Block(
                        id = "blk-1",
                        kind = "paragraph",
                        depth = 0u,
                        props = emptyList(),
                        inline = listOf(InlineRun("Hi", emptyList(), emptyMap(), null))
                    )
                )
            }
            compose.waitForIdle()
            assertEquals("Hi", handle.text)
            assertEquals(TextRange(2, 2), handle.selection)

            // Dirty skips render completely.
            onMain {
                handle.replace(TextRange(2, 2), " there")
                handle.render(
                    Block(
                        id = "blk-1",
                        kind = "paragraph",
                        depth = 0u,
                        props = emptyList(),
                        inline = listOf(InlineRun("Overwrite", emptyList(), emptyMap(), null))
                    )
                )
            }
            compose.waitForIdle()
            assertEquals("Hi there", handle.text)
        }
    }

    @Test
    fun rule4_handleMutations_workAndKeepImeInSync() {
        launchScenario("rule4") { activity ->
            val handle = focusBlock(activity, "blk-4")
            val chip = InlineRun("sync", listOf("hashTag"), emptyMap(), "sync")
            onMain {
                handle.insertAtCaret("alpha ")
                handle.replaceWithChip(TextRange(6, 6), chip)
                handle.replace(TextRange(7, 7), " omega")
                handle.setSelection(TextRange(6, 6))
            }
            compose.waitForIdle()
            assertTrue(handle.dirty)
            assertEquals("alpha \uFFFC omega", handle.text)
            assertEquals(TextRange(6, 6), handle.selection)

            val ic = obtainIcOnMain(activity)
            onMain { ic.commitText("X", 1) }
            compose.waitForIdle()
            assertEquals("alpha X\uFFFC omega", handle.text)
        }
    }

    @Test
    fun rule5_chip_singlePlaceholder_singleBackspace_noStyleBleed() {
        launchScenario("rule5") { activity ->
            val handle = focusBlock(activity, "blk-2")
            val chipRange = handle.chipRange { "hashTag" in it.marks }
            assertNotNull("Expected hashTag chip in blk-2", chipRange)
            assertEquals(1, chipRange!!.length)
            assertEquals(BlockTextModel.PLACEHOLDER_CHAR, handle.text[chipRange.start])

            // UTF-8 byte offset counts the chip's text bytes ("architecture" = 12 bytes).
            val beforeBytes = handle.coreOffset(chipRange.start)
            val afterBytes = handle.coreOffset(chipRange.end)
            assertEquals("architecture".toByteArray(Charsets.UTF_8).size, afterBytes - beforeBytes)

            // Typing immediately after a chip carries no chip marks.
            onMain { handle.setSelection(TextRange(chipRange.end)) }
            compose.waitForIdle()
            val ic = obtainIcOnMain(activity)
            onMain { ic.commitText("Z", 1) }
            compose.waitForIdle()
            assertEquals(emptySet<String>(), handle.marksAt(chipRange.end))

            // Delete Z, then one Backspace removes the chip completely.
            onMain {
                ic.deleteSurroundingText(1, 0)
                ic.deleteSurroundingText(1, 0)
            }
            compose.waitForIdle()
            assertEquals(null, handle.chipRange { "hashTag" in it.marks })
        }
    }

    @Test
    fun rule6_detached_reportsLastTextAndSelection() {
        launchScenario("rule6") { activity ->
            val handle = focusBlock(activity, "blk-4")
            onMain {
                handle.insertAtCaret("goodbye")
                handle.setSelection(TextRange(3, 7))
            }
            compose.waitForIdle()
            activity.session.resetCounters()

            onMain { activity.document.removeBlock("blk-4") }
            compose.waitForIdle()

            val record = activity.session.detachedRecords.lastOrNull { it.first == "blk-4" }
            assertNotNull("Expected detached callback for blk-4", record)
            assertEquals("goodbye", record!!.second)
            assertEquals(TextRange(3, 7), record.third)
        }
    }

    @Test
    fun rule7_registryState_survivesBlockKindChange_noLostKeystrokes() {
        launchScenario("rule7") { activity ->
            val handle = focusBlock(activity, "blk-4")
            val ic = obtainIcOnMain(activity)
            onMain {
                ic.commitText("-", 1)
                ic.commitText(" ", 1)
                // Immediately type 10 characters as the row recomposes from paragraph to bulletListItem.
                for (ch in "QuickTitle") {
                    ic.commitText(ch.toString(), 1)
                }
            }
            compose.waitForIdle()

            val updatedBlock = activity.document.blockById("blk-4")
            assertEquals("bulletListItem", updatedBlock?.kind)
            val newHandle = activity.registry.activeHandle("blk-4")
            assertNotNull(newHandle)
            assertEquals("QuickTitle", newHandle!!.text)
            assertEquals("blk-4", activity.registry.focusedBlockId)
        }
    }

    private fun launchScenario(caseName: String, body: (EditorSpikeActivity) -> Unit) {
        ActivityScenario.launch<EditorSpikeActivity>(
            SpikeGate.spikeIntent(candidate = candidate, scenario = "showcase", caseLabel = caseName)
        ).use { scenario ->
            var activityRef: EditorSpikeActivity? = null
            scenario.onActivity { activityRef = it }
            compose.waitForIdle()
            body(requireNotNull(activityRef))
        }
    }

    private fun focusBlock(activity: EditorSpikeActivity, blockId: String): BlockFieldHandle {
        onMain { activity.registry.requestFocus(blockId) }
        compose.waitUntil(timeoutMillis = FOCUS_TIMEOUT_MS) {
            activity.registry.focusedBlockId == blockId && activity.registry.activeHandle(blockId) != null
        }
        return requireNotNull(activity.registry.activeHandle(blockId))
    }

    private fun obtainIcOnMain(activity: EditorSpikeActivity): android.view.inputmethod.InputConnection {
        var ic: android.view.inputmethod.InputConnection? = null
        onMain { ic = SpikeGate.obtainInputConnection(activity, candidate) }
        return requireNotNull(ic)
    }

    private fun onMain(block: () -> Unit) {
        InstrumentationRegistry.getInstrumentation().runOnMainSync(block)
    }

    companion object {
        private const val FOCUS_TIMEOUT_MS = 5_000L

        @JvmStatic
        @Parameterized.Parameters(name = "candidate={0}")
        fun parameters(): List<Array<Any>> = listOf(
            arrayOf(SpikeCandidate.A1),
            arrayOf(SpikeCandidate.A2),
            arrayOf(SpikeCandidate.B)
        )
    }
}
