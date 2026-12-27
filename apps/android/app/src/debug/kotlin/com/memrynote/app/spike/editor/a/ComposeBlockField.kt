package com.memrynote.app.spike.editor.a

import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.text.contextmenu.builder.item
import androidx.compose.foundation.text.contextmenu.modifier.appendTextContextMenuComponents
import androidx.compose.foundation.text.input.TextFieldLineLimits
import androidx.compose.foundation.text.input.TextFieldState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.State
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.runtime.snapshotFlow
import androidx.compose.ui.Modifier
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.focus.onFocusChanged
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.input.key.onPreviewKeyEvent
import androidx.compose.ui.layout.LocalPinnableContainer
import androidx.compose.ui.layout.PinnableContainer
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.TextLayoutResult
import androidx.compose.ui.text.TextRange
import androidx.compose.ui.text.input.KeyboardCapitalization
import androidx.compose.ui.text.input.KeyboardType
import com.memrynote.app.spike.editor.BlockFieldCallbacks
import com.memrynote.app.spike.editor.BlockFieldRegistry
import com.memrynote.app.spike.editor.BlockFieldState
import com.memrynote.app.spike.editor.BlockFieldStyle
import com.memrynote.app.spike.editor.BlockTextModel
import com.memrynote.app.spike.editor.SpikeCandidate
import com.memrynote.core.Block
import kotlinx.coroutines.flow.distinctUntilChanged

@Composable
fun ComposeBlockField(
    block: Block,
    style: BlockFieldStyle,
    callbacks: BlockFieldCallbacks,
    registry: BlockFieldRegistry,
    modifier: Modifier = Modifier
) {
    val useSentinel = registry.candidate == SpikeCandidate.A2
    val blockId = block.id ?: "anon-${block.hashCode()}"
    val fieldState = remember(blockId, registry) { registry.state(blockId) }
    val focusRequester = remember(blockId) { FocusRequester() }
    val focusManager = LocalFocusManager.current
    val styleState = rememberUpdatedState(style)
    val callbacksState = rememberUpdatedState(callbacks)
    val textFieldState = rememberTextFieldStateForBlock(blockId, block, fieldState, registry, useSentinel)
    val handle = remember(blockId, textFieldState, registry, useSentinel) {
        val cfg = ComposeHandleConfig(
            blockId,
            block,
            fieldState,
            textFieldState,
            useSentinel,
            registry,
            focusRequester
        ) { focusManager.clearFocus() }
        ComposeBlockFieldHandle(cfg)
    }
    var isFocused by remember(blockId) { mutableStateOf(fieldState.hasFocus) }
    var lastLayout by remember(blockId) { mutableStateOf<TextLayoutResult?>(null) }
    val tapSpans = remember(blockId) { mutableListOf<VisualTapSpan>() }

    BindComposeFieldLifecycle(block, handle, isFocused, callbacksState)
    ObserveComposeFieldState(textFieldState, handle, useSentinel, callbacksState)

    val interaction =
        ComposeFieldInteraction(focusRequester, { isFocused }, { isFocused = it }, { lastLayout }, tapSpans)
    val fieldModifier = modifier.composeFieldModifier(block, handle, callbacksState, interaction)
    val inputTransform = remember(handle, useSentinel) {
        ComposeInputRules.buildInputTransformation(handle, useSentinel, callbacksState)
    }
    val outputTransform = remember(handle, useSentinel) {
        ComposeInputRules.buildOutputTransformation(handle, useSentinel, styleState, tapSpans)
    }
    val textStyle = remember(style.text, style.ink, style.align) {
        style.text.copy(color = style.ink, textAlign = style.align)
    }

    BasicTextField(
        state = textFieldState,
        modifier = fieldModifier,
        inputTransformation = inputTransform,
        textStyle = textStyle,
        keyboardOptions = remember(style.source) { buildKeyboardOptions(style.source) },
        lineLimits = TextFieldLineLimits.MultiLine(),
        onTextLayout = { getResult -> lastLayout = getResult() },
        cursorBrush = SolidColor(style.ink),
        outputTransformation = outputTransform
    )
}

private data class ComposeFieldInteraction(
    val focusRequester: FocusRequester,
    val isFocused: () -> Boolean,
    val setFocused: (Boolean) -> Unit,
    val layoutProvider: () -> TextLayoutResult?,
    val tapSpans: List<VisualTapSpan>
)

private fun Modifier.composeFieldModifier(
    block: Block,
    handle: ComposeBlockFieldHandle,
    callbacksState: State<BlockFieldCallbacks>,
    interaction: ComposeFieldInteraction
): Modifier = this
    .fillMaxWidth()
    .testTag("field.${handle.blockId}")
    .focusRequester(interaction.focusRequester)
    .onFocusChanged { focusState ->
        if (focusState.isFocused != interaction.isFocused()) {
            interaction.setFocused(focusState.isFocused)
            callbacksState.value.focusChanged(handle, focusState.isFocused)
        }
    }
    .onPreviewKeyEvent { ComposeInputRules.handleKeyEvent(it, handle, callbacksState.value) }
    .appendTextContextMenuComponents {
        val items = callbacksState.value.formatItems(handle)
        if (items.isNotEmpty()) {
            separator()
            for (menuItem in items) {
                item(key = "memry.${menuItem.label}", label = menuItem.label) {
                    menuItem.run()
                    close()
                }
            }
        }
    }
    .chipTapModifier(handle.blockId, interaction.layoutProvider, interaction.tapSpans) { target ->
        callbacksState.value.tapped(handle, target)
    }
    .semantics { if (block.kind == "heading") heading() }

