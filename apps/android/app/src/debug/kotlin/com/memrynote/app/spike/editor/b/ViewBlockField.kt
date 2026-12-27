package com.memrynote.app.spike.editor.b

import android.app.Activity
import android.content.Context
import android.content.ContextWrapper
import android.text.Editable
import androidx.compose.foundation.focusable
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.State
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.layout.LocalPinnableContainer
import androidx.compose.ui.layout.PinnableContainer
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.TextRange
import androidx.compose.ui.viewinterop.AndroidView
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.WindowInsetsControllerCompat
import com.memrynote.app.spike.editor.BlockFieldCallbacks
import com.memrynote.app.spike.editor.BlockFieldHandle
import com.memrynote.app.spike.editor.BlockFieldRegistry
import com.memrynote.app.spike.editor.BlockFieldState
import com.memrynote.app.spike.editor.BlockFieldStyle
import com.memrynote.app.spike.editor.BlockTapTarget
import com.memrynote.app.spike.editor.BlockTextModel
import com.memrynote.app.spike.editor.EditorKey
import com.memrynote.app.spike.editor.FieldMenuItem
import com.memrynote.app.spike.editor.ProposedChange
import com.memrynote.core.Block
import com.memrynote.core.InlineRun

internal sealed interface PendingViewMutation {
    data class Replace(val range: TextRange, val text: String, val chipRun: InlineRun? = null) :
        PendingViewMutation

    data class SetSelection(val range: TextRange) : PendingViewMutation
}

