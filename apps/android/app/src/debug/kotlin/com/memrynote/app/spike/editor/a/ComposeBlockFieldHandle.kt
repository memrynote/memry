package com.memrynote.app.spike.editor.a

import androidx.compose.foundation.ExperimentalFoundationApi
import androidx.compose.foundation.text.input.TextFieldBuffer
import androidx.compose.foundation.text.input.TextFieldState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.text.TextRange
import com.memrynote.app.spike.editor.BlockFieldHandle
import com.memrynote.app.spike.editor.BlockFieldRegistry
import com.memrynote.app.spike.editor.BlockFieldState
import com.memrynote.app.spike.editor.BlockTextModel
import com.memrynote.core.Block
import com.memrynote.core.InlineRun

internal const val SENTINEL_CHAR: Char = '\u200B'
internal const val SENTINEL_STR: String = "\u200B"

internal sealed interface PendingComposeMutation {
    data class Replace(val range: TextRange, val text: String, val chipRun: InlineRun? = null) :
        PendingComposeMutation

    data class SetSelection(val range: TextRange) : PendingComposeMutation
}

internal data class ComposeHandleConfig(
    val blockId: String,
    val initialBlock: Block,
    val fieldState: BlockFieldState,
    val textFieldState: TextFieldState,
    val useSentinel: Boolean,
    val registry: BlockFieldRegistry,
    val focusRequester: FocusRequester,
    val onClearFocus: () -> Unit
)

@Suppress("TooManyFunctions") // Implements 12-method BlockFieldHandle contract plus Compose buffer sync.
@OptIn(ExperimentalFoundationApi::class)
internal class ComposeBlockFieldHandle(private val config: ComposeHandleConfig) : BlockFieldHandle {
    override val blockId: String
        get() = config.blockId
    val fieldState: BlockFieldState
        get() = config.fieldState
    val textFieldState: TextFieldState
        get() = config.textFieldState
    val useSentinel: Boolean
        get() = config.useSentinel
    val registry: BlockFieldRegistry
        get() = config.registry
    val focusRequester: FocusRequester
        get() = config.focusRequester
    private val onClearFocus: () -> Unit
        get() = config.onClearFocus

    private var currentBlock: Block = config.initialBlock
    var styleVersion by mutableIntStateOf(0)
        private set

    private var inProposed: Boolean = false
    private var proposedBaseText: String = ""
    private var proposedBaseSelection: TextRange = TextRange.Zero
    private var detaching: Boolean = false
    private var lastFocusedSelection: TextRange? = null
    private val pendingMutations = mutableListOf<PendingComposeMutation>()

    override val block: Block
        get() = currentBlock

    override val text: String
        get() = if (inProposed) proposedBaseText else externalText(textFieldState.text.toString())

    override val selection: TextRange
        get() = when {
            inProposed -> proposedBaseSelection
            detaching -> lastFocusedSelection ?: externalRange(textFieldState.selection)
            else -> externalRange(textFieldState.selection)
        }

    override val isComposing: Boolean
        get() {
            val comp = textFieldState.composition ?: return false
            if (useSentinel && comp.min == 0 && comp.max <= 1) return false
            return !comp.collapsed
        }

    override var dirty: Boolean
        get() = fieldState.dirty
        set(value) {
            fieldState.dirty = value
        }

    override var base: String
        get() = fieldState.base
        set(value) {
            fieldState.base = value
        }

    override var typed: Boolean
        get() = fieldState.typed
        set(value) {
            fieldState.typed = value
        }

    override var pendingSelection: TextRange?
        get() = fieldState.pendingSelection
        set(value) {
            fieldState.pendingSelection = value
        }

    @Suppress("DEPRECATION")
    override val canUndoTyping: Boolean
        get() = textFieldState.undoState.canUndo

    @Suppress("DEPRECATION")
    override val canRedoTyping: Boolean
        get() = textFieldState.undoState.canRedo

    @Suppress("DEPRECATION")
    override fun undoTyping() {
        if (!textFieldState.undoState.canUndo) return
        textFieldState.undoState.undo()
        ensureSentinelPresent()
        syncSnapshotToRegistry()
    }