@Composable
private fun rememberTextFieldStateForBlock(
    blockId: String,
    block: Block,
    fieldState: BlockFieldState,
    registry: BlockFieldRegistry,
    useSentinel: Boolean
): TextFieldState = remember(blockId, registry, useSentinel) {
    val existing = fieldState.composeTextFieldState
    if (existing != null && fieldState.composeUsesSentinel == useSentinel) {
        existing
    } else {
        createInitialTextFieldState(block, fieldState, useSentinel)
    }
}

private fun createInitialTextFieldState(
    block: Block,
    fieldState: BlockFieldState,
    useSentinel: Boolean
): TextFieldState {
    val initialShown = if (fieldState.initialized) fieldState.text else BlockTextModel.shownText(block.inline)
    val initialInternal = if (useSentinel) SENTINEL_STR + initialShown else initialShown
    val offset = if (useSentinel) 1 else 0
    val initialSel =
        if (fieldState.initialized) {
            TextRange(
                (fieldState.selection.start + offset).coerceIn(offset, initialInternal.length),
                (fieldState.selection.end + offset).coerceIn(offset, initialInternal.length)
            )
        } else {
            TextRange(initialInternal.length)
        }
    if (!fieldState.initialized) {
        fieldState.initialized = true
        fieldState.text = initialShown
        fieldState.base = initialShown
        fieldState.runs = block.inline
        fieldState.block = block
        fieldState.selection = TextRange(initialShown.length)
    }
    return TextFieldState(initialText = initialInternal, initialSelection = initialSel).also {
        fieldState.composeTextFieldState = it
        fieldState.composeUsesSentinel = useSentinel
    }
}

@Composable
private fun BindComposeFieldLifecycle(
    block: Block,
    handle: ComposeBlockFieldHandle,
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
            handle.beginDetach()
            handle.syncSnapshotToRegistry()
            callbacksState.value.detached(handle)
            handle.registry.unregisterHandle(handle.blockId, handle)
        }
    }

    LaunchedEffect(block) {
        handle.updateBlockReference(block)
        handle.render(block)
        val (wantsFocus, sel) = handle.registry.consumePendingFocus(handle.blockId)
        if (wantsFocus) handle.requestFocus(sel)
    }
}

@Composable
private fun ObserveComposeFieldState(
    textFieldState: TextFieldState,
    handle: ComposeBlockFieldHandle,
    useSentinel: Boolean,
    callbacksState: State<BlockFieldCallbacks>
) {
    LaunchedEffect(textFieldState, handle) {
        snapshotFlow {
            Triple(textFieldState.text.toString(), textFieldState.selection, textFieldState.composition)
        }.distinctUntilChanged().collect { (rawText, rawSel, rawComp) ->
            val hasSentinel = useSentinel && rawText.startsWith(SENTINEL_CHAR)
            if (hasSentinel && rawSel.min == 0 && rawComp == null) {
                textFieldState.edit {
                    selection = TextRange(rawSel.start.coerceAtLeast(1), rawSel.end.coerceAtLeast(1))
                }
            } else {
                emitStateUpdate(handle, rawText, rawSel, rawComp, callbacksState.value)
            }
        }
    }
}

private fun emitStateUpdate(
    handle: ComposeBlockFieldHandle,
    rawText: String,
    rawSel: TextRange,
    rawComp: TextRange?,
    callbacks: BlockFieldCallbacks
) {
    val prevText = handle.fieldState.text
    val prevSel = handle.fieldState.selection
    val extText = handle.externalText(rawText)
    val extSel = handle.externalRange(rawSel)
    val extComp = rawComp?.let { handle.externalRange(it) }?.takeUnless { it.collapsed }
    handle.fieldState.text = extText
    handle.fieldState.selection = extSel
    if (handle.fieldState.hasFocus) {
        handle.recordFocusedSelection(extSel)
    }
    handle.registry.eventLog.recordEmitted(handle.blockId, extText, extSel, extComp)
    if (extText != prevText) callbacks.textChanged(handle)
    if (extSel != prevSel) callbacks.selectionChanged(handle)
}

private fun buildKeyboardOptions(source: Boolean): KeyboardOptions = if (source) {
    KeyboardOptions(
        capitalization = KeyboardCapitalization.None,
        autoCorrectEnabled = false,
        keyboardType = KeyboardType.Ascii
    )
} else {
    KeyboardOptions(
        capitalization = KeyboardCapitalization.Sentences,
        autoCorrectEnabled = true,
        keyboardType = KeyboardType.Text
    )
}