@Suppress("TooManyFunctions") // Implements 12-method BlockFieldHandle contract plus EditText bridge.
internal class ViewBlockFieldHandle(
    override val blockId: String,
    initialBlock: Block,
    val fieldState: BlockFieldState,
    val registry: BlockFieldRegistry
) : BlockFieldHandle {
    var editText: BlockEditText? = null
    private var currentBlock: Block = initialBlock
    var currentStyle: BlockFieldStyle? = null

    private var inProposed: Boolean = false
    private var proposedBaseText: String = ""
    private var proposedBaseSelection: TextRange = TextRange.Zero
    private val pendingMutations = mutableListOf<PendingViewMutation>()

    override val block: Block
        get() = currentBlock

    override val text: String
        get() = if (inProposed) proposedBaseText else (editText?.text?.toString() ?: fieldState.text)

    override val selection: TextRange
        get() = if (inProposed) proposedBaseSelection else (editText?.currentSelectionRange() ?: fieldState.selection)

    override val isComposing: Boolean
        get() = editText?.isComposingNow() == true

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

    override val canUndoTyping: Boolean
        get() = (editText?.undoSteps ?: 0) > 0

    override val canRedoTyping: Boolean
        get() = (editText?.redoSteps ?: 0) > 0

    override fun undoTyping() {
        val view = editText ?: return
        if (view.performTypingUndo()) syncToRegistry(view)
    }

    override fun redoTyping() {
        val view = editText ?: return
        if (view.performTypingRedo()) syncToRegistry(view)
    }

    override fun render(block: Block) {
        currentBlock = block
        fieldState.block = block
        val view = editText
        view?.isHeadingBlock = block.kind == "heading"
        if (dirty) return

        val shown = BlockTextModel.shownText(block.inline)
        fieldState.runs = block.inline
        base = shown
        val targetSel = clampRange(pendingSelection ?: selection, shown.length)
        pendingSelection = null
        fieldState.text = shown
        fieldState.selection = targetSel
        view?.let { syncViewRenderedState(it, shown, targetSel) }
    }

    override fun replace(range: TextRange, text: String) {
        applyDirectOrQueuedReplace(range, text, chipRun = null)
    }

    override fun replaceWithChip(range: TextRange, run: InlineRun) {
        applyDirectOrQueuedReplace(range, BlockTextModel.PLACEHOLDER, chipRun = run)
    }

    override fun insertAtCaret(text: String) {
        replace(selection, text)
    }

    override fun setSelection(range: TextRange) {
        if (inProposed) {
            pendingMutations += PendingViewMutation.SetSelection(range)
            return
        }
        val view = editText
        val clamped = clampRange(range, view?.text?.length ?: fieldState.text.length)
        fieldState.selection = clamped
        view?.setSelection(clamped.start, clamped.end)
    }

    override fun coreOffset(utf16: Int): Int =
        BlockTextModel.coreOffset(fieldState.runs, utf16.coerceIn(0, text.length))

    override fun marksAt(utf16: Int): Set<String> = BlockTextModel.marksAt(fieldState.runs, utf16)

    override fun chipRange(match: (InlineRun) -> Boolean): TextRange? = BlockTextModel.chipRange(fieldState.runs, match)

    override fun requestFocus(selection: TextRange?) {
        if (selection != null) {
            pendingSelection = selection
        }
        fieldState.hasFocus = true
        val view = editText ?: return
        if (!view.isFocused) view.requestFocus()
        if (selection != null) {
            setSelection(selection)
        }
        val imeVisible = ViewCompat.getRootWindowInsets(view)?.isVisible(WindowInsetsCompat.Type.ime()) == true
        if (!imeVisible) {
            view.context.findActivity()?.window?.let { window ->
                WindowInsetsControllerCompat(window, view).show(WindowInsetsCompat.Type.ime())
            }
        }
    }

    override fun clearFocus() {
        fieldState.hasFocus = false
        editText?.clearFocus()
    }

    fun updateBlockReference(block: Block) {
        currentBlock = block
        fieldState.block = block
        editText?.isHeadingBlock = block.kind == "heading"
    }

    fun enterProposed(baseText: String, baseSelection: TextRange) {
        inProposed = true
        proposedBaseText = baseText
        proposedBaseSelection = baseSelection
        pendingMutations.clear()
    }

    fun exitProposed(): List<PendingViewMutation> {
        inProposed = false
        val copy = pendingMutations.toList()
        pendingMutations.clear()
        return copy
    }

    fun replayOnEditable(editable: Editable, mutations: List<PendingViewMutation>, view: BlockEditText) {
        for (mutation in mutations) {
            when (mutation) {
                is PendingViewMutation.Replace -> {
                    val clamped = clampRange(mutation.range, editable.length)
                    fieldState.runs = BlockTextModel.applyEdit(
                        fieldState.runs,
                        clamped,
                        mutation.text,
                        mutation.chipRun
                    )
                    editable.replace(clamped.min, clamped.max, mutation.text)
                    view.setSelection((clamped.min + mutation.text.length).coerceIn(0, editable.length))
                }

                is PendingViewMutation.SetSelection -> {
                    val clamped = clampRange(mutation.range, editable.length)
                    view.setSelection(clamped.start, clamped.end)
                }
            }
        }
        currentStyle?.let { view.applySpans(fieldState.runs, it) }
        syncToRegistry(view)
    }

    fun syncToRegistry(view: BlockEditText) {
        val currentText = view.text?.toString().orEmpty()
        val currentSel = view.currentSelectionRange()
        fieldState.text = currentText
        fieldState.selection = currentSel
        registry.eventLog.recordEmitted(blockId, currentText, currentSel, view.currentComposingRange())
    }

    private fun applyDirectOrQueuedReplace(range: TextRange, replacement: String, chipRun: InlineRun?) {
        if (inProposed) {
            pendingMutations += PendingViewMutation.Replace(range, replacement, chipRun)
            dirty = true
            typed = true
            return
        }
        val view = editText
        val editable = view?.text
        if (view != null && editable != null) {
            val clamped = clampRange(range, editable.length)
            fieldState.runs = BlockTextModel.applyEdit(fieldState.runs, clamped, replacement, chipRun)
            view.suppressWatcher = true
            view.beginBatchEdit()
            try {
                editable.replace(clamped.min, clamped.max, replacement)
                view.setSelection((clamped.min + replacement.length).coerceIn(0, editable.length))
                currentStyle?.let { view.applySpans(fieldState.runs, it) }
            } finally {
                view.endBatchEdit()
                view.suppressWatcher = false
            }
            dirty = true
            typed = true
            syncToRegistry(view)
        }
    }

    private fun syncViewRenderedState(view: BlockEditText, shown: String, targetSel: TextRange) {
        if (view.text?.toString() != shown) {
            view.suppressWatcher = true
            try {
                view.setText(shown)
                view.invalidateSpanCache()
                view.setSelection(targetSel.start, targetSel.end)
                view.resetUndoTracking()
            } finally {
                view.suppressWatcher = false
            }
        } else if (view.currentSelectionRange() != targetSel) {
            view.setSelection(targetSel.start, targetSel.end)
        }
        currentStyle?.let { view.applySpans(fieldState.runs, it) }
    }

    private fun clampRange(range: TextRange, maxLen: Int): TextRange =
        TextRange(range.start.coerceIn(0, maxLen), range.end.coerceIn(0, maxLen))
}

