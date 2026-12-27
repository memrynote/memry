package com.memrynote.app.spike.editor.a

import android.os.Build
import android.view.inputmethod.EditorInfo
import android.view.inputmethod.InputConnection
import android.view.inputmethod.InputConnectionWrapper
import android.view.inputmethod.TextAttribute
import androidx.annotation.RequiresApi
import androidx.compose.foundation.ExperimentalFoundationApi
import androidx.compose.foundation.gestures.awaitEachGesture
import androidx.compose.foundation.gestures.awaitFirstDown
import androidx.compose.foundation.gestures.waitForUpOrCancellation
import androidx.compose.foundation.text.input.InputTransformation
import androidx.compose.foundation.text.input.OutputTransformation
import androidx.compose.foundation.text.input.TextFieldBuffer
import androidx.compose.runtime.State
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.input.key.Key
import androidx.compose.ui.input.key.KeyEvent
import androidx.compose.ui.input.key.KeyEventType
import androidx.compose.ui.input.key.isCtrlPressed
import androidx.compose.ui.input.key.isMetaPressed
import androidx.compose.ui.input.key.isShiftPressed
import androidx.compose.ui.input.key.key
import androidx.compose.ui.input.key.type
import androidx.compose.ui.input.pointer.PointerEventPass
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.PlatformTextInputInterceptor
import androidx.compose.ui.platform.PlatformTextInputMethodRequest
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.TextLayoutResult
import androidx.compose.ui.text.TextRange
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextDecoration
import com.memrynote.app.spike.editor.BlockFieldCallbacks
import com.memrynote.app.spike.editor.BlockFieldRegistry
import com.memrynote.app.spike.editor.BlockFieldStyle
import com.memrynote.app.spike.editor.BlockTapTarget
import com.memrynote.app.spike.editor.BlockTextModel
import com.memrynote.app.spike.editor.EditorKey
import com.memrynote.app.spike.editor.ProposedChange
import com.memrynote.app.spike.editor.layoutSegmentsFor

private const val CHIP_INK_ARGB = 0xFF0B5E86L
private const val CHIP_FILL_ARGB = 0x220B5E86L
private const val CODE_BG_ARGB = 0x1AEBECEDL

internal data class VisualTapSpan(val visualStart: Int, val visualEnd: Int, val target: BlockTapTarget)

private data class ChipExpansion(
    val shownIndex: Int,
    val label: String,
    val visualStart: Int,
    val visualEnd: Int,
    val target: BlockTapTarget?
)

internal object ComposeInputRules {
    @OptIn(ExperimentalFoundationApi::class)
    fun buildInputTransformation(
        handle: ComposeBlockFieldHandle,
        useSentinel: Boolean,
        callbacksState: State<BlockFieldCallbacks>
    ): InputTransformation = InputTransformation {
        if (changes.changeCount != 1) {
            ensureBufferSentinel(this, useSentinel)
            return@InputTransformation
        }
        val rawOrigRange = changes.getOriginalRange(0)
        val rawNewRange = changes.getRange(0)
        val inserted = asCharSequence().subSequence(rawNewRange.min, rawNewRange.max).toString()
        val composingNow = handle.registry.pendingImeComposing ?: (handle.textFieldState.composition != null)

        if (isSentinelBackspace(useSentinel, rawOrigRange, inserted, composingNow)) {
            revertAllChanges()
            selection = TextRange(1)
            callbacksState.value.backspaceAtStart(handle)
            return@InputTransformation
        }
        val extOrigRange = toExternalRange(rawOrigRange, useSentinel)
        val change = ProposedChange(range = extOrigRange, text = inserted, composing = composingNow)
        applyProposedInput(this, handle, change, callbacksState.value)
    }

    fun buildOutputTransformation(
        handle: ComposeBlockFieldHandle,
        useSentinel: Boolean,
        styleState: State<BlockFieldStyle>,
        tapSpans: MutableList<VisualTapSpan>
    ): OutputTransformation = OutputTransformation {
        @Suppress("UNUSED_VARIABLE")
        val version = handle.styleVersion
        val hasLeadingSentinel = useSentinel && length > 0 && charAt(0) == SENTINEL_CHAR
        val baseOffset = if (hasLeadingSentinel) 1 else 0
        val rawText = asCharSequence().toString()
        val shown = if (hasLeadingSentinel) rawText.substring(1) else rawText
        val segs = layoutSegmentsFor(handle.fieldState.runs)
        val expansions = ComposeOutputStyling.computeChipExpansions(segs, shown, baseOffset)
        tapSpans.clear()
        ComposeOutputStyling.applyChipExpansions(this, expansions, tapSpans)
        ComposeOutputStyling.applyMarkStyles(this, segs, expansions, baseOffset)
        val mapping = Triple(expansions, tapSpans, baseOffset)
        ComposeOutputStyling.applyDecorations(this, segs, shown, styleState.value, mapping)
    }

