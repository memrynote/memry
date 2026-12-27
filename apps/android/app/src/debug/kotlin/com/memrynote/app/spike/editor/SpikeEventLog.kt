package com.memrynote.app.spike.editor

import androidx.compose.ui.text.TextRange
import java.util.concurrent.CopyOnWriteArrayList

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
    private val emittedList = CopyOnWriteArrayList<EmittedFieldSnapshot>()
    private val proposedList = CopyOnWriteArrayList<ProposedLogEntry>()

    val emitted: List<EmittedFieldSnapshot>
        get() = emittedList.toList()

    val proposed: List<ProposedLogEntry>
        get() = proposedList.toList()

    fun recordEmitted(blockId: String, text: String, selection: TextRange, composition: TextRange?) {
        val last = emittedList.lastOrNull()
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
        proposedList.add(
            ProposedLogEntry(
                timestampNanos = System.nanoTime(),
                blockId = blockId,
                change = change,
                handled = handled
            )
        )
    }

    fun emittedFor(blockId: String): List<EmittedFieldSnapshot> = emittedList.filter { it.blockId == blockId }

    fun proposedFor(blockId: String): List<ProposedLogEntry> = proposedList.filter { it.blockId == blockId }

    fun clear() {
        emittedList.clear()
        proposedList.clear()
    }

    fun formatEmittedLog(): String = buildString {
        for (entry in emittedList) {
            val comp = entry.composition?.let { "${it.start}..${it.end}" } ?: "none"
            val escaped = entry.text.replace("\n", "\\n").replace("\uFFFC", "<CHIP>")
            appendLine(
                "t=${entry.timestampNanos} block=${entry.blockId} " +
                    "sel=${entry.selection.start}..${entry.selection.end} comp=$comp text=\"$escaped\""
            )
        }
    }

    fun formatProposedLog(): String = buildString {
        for (entry in proposedList) {
            val escaped = entry.change.text.replace("\n", "\\n").replace("\uFFFC", "<CHIP>")
            appendLine(
                "t=${entry.timestampNanos} block=${entry.blockId} " +
                    "range=${entry.change.range.start}..${entry.change.range.end} " +
                    "composing=${entry.change.composing} handled=${entry.handled} text=\"$escaped\""
            )
        }
    }
}