@Composable
fun ViewBlockField(
    block: Block,
    style: BlockFieldStyle,
    callbacks: BlockFieldCallbacks,
    registry: BlockFieldRegistry,
    modifier: Modifier = Modifier
) {
    val blockId = block.id ?: "anon-${block.hashCode()}"
    val fieldState = remember(blockId, registry) { registry.state(blockId) }
    val callbacksState = rememberUpdatedState(callbacks)
    val styleState = rememberUpdatedState(style)
    val handle = rememberViewHandle(blockId, block, fieldState, registry)
    var isFocused by remember(blockId) { mutableStateOf(fieldState.hasFocus) }

    val viewListener = remember(handle) {
        buildViewListener(handle, callbacksState, styleState) { focused ->
            if (focused != isFocused) {
                isFocused = focused
                callbacksState.value.focusChanged(handle, focused)
            }
        }
    }

    AndroidView(
        factory = { context -> BlockEditText(context) },
        modifier = modifier.fillMaxWidth().testTag("field.$blockId").focusable(),
        onReset = { view -> resetBlockEditText(view) },
        onRelease = { view ->
            view.listener = null
            if (handle.editText === view) handle.editText = null
        },
        update = { view -> updateBlockEditText(view, handle, block, style, viewListener) }
    )
    BindViewFieldLifecycle(block, handle, isFocused, callbacksState)
}

@Composable
private fun rememberViewHandle(
    blockId: String,
    block: Block,
    fieldState: BlockFieldState,
    registry: BlockFieldRegistry
): ViewBlockFieldHandle = remember(blockId, registry) {
    if (!fieldState.initialized) {
        val shown = BlockTextModel.shownText(block.inline)
        fieldState.initialized = true
        fieldState.text = shown
        fieldState.base = shown
        fieldState.runs = block.inline
        fieldState.block = block
        fieldState.selection = TextRange(shown.length)
    }
    ViewBlockFieldHandle(blockId, block, fieldState, registry)
}

@Composable
private fun BindViewFieldLifecycle(
    block: Block,
    handle: ViewBlockFieldHandle,
    isFocused: Boolean,
    callbacksState: State<BlockFieldCallbacks>
) {
    val pinnableContainer = LocalPinnableContainer.current
    DisposableEffect(isFocused, pinnableContainer) {
        val pinned: PinnableContainer.PinnedHandle? = if (isFocused) pinnableContainer?.pin() else null
        onDispose { pinned?.release() }
    }
    DisposableEffect(handle, handle.registry) {
        handle.registry.registerHandle(handle.blockId, handle)
        callbacksState.value.attached(handle)
        val (wantsFocus, sel) = handle.registry.consumePendingFocus(handle.blockId)
        if (wantsFocus || handle.fieldState.hasFocus) {
            handle.requestFocus(sel ?: handle.fieldState.pendingSelection)
        }
        onDispose {
            handle.editText?.let {
                it.listener = null
                handle.syncToRegistry(it)
            }
            callbacksState.value.detached(handle)
            handle.registry.unregisterHandle(handle.blockId, handle)
        }
    }
    LaunchedEffect(block) {
        val (wantsFocus, sel) = handle.registry.consumePendingFocus(handle.blockId)
        if (wantsFocus) handle.requestFocus(sel)
    }
}

