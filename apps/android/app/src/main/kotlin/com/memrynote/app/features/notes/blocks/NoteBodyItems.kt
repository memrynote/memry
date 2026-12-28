package com.memrynote.app.features.notes.blocks

import java.util.Arrays
import java.util.TreeMap

data class ColumnOf(val weight: Float, val items: List<NoteBodyItem>)

sealed interface NoteBodyItem {
    val key: String
    val contentType: String

    data class Row(val row: NoteBlockRow, override val key: String) : NoteBodyItem {
        override val contentType: String
            get() = row.block.kind
    }

    data class Columns(val listIndex: Int, val indent: Int, val columns: List<ColumnOf>, override val key: String) :
        NoteBodyItem {
        override val contentType: String
            get() = "columns"
    }
}

fun interface NoteBodyLayout {
    fun items(rows: List<NoteBlockRow>): List<NoteBodyItem>
}

object DefaultNoteBodyLayout : NoteBodyLayout {
    override fun items(rows: List<NoteBlockRow>): List<NoteBodyItem> {
        val idCounts = countBlockIds(rows)
        val out = ArrayList<NoteBodyItem>(rows.size)
        var columnDepth: Int? = null
        var columnBaseIndent = 0

        for (row in rows) {
            val depth = row.block.depth.toInt()
            if (columnDepth != null && depth <= columnDepth) columnDepth = null
            when (row.block.kind) {
                "columnList" -> columnBaseIndent = depth
                "column" -> columnDepth = depth
                else -> out.add(buildRowItem(row, depth, columnDepth, columnBaseIndent, idCounts))
            }
        }
        return out
    }

    private fun countBlockIds(rows: List<NoteBlockRow>): Map<String, Int> {
        val counts = HashMap<String, Int>(rows.size)
        for (row in rows) {
            val id = row.block.id ?: continue
            counts[id] = (counts[id] ?: 0) + 1
        }
        return counts
    }

    private fun buildRowItem(
        row: NoteBlockRow,
        depth: Int,
        columnDepth: Int?,
        columnBaseIndent: Int,
        idCounts: Map<String, Int>
    ): NoteBodyItem.Row {
        val effectiveIndent =
            if (columnDepth != null) (depth - columnDepth - 1 + columnBaseIndent).coerceAtLeast(0) else row.indent
        val adjusted = if (effectiveIndent == row.indent) row else row.copy(indent = effectiveIndent)
        val id = adjusted.block.id
        val key = if (id != null && idCounts[id] == 1) "b:$id" else "i:${adjusted.index}"
        return NoteBodyItem.Row(row = adjusted, key = key)
    }
}

class NoteBodyIndex(items: List<NoteBodyItem>) {
    private val blockIndices: IntArray
    private val itemIndices: IntArray
    private val size: Int

    init {
        var capacity = items.size
        var blocks = if (capacity == 0) EMPTY_INTS else IntArray(capacity)
        var mapped = if (capacity == 0) EMPTY_INTS else IntArray(capacity)
        var count = 0
        var strictlyAscending = true

        fun append(blockIndex: Int, itemIdx: Int) {
            if (count > 0 && blockIndex <= blocks[count - 1]) {
                strictlyAscending = false
            }
            if (count == capacity) {
                capacity = (capacity * 2).coerceAtLeast(INITIAL_CAPACITY)
                blocks = blocks.copyOf(capacity)
                mapped = mapped.copyOf(capacity)
            }
            blocks[count] = blockIndex
            mapped[count] = itemIdx
            count += 1
        }

        fun collect(item: NoteBodyItem, itemIdx: Int) {
            when (item) {
                is NoteBodyItem.Row -> append(item.row.index, itemIdx)

                is NoteBodyItem.Columns -> {
                    append(item.listIndex, itemIdx)
                    for (col in item.columns) {
                        for (child in col.items) {
                            collect(child, itemIdx)
                        }
                    }
                }
            }
        }

        for ((itemIdx, item) in items.withIndex()) {
            collect(item, itemIdx)
        }

        if (strictlyAscending) {
            blockIndices = blocks
            itemIndices = mapped
            size = count
        } else {
            val sorted = TreeMap<Int, Int>()
            for (i in 0 until count) {
                sorted[blocks[i]] = mapped[i]
            }
            val dedupedBlocks = IntArray(sorted.size)
            val dedupedItems = IntArray(sorted.size)
            var idx = 0
            for ((blockIndex, itemIdx) in sorted) {
                dedupedBlocks[idx] = blockIndex
                dedupedItems[idx] = itemIdx
                idx += 1
            }
            blockIndices = dedupedBlocks
            itemIndices = dedupedItems
            size = idx
        }
    }

    fun itemIndexForBlock(blockIndex: Int): Int? {
        if (size == 0) return null
        val pos = Arrays.binarySearch(blockIndices, 0, size, blockIndex)
        return if (pos >= 0) {
            itemIndices[pos]
        } else {
            // A block hidden inside a closed toggle or inside a table maps to the containing item above it.
            val insertionPoint = -pos - 1
            val precedingIndex = if (insertionPoint > 0) insertionPoint - 1 else 0
            itemIndices[precedingIndex]
        }
    }

    private companion object {
        const val INITIAL_CAPACITY = 8
        val EMPTY_INTS = IntArray(0)
    }
}
