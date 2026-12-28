package com.memrynote.app.spike.editor

import android.view.KeyEvent
import android.view.inputmethod.InputConnection
import androidx.compose.ui.text.TextRange

sealed interface ImeStep {
    val label: String
    val expectedComposing: Boolean

    data class SetComposingText(
        val text: String,
        val cursorPos: Int = 1,
        override val expectedComposing: Boolean = text.isNotEmpty()
    ) : ImeStep {
        override val label: String = "setComposingText(\"$text\", $cursorPos)"
    }

    data class CommitText(val text: String, val cursorPos: Int = 1) : ImeStep {
        override val label: String = "commitText(\"$text\", $cursorPos)"
        override val expectedComposing: Boolean = false
    }

    data class SetComposingRegion(val start: Int, val end: Int) : ImeStep {
        override val label: String = "setComposingRegion($start, $end)"
        override val expectedComposing: Boolean = start != end
    }

    data object FinishComposingText : ImeStep {
        override val label: String = "finishComposingText()"
        override val expectedComposing: Boolean = false
    }

    data class DeleteSurrounding(val before: Int, val after: Int) : ImeStep {
        override val label: String = "deleteSurroundingText($before, $after)"
        override val expectedComposing: Boolean = false
    }

    data class SendDelKey(val keyCode: Int = KeyEvent.KEYCODE_DEL) : ImeStep {
        override val label: String = "sendKeyEvent(KEYCODE_DEL)"
        override val expectedComposing: Boolean = false
    }
}

data class ImeScript(val name: String, val steps: List<ImeStep>, val expectedFinalText: String)

data class ImeStepObservation(
    val stepIndex: Int,
    val call: String,
    val text: String,
    val selection: TextRange,
    val isComposing: Boolean,
    val expectedComposing: Boolean
)

object ImeScripts {
    const val DICTATION_PHRASE_ONE = "The quick brown fox jumps over the lazy dog. "
    const val DICTATION_PHRASE_TWO = "Local notes stay encrypted on every device."
    const val DICTATION_PHRASE_TWO_FIXED = "Local notes stay private on every device."

    val latinAutocorrect =
        ImeScript(
            name = "latinAutocorrect",
            steps =
                listOf(
                    ImeStep.SetComposingText("t"),
                    ImeStep.SetComposingText("te"),
                    ImeStep.SetComposingText("teh"),
                    ImeStep.CommitText("the "),
                    ImeStep.SetComposingRegion(0, 3),
                    ImeStep.SetComposingText("they"),
                    ImeStep.FinishComposingText
                ),
            expectedFinalText = "they "
        )

    val pinyin =
        ImeScript(
            name = "pinyin",
            steps =
                listOf(
                    ImeStep.SetComposingText("n"),
                    ImeStep.SetComposingText("ni"),
                    ImeStep.SetComposingText("ni h"),
                    ImeStep.SetComposingText("ni hao"),
                    ImeStep.CommitText("\u4F60\u597D")
                ),
            expectedFinalText = "\u4F60\u597D"
        )

    val kana =
        ImeScript(
            name = "kana",
            steps =
                listOf(
                    ImeStep.SetComposingText("\u306B"),
                    ImeStep.SetComposingText("\u306B\u307B"),
                    ImeStep.SetComposingText("\u306B\u307B\u3093"),
                    ImeStep.SetComposingText("\u65E5\u672C"),
                    ImeStep.CommitText("\u65E5\u672C")
                ),
            expectedFinalText = "\u65E5\u672C"
        )

    val hangul =
        ImeScript(
            name = "hangul",
            steps =
                listOf(
                    ImeStep.SetComposingText("\u314E"),
                    ImeStep.SetComposingText("\uD558"),
                    ImeStep.SetComposingText("\uD55C"),
                    ImeStep.CommitText("\uD55C"),
                    ImeStep.SetComposingText("\u3131"),
                    ImeStep.SetComposingText("\uADF8"),
                    ImeStep.SetComposingText("\uAE00"),
                    ImeStep.FinishComposingText
                ),
            expectedFinalText = "\uD55C\uAE00"
        )

    val dictation =
        ImeScript(
            name = "dictation",
            steps =
                listOf(
                    ImeStep.CommitText(DICTATION_PHRASE_ONE),
                    ImeStep.CommitText(DICTATION_PHRASE_TWO),
                    ImeStep.SetComposingRegion(
                        DICTATION_PHRASE_ONE.length,
                        DICTATION_PHRASE_ONE.length + DICTATION_PHRASE_TWO.length
                    ),
                    ImeStep.SetComposingText(DICTATION_PHRASE_TWO_FIXED),
                    ImeStep.FinishComposingText
                ),
            expectedFinalText = DICTATION_PHRASE_ONE + DICTATION_PHRASE_TWO_FIXED
        )

    val deleteAtStart =
        ImeScript(
            name = "deleteAtStart",
            steps =
                listOf(
                    ImeStep.DeleteSurrounding(1, 0),
                    ImeStep.SendDelKey()
                ),
            expectedFinalText = ""
        )

    val compositionScripts: List<ImeScript> =
        listOf(latinAutocorrect, pinyin, kana, hangul, dictation)

    fun executeStep(ic: InputConnection, step: ImeStep, offsetBias: Int = 0) {
        when (step) {
            is ImeStep.SetComposingText -> ic.setComposingText(step.text, step.cursorPos)

            is ImeStep.CommitText -> ic.commitText(step.text, step.cursorPos)

            is ImeStep.SetComposingRegion -> ic.setComposingRegion(step.start + offsetBias, step.end + offsetBias)

            is ImeStep.FinishComposingText -> ic.finishComposingText()

            is ImeStep.DeleteSurrounding -> ic.deleteSurroundingText(step.before, step.after)

            is ImeStep.SendDelKey -> {
                ic.sendKeyEvent(KeyEvent(KeyEvent.ACTION_DOWN, step.keyCode))
                ic.sendKeyEvent(KeyEvent(KeyEvent.ACTION_UP, step.keyCode))
            }
        }
    }

    fun formatObservations(
        scriptName: String,
        condition: String,
        candidate: SpikeCandidate,
        observations: List<ImeStepObservation>
    ): String = buildString {
        appendLine("# script=$scriptName condition=$condition candidate=${candidate.name}")
        for (obs in observations) {
            appendLine(
                "step=${obs.stepIndex} call=${obs.call} " +
                    "text=\"${obs.text}\" sel=${obs.selection.start}..${obs.selection.end} " +
                    "composing=${obs.isComposing} expectedComposing=${obs.expectedComposing}"
            )
        }
    }
}