    fun wrapComposingInputConnection(target: InputConnection, registry: BlockFieldRegistry): InputConnection =
        ComposingTrackingInputConnection(target, registry)

    fun buildComposingInterceptor(registry: BlockFieldRegistry): PlatformTextInputInterceptor =
        PlatformTextInputInterceptor { request, nextHandler ->
            val wrapped =
                PlatformTextInputMethodRequest { outAttributes: EditorInfo ->
                    ComposingTrackingInputConnection(request.createInputConnection(outAttributes), registry)
                }
            nextHandler.startInputMethod(wrapped)
        }

    fun handleKeyEvent(keyEvent: KeyEvent, handle: ComposeBlockFieldHandle, callbacks: BlockFieldCallbacks): Boolean {
        if (keyEvent.type != KeyEventType.KeyDown) return false
        val backspaceAtStart =
            keyEvent.key == Key.Backspace && handle.selection == TextRange.Zero && !handle.isComposing
        return if (backspaceAtStart) {
            callbacks.backspaceAtStart(handle)
            true
        } else {
            mapComposeKey(keyEvent)?.let { callbacks.key(handle, it) } ?: false
        }
    }

    private fun isSentinelBackspace(
        useSentinel: Boolean,
        rawOrigRange: TextRange,
        inserted: String,
        composing: Boolean
    ): Boolean {
        val deletedSentinelOnly = rawOrigRange.min == 0 && rawOrigRange.max == 1
        return useSentinel && deletedSentinelOnly && inserted.isEmpty() && !composing
    }

    private fun toExternalRange(raw: TextRange, useSentinel: Boolean): TextRange = if (useSentinel) {
        TextRange((raw.min - 1).coerceAtLeast(0), (raw.max - 1).coerceAtLeast(0))
    } else {
        raw
    }

    private fun applyProposedInput(
        buffer: TextFieldBuffer,
        handle: ComposeBlockFieldHandle,
        change: ProposedChange,
        callbacks: BlockFieldCallbacks
    ) {
        val baseExternalText = handle.externalText(buffer.originalText.toString())
        val baseExternalSel = handle.externalRange(buffer.originalSelection)
        handle.enterProposed(baseExternalText, baseExternalSel)
        val handled = callbacks.proposed(handle, change)
        val queuedMutations = handle.exitProposed()
        handle.registry.eventLog.recordProposed(handle.blockId, change, handled)

        if (handled) {
            buffer.revertAllChanges()
            handle.replayMutations(buffer, queuedMutations)
        } else {
            ensureBufferSentinel(buffer, handle.useSentinel)
            handle.fieldState.runs = BlockTextModel.applyEdit(handle.fieldState.runs, change.range, change.text)
            handle.dirty = true
            handle.typed = true
            handle.bumpStyleVersion()
        }
    }

    private fun ensureBufferSentinel(buffer: TextFieldBuffer, useSentinel: Boolean) {
        if (useSentinel && (buffer.length == 0 || buffer.charAt(0) != SENTINEL_CHAR)) {
            buffer.replace(0, 0, SENTINEL_STR)
        }
    }
}

private object ComposeOutputStyling {
    fun computeChipExpansions(segs: List<BlockTextModel.Segment>, shown: String, baseOffset: Int): List<ChipExpansion> {
        if (shown.indexOf(BlockTextModel.PLACEHOLDER_CHAR) < 0) return emptyList()
        val expansions = mutableListOf<ChipExpansion>()
        var delta = 0
        for (seg in segs) {
            val idx = seg.shownStart
            val validChip = seg.isNode && idx in shown.indices && shown[idx] == BlockTextModel.PLACEHOLDER_CHAR
            if (validChip) {
                val label = BlockTextModel.chipLabel(seg.run)
                val vStart = baseOffset + idx + delta
                val vEnd = vStart + label.length
                expansions += ChipExpansion(idx, label, vStart, vEnd, BlockTextModel.chipTapTarget(seg.run))
                delta += label.length - 1
            }
        }
        return expansions
    }

