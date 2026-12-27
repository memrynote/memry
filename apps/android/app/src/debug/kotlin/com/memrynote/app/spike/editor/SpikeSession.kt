package com.memrynote.app.spike.editor

import android.os.Handler
import android.os.Looper
import androidx.compose.runtime.Stable
import androidx.compose.ui.text.TextRange
import com.memrynote.core.Block
import com.memrynote.core.InlineRun
import java.util.concurrent.atomic.AtomicInteger

@Stable
@Suppress("TooManyFunctions") // Implements 10-method BlockFieldCallbacks contract plus session actions.
class SpikeSession(val document: SpikeDocument, val registry: BlockFieldRegistry) : BlockFieldCallbacks {
    private val mainHandler = Handler(Looper.getMainLooper())
    private val eventLock = Any()
    private val backspaceCounter = AtomicInteger(0)
    private val formatCounter = AtomicInteger(0)
    private val keyEvents = ArrayList<Pair<String, EditorKey>>()
    private val taps = ArrayList<Pair<String, BlockTapTarget>>()
    private val detachedSnapshots = ArrayList<Triple<String, String, TextRange>>()

    var enableMarkdownShortcuts: Boolean = true
    var enableRestyleDecorator: Boolean = false
    var restyleTick: Int = 0
        private set

    val backspaceAtStartCount: Int
        get() = backspaceCounter.get()

    val formatActionCount: Int
        get() = formatCounter.get()

    val receivedKeys: List<Pair<String, EditorKey>>
        get() = synchronized(eventLock) { keyEvents.toList() }

    val receivedTaps: List<Pair<String, BlockTapTarget>>
        get() = synchronized(eventLock) { taps.toList() }

    val detachedRecords: List<Triple<String, String, TextRange>>
        get() = synchronized(eventLock) { detachedSnapshots.toList() }

    fun decoratorsFor(block: Block): List<BlockTextDecorator> {
        if (block.kind == "codeBlock") return emptyList()
        return if (enableRestyleDecorator) STRESS_DECORATORS else DEFAULT_DECORATORS
    }

    override fun attached(field: BlockFieldHandle) {
        val state = registry.state(field.blockId)
        if (state.hasFocus && registry.focusedBlockId == field.blockId) {
            field.requestFocus(state.pendingSelection ?: state.selection)
        }
    }

    override fun detached(field: BlockFieldHandle) {
        synchronized(eventLock) {
            detachedSnapshots.add(Triple(field.blockId, field.text, field.selection))
        }
    }

    override fun focusChanged(field: BlockFieldHandle, focused: Boolean) {
        val state = registry.state(field.blockId)
        state.hasFocus = focused
        if (focused) {
            registry.focusedBlockId = field.blockId
            if (!field.dirty) {
                field.base = field.text
            }
            field.typed = false
        } else {
            if (registry.focusedBlockId == field.blockId) {
                registry.focusedBlockId = null
            }
            if (field.dirty && !field.isComposing) {
                commitField(field)
            }
        }
    }

    override fun textChanged(field: BlockFieldHandle) {
        if (enableRestyleDecorator) {
            restyleTick += 1
        }
    }

    override fun selectionChanged(field: BlockFieldHandle) {
        // Tracked in registry.eventLog by the field implementation.
    }

    override fun proposed(field: BlockFieldHandle, change: ProposedChange): Boolean = when {
        change.composing -> false

        field.block.kind != "codeBlock" && change.text == "\n" -> {
            handleReturn(field)
            true
        }

        else -> tryMarkdownShortcut(field, change)
    }

