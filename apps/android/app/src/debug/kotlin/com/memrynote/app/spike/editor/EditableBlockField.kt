package com.memrynote.app.spike.editor

import androidx.compose.runtime.Composable
import androidx.compose.runtime.Immutable
import androidx.compose.runtime.Stable
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.TextRange
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.style.TextAlign
import com.memrynote.app.spike.editor.a.ComposeBlockField
import com.memrynote.app.spike.editor.b.ViewBlockField
import com.memrynote.core.Block
import com.memrynote.core.InlineRun

@Composable
fun EditableBlockField(
    block: Block,
    style: BlockFieldStyle,
    callbacks: BlockFieldCallbacks,
    registry: BlockFieldRegistry,
    modifier: Modifier = Modifier
) {
    when (registry.candidate) {
        SpikeCandidate.A1, SpikeCandidate.A2 ->
            ComposeBlockField(
                block = block,
                style = style,
                callbacks = callbacks,
                registry = registry,
                modifier = modifier
            )

        SpikeCandidate.B ->
            ViewBlockField(
                block = block,
                style = style,
                callbacks = callbacks,
                registry = registry,
                modifier = modifier
            )
    }
}

@Immutable
data class BlockFieldStyle(
    val text: TextStyle,
    val ink: Color,
    val align: TextAlign,
    val source: Boolean,
    val decorators: List<BlockTextDecorator>
)

@Suppress("TooManyFunctions") // Contract in #4559 specifies 12 handle operations.
interface BlockFieldHandle {
    val blockId: String
    val block: Block
    val text: String
    val selection: TextRange
    val isComposing: Boolean
    var dirty: Boolean
    var base: String
    var typed: Boolean
    var pendingSelection: TextRange?
    val canUndoTyping: Boolean
    val canRedoTyping: Boolean

    fun undoTyping()

    fun redoTyping()

    fun render(block: Block)

    fun replace(range: TextRange, text: String)

    fun replaceWithChip(range: TextRange, run: InlineRun)

    fun insertAtCaret(text: String)

    fun setSelection(range: TextRange)

    fun coreOffset(utf16: Int): Int

    fun marksAt(utf16: Int): Set<String>

    fun chipRange(match: (InlineRun) -> Boolean): TextRange?

    fun requestFocus(selection: TextRange? = null)

    fun clearFocus()
}

@Immutable
data class ProposedChange(val range: TextRange, val text: String, val composing: Boolean)

@Immutable
sealed interface BlockTapTarget {
    data class Tag(val name: String) : BlockTapTarget

    data class WikiLink(val target: String) : BlockTapTarget

    data class Date(val run: InlineRun) : BlockTapTarget
}

@Immutable
data class BlockDecoration(
    val range: TextRange,
    val color: Color?,
    val background: Color?,
    val pill: Boolean,
    val tap: BlockTapTarget?
)

@Immutable
fun interface BlockTextDecorator {
    fun decorate(text: String, marksAt: (Int) -> Set<String>, style: BlockFieldStyle): List<BlockDecoration>
}

enum class EditorKey {
    Enter,
    Tab,
    ShiftTab,
    Undo,
    Redo,
    Bold,
    Italic,
    Underline,
    Escape
}

@Stable
interface BlockFieldCallbacks {
    fun attached(field: BlockFieldHandle)

    fun detached(field: BlockFieldHandle)

    fun focusChanged(field: BlockFieldHandle, focused: Boolean)

    fun textChanged(field: BlockFieldHandle)

    fun selectionChanged(field: BlockFieldHandle)

    fun proposed(field: BlockFieldHandle, change: ProposedChange): Boolean

    fun backspaceAtStart(field: BlockFieldHandle)

    fun key(field: BlockFieldHandle, key: EditorKey): Boolean

    fun tapped(field: BlockFieldHandle, target: BlockTapTarget)

    fun formatItems(field: BlockFieldHandle): List<FieldMenuItem>
}

@Immutable
data class FieldMenuItem(val label: String, val checked: Boolean, val run: () -> Unit)