    private fun toVisualOffset(shownOffset: Int, expansions: List<ChipExpansion>, baseOffset: Int, maxLen: Int): Int {
        if (expansions.isEmpty()) return (baseOffset + shownOffset).coerceIn(0, maxLen)
        var shift = 0
        for (exp in expansions) {
            if (exp.shownIndex >= shownOffset) break
            shift += exp.label.length - 1
        }
        return (baseOffset + shownOffset + shift).coerceIn(0, maxLen)
    }

    fun applyChipExpansions(
        buffer: TextFieldBuffer,
        expansions: List<ChipExpansion>,
        tapSpans: MutableList<VisualTapSpan>
    ) {
        for (exp in expansions) {
            if (exp.visualStart < buffer.length) {
                buffer.replace(exp.visualStart, (exp.visualStart + 1).coerceAtMost(buffer.length), exp.label)
                buffer.addStyle(
                    SpanStyle(
                        color = Color(CHIP_INK_ARGB),
                        background = Color(CHIP_FILL_ARGB),
                        fontWeight = FontWeight.Medium
                    ),
                    exp.visualStart,
                    exp.visualEnd.coerceAtMost(buffer.length)
                )
                exp.target?.let { tapSpans += VisualTapSpan(exp.visualStart, exp.visualEnd, it) }
            }
        }
    }

    fun applyMarkStyles(
        buffer: TextFieldBuffer,
        segs: List<BlockTextModel.Segment>,
        expansions: List<ChipExpansion>,
        baseOffset: Int
    ) {
        for (seg in segs) {
            if (!seg.isNode && seg.run.marks.isNotEmpty()) {
                val vStart = toVisualOffset(seg.shownStart, expansions, baseOffset, buffer.length)
                val vEnd = toVisualOffset(seg.shownEnd, expansions, baseOffset, buffer.length)
                if (vEnd > vStart) buffer.addStyle(spanStyleForMarks(seg.run.marks), vStart, vEnd)
            }
        }
    }

    fun applyDecorations(
        buffer: TextFieldBuffer,
        segs: List<BlockTextModel.Segment>,
        shown: String,
        styleNow: BlockFieldStyle,
        mapping: Triple<List<ChipExpansion>, MutableList<VisualTapSpan>, Int>
    ) {
        val decorators = styleNow.decorators
        if (decorators.isEmpty()) return
        val (expansions, tapSpans, baseOffset) = mapping
        val marksLookup: (Int) -> Set<String> = { idx -> BlockTextModel.marksAt(segs, idx) }
        for (i in decorators.indices) {
            val decorations = decorators[i].decorate(shown, marksLookup, styleNow)
            for (j in decorations.indices) {
                val dec = decorations[j]
                val vStart = toVisualOffset(dec.range.min, expansions, baseOffset, buffer.length)
                val vEnd = toVisualOffset(dec.range.max, expansions, baseOffset, buffer.length)
                if (vEnd > vStart) {
                    buffer.addStyle(
                        SpanStyle(
                            color = dec.color ?: Color.Unspecified,
                            background = dec.background ?: Color.Unspecified,
                            fontWeight = if (dec.pill) FontWeight.Medium else null
                        ),
                        vStart,
                        vEnd
                    )
                    dec.tap?.let { tapSpans += VisualTapSpan(vStart, vEnd, it) }
                }
            }
        }
    }
}

internal fun Modifier.chipTapModifier(
    blockId: String,
    layoutProvider: () -> TextLayoutResult?,
    tapSpans: List<VisualTapSpan>,
    onTap: (BlockTapTarget) -> Unit
): Modifier = pointerInput(blockId) {
    awaitEachGesture {
        val down = awaitFirstDown(requireUnconsumed = false, pass = PointerEventPass.Initial)
        val up = waitForUpOrCancellation(pass = PointerEventPass.Initial) ?: return@awaitEachGesture
        if ((up.position - down.position).getDistance() <= viewConfiguration.touchSlop) {
            val hit = layoutProvider()?.let { findVisualTapTarget(it, up.position, tapSpans) }
            if (hit != null) {
                up.consume()
                onTap(hit)
            }
        }
    }
}

private fun findVisualTapTarget(
    layout: TextLayoutResult,
    offset: Offset,
    tapSpans: List<VisualTapSpan>
): BlockTapTarget? {
    val textLen = layout.layoutInput.text.length
    val tappedChar = layout.getOffsetForPosition(offset)
    return tapSpans.firstOrNull { span ->
        if (span.visualStart >= textLen) {
            false
        } else {
            val firstBox = layout.getBoundingBox(span.visualStart)
            val lastIdx = (span.visualEnd - 1).coerceIn(span.visualStart, textLen - 1)
            val lastBox = layout.getBoundingBox(lastIdx)
            val inBox = offset.x in firstBox.left..lastBox.right && offset.y in firstBox.top..lastBox.bottom
            inBox || tappedChar in span.visualStart until span.visualEnd
        }
    }?.target
}