    private fun tryMarkdownShortcut(field: BlockFieldHandle, change: ProposedChange): Boolean {
        val fieldText = field.text
        val pos = change.range.min.coerceIn(0, fieldText.length)
        val eligible =
            enableMarkdownShortcuts &&
                field.block.kind != "codeBlock" &&
                !change.text.contains('\n') &&
                SpikeMarkdownShortcuts.canMatchAtEnd(fieldText, pos, change.text, field.block.kind) &&
                !touchesCodeMark(field, pos)
        if (!eligible) return false
        val before = fieldText.substring(0, pos) + change.text
        val blockRule = SpikeMarkdownShortcuts.matchBlock(before, field.block.kind)
        val markRule = if (blockRule == null) SpikeMarkdownShortcuts.matchMark(before, field.block.kind) else null
        return when {
            blockRule != null && (blockRule.kind != "divider" || change.range.max >= fieldText.length) -> {
                applyBlockShortcut(field, blockRule, change)
                true
            }

            markRule != null -> {
                applyMarkShortcut(field, markRule, change, before)
                true
            }

            else -> false
        }
    }

    override fun backspaceAtStart(field: BlockFieldHandle) {
        backspaceCounter.incrementAndGet()
        val prev = document.previousBlock(field.blockId)
        val prevId = prev?.id
        if (prev != null && prevId != null && prev.kind != "divider") {
            joinOrDeleteAtStart(field, prev, prevId)
        }
    }

    private fun joinOrDeleteAtStart(field: BlockFieldHandle, prev: Block, prevId: String) {
        if (field.text.isEmpty()) {
            val prevText = registry.activeHandle(prevId)?.text ?: BlockTextModel.shownText(prev.inline)
            registry.requestFocus(prevId, TextRange(prevText.length))
            document.removeBlock(field.blockId)
        } else {
            val prevHandle = registry.activeHandle(prevId)
            val prevRuns = if (prevHandle != null) registry.state(prevId).runs else prev.inline
            val joinOffset = BlockTextModel.shownText(prevRuns).length
            val curRuns = registry.state(field.blockId).runs.ifEmpty { field.block.inline }
            val mergedRuns = prevRuns + curRuns
            val targetSel = TextRange(joinOffset)
            registry.state(prevId).pendingSelection = targetSel
            registry.requestFocus(prevId, targetSel)
            document.applyPeerEdit(prevId, mergedRuns)
            if (prevHandle != null) {
                prevHandle.dirty = false
                prevHandle.render(prev.copy(inline = mergedRuns))
            }
            document.removeBlock(field.blockId)
        }
    }

    override fun key(field: BlockFieldHandle, key: EditorKey): Boolean {
        synchronized(eventLock) { keyEvents.add(field.blockId to key) }
        return when (key) {
            EditorKey.Enter -> {
                if (field.block.kind == "codeBlock") {
                    false
                } else {
                    handleReturn(field)
                    true
                }
            }

            EditorKey.Undo -> {
                if (field.canUndoTyping) {
                    field.undoTyping()
                    true
                } else {
                    false
                }
            }

            EditorKey.Redo -> {
                if (field.canRedoTyping) {
                    field.redoTyping()
                    true
                } else {
                    false
                }
            }

            EditorKey.Bold -> toggleSelectionMark(field, "bold")

            EditorKey.Italic -> toggleSelectionMark(field, "italic")

            EditorKey.Underline -> toggleSelectionMark(field, "underline")

            EditorKey.Tab, EditorKey.ShiftTab, EditorKey.Escape -> true
        }
    }

    override fun tapped(field: BlockFieldHandle, target: BlockTapTarget) {
        synchronized(eventLock) { taps.add(field.blockId to target) }
    }

    override fun formatItems(field: BlockFieldHandle): List<FieldMenuItem> {
        val sel = field.selection
        val marks = if (sel.collapsed) emptySet() else field.marksAt(sel.min)
        return listOf(
            FieldMenuItem(
                label = "Format: Bold",
                checked = "bold" in marks,
                run = {
                    formatCounter.incrementAndGet()
                    toggleSelectionMark(field, "bold")
                }
            ),
            FieldMenuItem(
                label = "Format: Italic",
                checked = "italic" in marks,
                run = {
                    formatCounter.incrementAndGet()
                    toggleSelectionMark(field, "italic")
                }
            )
        )
    }

