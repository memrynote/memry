package com.memrynote.app.features.notes.blocks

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

class NoteBodyIndex(private val items: List<NoteBodyItem>) {
    private val itemByBlockIndex: Map<Int, Int>
    private val sortedBlockIndices: List<Pair<Int, Int>>

    init {
        val exact = HashMap<Int, Int>(items.size)
        for ((itemIdx, item) in items.withIndex()) {
            collectBlockIndices(item, itemIdx, exact)
        }
        itemByBlockIndex = exact
        sortedBlockIndices = exact.entries.sortedBy { it.key }.map { it.key to it.value }
    }

    fun itemIndexForBlock(blockIndex: Int): Int? {
        val exact = itemByBlockIndex[blockIndex]
        return when {
            exact != null -> exact

            sortedBlockIndices.isEmpty() -> null

            else -> {
                // A block hidden inside a closed toggle or inside a table maps to the containing item above it.
                var preceding: Int? = null
                for ((knownBlock, itemIdx) in sortedBlockIndices) {
                    if (knownBlock <= blockIndex) preceding = itemIdx else break
                }
                preceding ?: sortedBlockIndices.first().second
            }
        }
    }

    private fun collectBlockIndices(item: NoteBodyItem, itemIdx: Int, out: MutableMap<Int, Int>) {
        when (item) {
            is NoteBodyItem.Row -> out[item.row.index] = itemIdx

            is NoteBodyItem.Columns -> {
                out[item.listIndex] = itemIdx
                for (col in item.columns) {
                    for (child in col.items) {
                        collectBlockIndices(child, itemIdx, out)
                    }
                }
            }
        }
    }
}