    @Suppress("DEPRECATION")
    override fun redoTyping() {
        if (!textFieldState.undoState.canRedo) return
        textFieldState.undoState.redo()
        ensureSentinelPresent()
        syncSnapshotToRegistry()
    }

    override fun render(block: Block) {
        currentBlock = block
        fieldState.block = block
        if (dirty) return

        val shown = BlockTextModel.shownText(block.inline)
        fieldState.runs = block.inline
        base = shown

        val targetSel =
            (pendingSelection ?: selection).let { clampRange(it, shown.length) }
        pendingSelection = null

        val desiredInternal = toInternalText(shown)
        val desiredSelection = toInternalRange(targetSel)
        if (textFieldState.text.toString() != desiredInternal ||
            textFieldState.selection != desiredSelection
        ) {
            textFieldState.edit {
                replace(0, length, desiredInternal)
                selection = desiredSelection
            }
        }
        @Suppress("DEPRECATION")
        textFieldState.undoState.clearHistory()
        fieldState.text = shown
        fieldState.selection = targetSel
        bumpStyleVersion()
    }

    override fun replace(range: TextRange, text: String) {
        if (inProposed) {
            pendingMutations += PendingComposeMutation.Replace(range, text)
            dirty = true
            typed = true
            return
        }
        val current = this.text
        val clamped = clampRange(range, current.length)
        fieldState.runs = BlockTextModel.applyEdit(fieldState.runs, clamped, text)
        val internal = toInternalRange(clamped)
        textFieldState.edit {
            replace(internal.min, internal.max, text)
            val caret = internal.min + text.length
            selection = TextRange(caret)
        }
        dirty = true
        typed = true
        syncSnapshotToRegistry()
        bumpStyleVersion()
    }

    override fun replaceWithChip(range: TextRange, run: InlineRun) {
        if (inProposed) {
            pendingMutations += PendingComposeMutation.Replace(range, BlockTextModel.PLACEHOLDER, run)
            dirty = true
            typed = true
            return
        }
        val current = this.text
        val clamped = clampRange(range, current.length)
        fieldState.runs = BlockTextModel.applyEdit(fieldState.runs, clamped, BlockTextModel.PLACEHOLDER, run)
        val internal = toInternalRange(clamped)
        textFieldState.edit {
            replace(internal.min, internal.max, BlockTextModel.PLACEHOLDER)
            val caret = internal.min + 1
            selection = TextRange(caret)
        }
        dirty = true
        typed = true
        syncSnapshotToRegistry()
        bumpStyleVersion()
    }

    override fun insertAtCaret(text: String) {
        replace(selection, text)
    }

    override fun setSelection(range: TextRange) {
        if (inProposed) {
            pendingMutations += PendingComposeMutation.SetSelection(range)
            return
        }
        val clamped = clampRange(range, text.length)
        val internal = toInternalRange(clamped)
        textFieldState.edit {
            selection = internal
        }
        fieldState.selection = clamped
        lastFocusedSelection = clamped
    }

    override fun coreOffset(utf16: Int): Int =
        BlockTextModel.coreOffset(fieldState.runs, utf16.coerceIn(0, text.length))

    override fun marksAt(utf16: Int): Set<String> = BlockTextModel.marksAt(fieldState.runs, utf16)

    override fun chipRange(match: (InlineRun) -> Boolean): TextRange? = BlockTextModel.chipRange(fieldState.runs, match)

    override fun requestFocus(selection: TextRange?) {
        if (selection != null) {
            pendingSelection = selection
            setSelection(selection)
        }
        fieldState.hasFocus = true
        runCatching { focusRequester.requestFocus() }
    }

    override fun clearFocus() {
        fieldState.hasFocus = false
        onClearFocus()
    }

    fun updateBlockReference(block: Block) {
        currentBlock = block
        fieldState.block = block
    }

    fun enterProposed(baseText: String, baseSelection: TextRange) {
        inProposed = true
        proposedBaseText = baseText
        proposedBaseSelection = baseSelection
        pendingMutations.clear()
    }

    fun exitProposed(): List<PendingComposeMutation> {
        inProposed = false
        val copy = pendingMutations.toList()
        pendingMutations.clear()
        return copy
    }