    fun commitField(field: BlockFieldHandle) {
        val state = registry.state(field.blockId)
        val text = field.text
        val base = field.base
        val runs = state.runs.ifEmpty {
            listOf(InlineRun(text = text, marks = emptyList(), markAttrs = emptyMap(), target = null))
        }
        document.commit(field.blockId, text, base, runs)
        field.dirty = false
        field.base = text
        field.render(field.block.copy(inline = runs))
    }

    fun splitAtCaret(field: BlockFieldHandle): Block {
        val caret = field.selection.min.coerceIn(0, field.text.length)
        val tail = field.text.substring(caret)
        if (tail.isNotEmpty()) {
            field.replace(TextRange(caret, field.text.length), "")
        }
        commitField(field)
        val tailRuns =
            if (tail.isEmpty()) {
                emptyList()
            } else {
                listOf(InlineRun(text = tail, marks = emptyList(), markAttrs = emptyMap(), target = null))
            }
        val created = document.insertBlockAfter(field.blockId, kind = "paragraph", inline = tailRuns)
        val createdId = created.id
        if (createdId != null) {
            registry.requestFocus(createdId, TextRange.Zero)
        }
        return created
    }

    fun resetCounters() {
        backspaceCounter.set(0)
        formatCounter.set(0)
        synchronized(eventLock) {
            keyEvents.clear()
            taps.clear()
            detachedSnapshots.clear()
        }
    }

    private fun handleReturn(field: BlockFieldHandle) {
        if (field.dirty && !field.isComposing) {
            commitField(field)
        }
        val created = document.insertBlockAfter(field.blockId, kind = "paragraph")
        val createdId = created.id ?: return
        registry.requestFocus(createdId, TextRange.Zero)
    }

    private fun applyBlockShortcut(
        field: BlockFieldHandle,
        rule: SpikeMarkdownShortcuts.BlockRule,
        change: ProposedChange
    ) {
        val removeEnd = change.range.max.coerceIn(0, field.text.length)
        if (removeEnd > 0) {
            field.replace(TextRange(0, removeEnd), "")
        }
        field.setSelection(TextRange.Zero)
        field.dirty = true

        val state = registry.state(field.blockId)
        val remainingText = field.text.substring(removeEnd)
        val updatedRuns =
            if (remainingText.isEmpty()) {
                emptyList()
            } else {
                BlockTextModel.applyEdit(state.runs, TextRange(0, removeEnd), "")
            }
        state.hasFocus = true
        state.pendingSelection = TextRange.Zero

        val blockId = field.blockId
        mainHandler.post {
            val curHandle = registry.activeHandle(blockId)
            val liveRuns =
                if (curHandle != null && curHandle.text.isNotEmpty()) {
                    registry.state(blockId).runs
                } else {
                    updatedRuns
                }
            if (rule.kind == "divider") {
                document.updateBlockKind(blockId, "divider", emptyList(), emptyList())
                val next = document.insertBlockAfter(blockId, kind = "paragraph")
                next.id?.let { registry.requestFocus(it, TextRange.Zero) }
            } else {
                document.updateBlockKind(blockId, rule.kind, rule.props, liveRuns)
                registry.requestFocus(blockId, TextRange.Zero)
            }
        }
    }

