package com.memrynote.app.spike.editor

import androidx.compose.ui.text.TextRange

data class EmittedFieldSnapshot(
    val timestampNanos: Long,
    val blockId: String,
    val text: String,
    val selection: TextRange,
    val composition: TextRange?
)

data class ProposedLogEntry(
    val timestampNanos: Long,
    val blockId: String,
    val change: ProposedChange,
    val handled: Boolean
)

class SpikeEventLog {
    private val lock = Any()
    private val emittedList = ArrayList<EmittedFieldSnapshot>()
    private val proposedList = ArrayList<ProposedLogEntry>()

    val emitted: List<EmittedFieldSnapshot>
        get() = synchronized(lock) { emittedList.toList() }

    val proposed: List<ProposedLogEntry>
        get() = synchronized(lock) { proposedList.toList() }

    fun recordEmitted(blockId: String, text: String, selection: TextRange, composition: TextRange?) {
        synchronized(lock) {
            val last = if (emittedList.isEmpty()) null else emittedList[emittedList.lastIndex]
            if (last != null && isSameSnapshot(last, blockId, text, selection, composition)) {
                return
            }
            emittedList.add(
                EmittedFieldSnapshot(
                    timestampNanos = System.nanoTime(),
                    blockId = blockId,
                    text = text,
                    selection = selection,
                    composition = composition
                )
            )
        }
    }

    private fun isSameSnapshot(
        last: EmittedFieldSnapshot,
        blockId: String,
        text: String,
        selection: TextRange,
        composition: TextRange?
    ): Boolean = last.blockId == blockId &&
        last.text == text &&
        last.selection == selection &&
        last.composition == composition

    fun recordProposed(blockId: String, change: ProposedChange, handled: Boolean) {
        synchronized(lock) {
            proposedList.add(
                ProposedLogEntry(
                    timestampNanos = System.nanoTime(),
                    blockId = blockId,
                    change = change,
                    handled = handled
                )
            )
        }
    }

    fun emittedFor(blockId: String): List<EmittedFieldSnapshot> =
        synchronized(lock) { emittedList.filter { it.blockId == blockId } }

    fun proposedFor(blockId: String): List<ProposedLogEntry> =
        synchronized(lock) { proposedList.filter { it.blockId == blockId } }

    fun clear() {
        synchronized(lock) {
            emittedList.clear()
            proposedList.clear()
        }
    }

    fun formatEmittedLog(): String {
        val snapshot = synchronized(lock) { emittedList.toList() }
        return buildString {
            for (entry in snapshot) {
                val comp = entry.composition?.let { "${it.start}..${it.end}" } ?: "none"
                val escaped = entry.text.replace("\n", "\\n").replace("\uFFFC", "<CHIP>")
                appendLine(
                    "t=${entry.timestampNanos} block=${entry.blockId} " +
                        "sel=${entry.selection.start}..${entry.selection.end} comp=$comp text=\"$escaped\""
                )
            }
        }
    }

    fun formatProposedLog(): String {
        val snapshot = synchronized(lock) { proposedList.toList() }
        return buildString {
            for (entry in snapshot) {
                val escaped = entry.change.text.replace("\n", "\\n").replace("\uFFFC", "<CHIP>")
                appendLine(
                    "t=${entry.timestampNanos} block=${entry.blockId} " +
                        "range=${entry.change.range.start}..${entry.change.range.end} " +
                        "composing=${entry.change.composing} handled=${entry.handled} text=\"$escaped\""
                )
            }
        }
    }
}