    fun replayMutations(buffer: TextFieldBuffer, mutations: List<PendingComposeMutation>) {
        for (mutation in mutations) {
            when (mutation) {
                is PendingComposeMutation.Replace -> {
                    val curExtLen = externalLength(buffer.length)
                    val clamped = clampRange(mutation.range, curExtLen)
                    fieldState.runs =
                        BlockTextModel.applyEdit(
                            fieldState.runs,
                            clamped,
                            mutation.text,
                            mutation.chipRun
                        )
                    val internal = toInternalRange(clamped)
                    val safeStart = internal.min.coerceIn(sentinelOffset(), buffer.length)
                    val safeEnd = internal.max.coerceIn(safeStart, buffer.length)
                    buffer.replace(safeStart, safeEnd, mutation.text)
                    val caret = safeStart + mutation.text.length
                    buffer.selection = TextRange(caret)
                }

                is PendingComposeMutation.SetSelection -> {
                    val curExtLen = externalLength(buffer.length)
                    val clamped = clampRange(mutation.range, curExtLen)
                    buffer.selection = toInternalRange(clamped)
                }
            }
        }
        if (useSentinel && (buffer.length == 0 || buffer.charAt(0) != SENTINEL_CHAR)) {
            buffer.replace(0, 0, SENTINEL_STR)
        }
        if (useSentinel && buffer.selection.min == 0) {
            buffer.selection =
                TextRange(
                    buffer.selection.start.coerceAtLeast(1),
                    buffer.selection.end.coerceAtLeast(1)
                )
        }
        fieldState.text = externalText(buffer.asCharSequence().toString())
        fieldState.selection = externalRange(buffer.selection)
        bumpStyleVersion()
    }

    fun bumpStyleVersion() {
        styleVersion += 1
    }

    fun recordFocusedSelection(selection: TextRange) {
        lastFocusedSelection = selection
    }

    fun beginDetach() {
        detaching = true
    }

    fun syncSnapshotToRegistry() {
        val extText = externalText(textFieldState.text.toString())
        val extSel =
            if (detaching) {
                lastFocusedSelection ?: externalRange(textFieldState.selection)
            } else {
                externalRange(textFieldState.selection)
            }
        val extComp = textFieldState.composition?.let { externalRange(it) }?.takeUnless { it.collapsed }
        fieldState.text = extText
        fieldState.selection = extSel
        if (BlockTextModel.shownText(fieldState.runs) != extText) {
            fieldState.runs =
                listOf(InlineRun(text = extText, marks = emptyList(), markAttrs = emptyMap(), target = null))
        }
        registry.eventLog.recordEmitted(blockId, extText, extSel, extComp)
    }

    fun ensureSentinelPresent() {
        if (!useSentinel) return
        val cur = textFieldState.text
        if (cur.isEmpty() || cur[0] != SENTINEL_CHAR) {
            textFieldState.edit {
                replace(0, 0, SENTINEL_STR)
                selection = TextRange(selection.start.coerceAtLeast(1), selection.end.coerceAtLeast(1))
            }
        }
    }

    fun externalText(raw: String): String = if (useSentinel && raw.startsWith(SENTINEL_CHAR)) raw.substring(1) else raw

    fun externalRange(raw: TextRange): TextRange {
        if (!useSentinel) return raw
        return TextRange(
            (raw.start - 1).coerceAtLeast(0),
            (raw.end - 1).coerceAtLeast(0)
        )
    }

    fun toInternalText(external: String): String = if (useSentinel) SENTINEL_STR + external else external

    fun toInternalRange(external: TextRange): TextRange {
        val offset = sentinelOffset()
        return TextRange(external.start + offset, external.end + offset)
    }

    fun sentinelOffset(): Int = if (useSentinel) 1 else 0

    private fun externalLength(internalLength: Int): Int =
        if (useSentinel) (internalLength - 1).coerceAtLeast(0) else internalLength

    private fun clampRange(range: TextRange, maxLen: Int): TextRange =
        TextRange(range.start.coerceIn(0, maxLen), range.end.coerceIn(0, maxLen))
}