private fun resetBlockEditText(view: BlockEditText) {
    view.listener = null
    view.suppressWatcher = true
    try {
        view.setText("")
        view.invalidateSpanCache()
        view.resetUndoTracking()
    } finally {
        view.suppressWatcher = false
    }
}

private fun updateBlockEditText(
    view: BlockEditText,
    handle: ViewBlockFieldHandle,
    block: Block,
    style: BlockFieldStyle,
    listener: BlockEditTextListener
) {
    handle.editText = view
    handle.currentStyle = style
    handle.updateBlockReference(block)
    view.tag = "field.${handle.blockId}"
    view.listener = listener
    view.applyStyle(style)
    view.isHeadingBlock = block.kind == "heading"

    if (handle.dirty) {
        restoreDirtyViewText(view, handle.fieldState, style)
    } else {
        handle.render(block)
    }

    val (wantsFocus, sel) = handle.registry.consumePendingFocus(handle.blockId)
    if (wantsFocus || handle.fieldState.hasFocus) {
        handle.requestFocus(sel ?: handle.fieldState.pendingSelection)
    }
}

private fun restoreDirtyViewText(view: BlockEditText, fieldState: BlockFieldState, style: BlockFieldStyle) {
    if (view.text?.toString() != fieldState.text) {
        view.suppressWatcher = true
        try {
            view.setText(fieldState.text)
            view.invalidateSpanCache()
            val sel = fieldState.pendingSelection ?: fieldState.selection
            view.setSelection(
                sel.start.coerceIn(0, fieldState.text.length),
                sel.end.coerceIn(0, fieldState.text.length)
            )
        } finally {
            view.suppressWatcher = false
        }
    }
    view.applySpans(fieldState.runs, style)
}

private fun buildViewListener(
    handle: ViewBlockFieldHandle,
    callbacksState: State<BlockFieldCallbacks>,
    styleState: State<BlockFieldStyle>,
    onFocusUpdate: (Boolean) -> Unit
): BlockEditTextListener {
    var lastMutations: List<PendingViewMutation> = emptyList()
    return object : BlockEditTextListener {
        override fun onProposed(change: ProposedChange, preText: String, preSelection: TextRange): Boolean {
            handle.enterProposed(preText, preSelection)
            val handled = callbacksState.value.proposed(handle, change)
            lastMutations = handle.exitProposed()
            handle.registry.eventLog.recordProposed(handle.blockId, change, handled)
            return handled
        }

        override fun onReplayMutations(editable: Editable) {
            val view = handle.editText ?: return
            handle.replayOnEditable(editable, lastMutations, view)
            lastMutations = emptyList()
        }

        override fun onAfterAcceptedChange(range: TextRange, inserted: String) {
            handle.fieldState.runs = BlockTextModel.applyEdit(handle.fieldState.runs, range, inserted)
            handle.dirty = true
            handle.typed = true
            val view = handle.editText ?: return
            view.applySpans(handle.fieldState.runs, styleState.value)
            handle.syncToRegistry(view)
            callbacksState.value.textChanged(handle)
        }

        override fun onBackspaceAtStart() = callbacksState.value.backspaceAtStart(handle)

        override fun onKey(key: EditorKey): Boolean = callbacksState.value.key(handle, key)

        override fun onTapped(target: BlockTapTarget) = callbacksState.value.tapped(handle, target)

        override fun onSelectionChanged(selection: TextRange) {
            val prev = handle.fieldState.selection
            handle.fieldState.selection = selection
            handle.editText?.let { handle.syncToRegistry(it) }
            if (selection != prev) callbacksState.value.selectionChanged(handle)
        }

        override fun onFocusChanged(focused: Boolean) = onFocusUpdate(focused)

        override fun onFormatItems(): List<FieldMenuItem> = callbacksState.value.formatItems(handle)
    }
}

private tailrec fun Context.findActivity(): Activity? = when (this) {
    is Activity -> this
    is ContextWrapper -> baseContext.findActivity()
    else -> null
}
