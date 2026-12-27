package com.memrynote.app.spike.editor

import androidx.compose.foundation.text.input.TextFieldState
import androidx.compose.runtime.Stable
import androidx.compose.ui.text.TextRange
import com.memrynote.core.Block
import com.memrynote.core.InlineRun

enum class SpikeCandidate(val wireName: String, val bannerLabel: String) {
    A1(wireName = "A", bannerLabel = "A (A1)"),
    A2(wireName = "A", bannerLabel = "A (A2)"),
    B(wireName = "B", bannerLabel = "B");

    companion object {
        fun fromExtra(raw: String?, variant: String? = null): SpikeCandidate = when (raw?.uppercase()) {
            "B" -> B
            "A1" -> A1
            "A2" -> A2
            "A" -> if (variant?.equals("A1", ignoreCase = true) == true) A1 else A2
            else -> A2
        }
    }
}

@Stable
class BlockFieldState(val blockId: String) {
    var text: String = ""
    var selection: TextRange = TextRange.Zero
    var dirty: Boolean = false
    var base: String = ""
    var typed: Boolean = false
    var pendingSelection: TextRange? = null
    var hasFocus: Boolean = false
    var runs: List<InlineRun> = emptyList()
    var block: Block? = null
    var initialized: Boolean = false

    // Retained across block-kind recomposition so Candidate A keeps the same TextFieldState
    // and never drops keystrokes during row shape change (#2946, contract rule 7).
    internal var composeTextFieldState: TextFieldState? = null
    internal var composeUsesSentinel: Boolean = false
}

@Stable
class BlockFieldRegistry(
    val candidate: SpikeCandidate = SpikeCandidate.A2,
    val eventLog: SpikeEventLog = SpikeEventLog()
) {
    private val states = LinkedHashMap<String, BlockFieldState>()
    private val activeHandles = LinkedHashMap<String, BlockFieldHandle>()
    private val focusListeners = mutableListOf<(String, TextRange?) -> Unit>()

    var focusedBlockId: String? = null
        internal set
    var pendingFocusBlockId: String? = null
        private set
    var pendingFocusSelection: TextRange? = null
        private set

    @Volatile
    internal var pendingImeComposing: Boolean? = null

    val liveFieldCount: Int
        get() = activeHandles.size

    fun state(blockId: String): BlockFieldState = states.getOrPut(blockId) { BlockFieldState(blockId) }

    fun activeHandle(blockId: String): BlockFieldHandle? = activeHandles[blockId]

    fun allActiveHandles(): List<BlockFieldHandle> = activeHandles.values.toList()

    internal fun registerHandle(blockId: String, handle: BlockFieldHandle) {
        activeHandles[blockId] = handle
    }

    internal fun unregisterHandle(blockId: String, handle: BlockFieldHandle) {
        if (activeHandles[blockId] === handle) {
            activeHandles.remove(blockId)
        }
        val st = states[blockId]
        if (st != null && shouldReleaseComposeState(st, blockId)) {
            st.composeTextFieldState = null
        }
    }

    private fun shouldReleaseComposeState(state: BlockFieldState, blockId: String): Boolean =
        !state.dirty && !state.hasFocus && pendingFocusBlockId != blockId

    fun requestFocus(blockId: String, selection: TextRange? = null) {
        pendingFocusBlockId = blockId
        pendingFocusSelection = selection
        state(blockId).pendingSelection = selection
        val handle = activeHandles[blockId]
        if (handle != null) {
            handle.requestFocus(selection)
        }
        focusListeners.forEach { it(blockId, selection) }
    }

    internal fun consumePendingFocus(blockId: String): Pair<Boolean, TextRange?> {
        if (pendingFocusBlockId != blockId) return false to null
        val sel = pendingFocusSelection
        pendingFocusBlockId = null
        pendingFocusSelection = null
        return true to sel
    }

    fun addFocusListener(listener: (String, TextRange?) -> Unit): () -> Unit {
        focusListeners += listener
        return { focusListeners -= listener }
    }

    fun clear() {
        states.clear()
        activeHandles.clear()
        focusedBlockId = null
        pendingFocusBlockId = null
        pendingFocusSelection = null
    }
}