private fun mapComposeKey(keyEvent: KeyEvent): EditorKey? = if (keyEvent.isCtrlPressed || keyEvent.isMetaPressed) {
    mapCtrlComposeKey(keyEvent.key, keyEvent.isShiftPressed)
} else {
    mapPlainComposeKey(keyEvent.key, keyEvent.isShiftPressed)
}

private fun mapCtrlComposeKey(key: Key, shift: Boolean): EditorKey? = when (key) {
    Key.Z -> if (shift) EditorKey.Redo else EditorKey.Undo
    Key.B -> EditorKey.Bold
    Key.I -> EditorKey.Italic
    Key.U -> EditorKey.Underline
    else -> null
}

private fun mapPlainComposeKey(key: Key, shift: Boolean): EditorKey? = when (key) {
    Key.Enter -> if (shift) null else EditorKey.Enter
    Key.Tab -> if (shift) EditorKey.ShiftTab else EditorKey.Tab
    Key.Escape -> EditorKey.Escape
    else -> null
}

private fun spanStyleForMarks(marks: List<String>): SpanStyle {
    var weight: FontWeight? = null
    var fontStyle: FontStyle? = null
    var family: FontFamily? = null
    var bg = Color.Unspecified
    val decorations = mutableListOf<TextDecoration>()
    for (mark in marks) {
        when (mark) {
            "bold" -> weight = FontWeight.Bold

            "italic" -> fontStyle = FontStyle.Italic

            "underline" -> decorations += TextDecoration.Underline

            "strike" -> decorations += TextDecoration.LineThrough

            "code" -> {
                family = FontFamily.Monospace
                bg = Color(CODE_BG_ARGB)
            }
        }
    }
    return SpanStyle(
        fontWeight = weight,
        fontStyle = fontStyle,
        fontFamily = family,
        background = bg,
        textDecoration = if (decorations.isEmpty()) null else TextDecoration.combine(decorations)
    )
}

private class ComposingTrackingInputConnection(target: InputConnection, private val registry: BlockFieldRegistry) :
    InputConnectionWrapper(target, false) {
    private var batchDepth = 0

    override fun beginBatchEdit(): Boolean {
        batchDepth += 1
        return super.beginBatchEdit()
    }

    override fun endBatchEdit(): Boolean {
        val result = super.endBatchEdit()
        batchDepth = (batchDepth - 1).coerceAtLeast(0)
        if (batchDepth == 0) registry.pendingImeComposing = null
        return result
    }

    override fun setComposingText(text: CharSequence?, newCursorPosition: Int): Boolean {
        registry.pendingImeComposing = !text.isNullOrEmpty()
        return try {
            super.setComposingText(text, newCursorPosition)
        } finally {
            if (batchDepth == 0) registry.pendingImeComposing = null
        }
    }

    @RequiresApi(Build.VERSION_CODES.TIRAMISU)
    override fun setComposingText(text: CharSequence, newCursorPosition: Int, textAttribute: TextAttribute?): Boolean {
        registry.pendingImeComposing = text.isNotEmpty()
        return try {
            super.setComposingText(text, newCursorPosition, textAttribute)
        } finally {
            if (batchDepth == 0) registry.pendingImeComposing = null
        }
    }

    override fun setComposingRegion(start: Int, end: Int): Boolean {
        registry.pendingImeComposing = start != end
        return try {
            super.setComposingRegion(start, end)
        } finally {
            if (batchDepth == 0) registry.pendingImeComposing = null
        }
    }

    override fun commitText(text: CharSequence?, newCursorPosition: Int): Boolean {
        registry.pendingImeComposing = false
        return try {
            super.commitText(text, newCursorPosition)
        } finally {
            if (batchDepth == 0) registry.pendingImeComposing = null
        }
    }

    @RequiresApi(Build.VERSION_CODES.TIRAMISU)
    override fun commitText(text: CharSequence, newCursorPosition: Int, textAttribute: TextAttribute?): Boolean {
        registry.pendingImeComposing = false
        return try {
            super.commitText(text, newCursorPosition, textAttribute)
        } finally {
            if (batchDepth == 0) registry.pendingImeComposing = null
        }
    }

    override fun finishComposingText(): Boolean {
        registry.pendingImeComposing = false
        return try {
            super.finishComposingText()
        } finally {
            if (batchDepth == 0) registry.pendingImeComposing = null
        }
    }
}