    private fun applyMarkShortcut(
        field: BlockFieldHandle,
        rule: SpikeMarkdownShortcuts.MarkRule,
        change: ProposedChange,
        before: String
    ) {
        val contentText = before.substring(rule.contentRange.start, rule.contentRange.end)
        val storedStart = rule.matchRange.start.coerceIn(0, field.text.length)
        val storedEnd = change.range.max.coerceIn(storedStart, field.text.length)
        val replacement = contentText + rule.trailing
        val caret = storedStart + replacement.length
        field.replace(TextRange(storedStart, storedEnd), replacement)
        field.setSelection(TextRange(caret))

        val blockId = field.blockId
        val markRange = TextRange(storedStart, storedStart + contentText.length)
        mainHandler.post {
            val liveHandle = registry.activeHandle(blockId) ?: return@post
            val state = registry.state(blockId)
            val markedRuns = BlockTextModel.applyMark(state.runs, markRange, rule.mark, add = true)
            state.runs = markedRuns
            liveHandle.pendingSelection = TextRange(caret)
            document.commit(blockId, liveHandle.text, liveHandle.base, markedRuns)
            liveHandle.dirty = false
            liveHandle.base = liveHandle.text
            liveHandle.render(liveHandle.block.copy(inline = markedRuns))
        }
    }

    private fun toggleSelectionMark(field: BlockFieldHandle, mark: String): Boolean {
        val sel = field.selection
        if (sel.collapsed) return false
        val state = registry.state(field.blockId)
        val updated = BlockTextModel.toggleMark(state.runs, sel, mark)
        state.runs = updated
        field.dirty = false
        field.pendingSelection = sel
        field.render(field.block.copy(inline = updated))
        document.applyPeerEdit(field.blockId, updated)
        return true
    }

    private fun touchesCodeMark(field: BlockFieldHandle, location: Int): Boolean {
        val prev = (location - 1).takeIf { it >= 0 }?.let { "code" in field.marksAt(it) } ?: false
        val at = (location).takeIf { it < field.text.length }?.let { "code" in field.marksAt(it) } ?: false
        return prev || at
    }

    companion object {
        private const val TAG_BG_ALPHA = 0.14f
        private const val STRESS_BG_ALPHA = 0.10f

        val HASH_TAG_DECORATOR =
            BlockTextDecorator { text, marksAt, style ->
                var idx = text.indexOf('#')
                if (idx < 0) return@BlockTextDecorator emptyList()
                val out = ArrayList<BlockDecoration>()
                val len = text.length
                var bg: androidx.compose.ui.graphics.Color? = null
                while (idx >= 0) {
                    val boundaryOk = idx == 0 || SpikeMarkdownShortcuts.isRegexWhitespace(text[idx - 1])
                    if (boundaryOk && idx + 1 < len && isTagStart(text[idx + 1])) {
                        var end = idx + 2
                        while (end < len && isTagPart(text[end])) end += 1
                        if ("code" !in marksAt(idx)) {
                            val pillBg = bg ?: style.ink.copy(alpha = TAG_BG_ALPHA).also { bg = it }
                            out.add(
                                BlockDecoration(
                                    range = TextRange(idx, end),
                                    color = style.ink,
                                    background = pillBg,
                                    pill = true,
                                    tap = BlockTapTarget.Tag(text.substring(idx + 1, end))
                                )
                            )
                        }
                        idx = text.indexOf('#', end)
                    } else {
                        idx = text.indexOf('#', idx + 1)
                    }
                }
                out
            }

        private val RESTYLE_STRESS_DECORATOR =
            BlockTextDecorator { text, _, style ->
                if (text.isEmpty()) {
                    emptyList()
                } else {
                    val split = (text.length / 2).coerceAtLeast(1)
                    listOf(
                        BlockDecoration(
                            range = TextRange(0, split),
                            color = style.ink,
                            background = style.ink.copy(alpha = STRESS_BG_ALPHA),
                            pill = false,
                            tap = null
                        )
                    )
                }
            }

        private val DEFAULT_DECORATORS = listOf(HASH_TAG_DECORATOR)
        private val STRESS_DECORATORS = listOf(HASH_TAG_DECORATOR, RESTYLE_STRESS_DECORATOR)

        private fun isTagStart(ch: Char): Boolean = ch in 'A'..'Z' || ch in 'a'..'z'

        private fun isTagPart(ch: Char): Boolean =
            ch in 'A'..'Z' || ch in 'a'..'z' || ch in '0'..'9' || ch == '_' || ch == '-'
    }
}
