package com.memrynote.app.features.notes.blocks

import com.memrynote.core.Block

data class NoteBlockRow(
    val index: Int,
    val block: Block,
    val marker: String?,
    val isOpen: Boolean = false,
    val indent: Int = block.depth.toInt(),
    val toggleDepth: Int = 0
)

object NoteBlockList {
    fun checkboxesBefore(rowIndex: Int, blocks: List<Block>): Int {
        var total = 0
        for (row in rows(blocks)) {
            if (row.index == rowIndex) break
            total += row.block.inline.count { "inlineCheckbox" in it.marks }
        }
        return total
    }

    fun rows(blocks: List<Block>, flipped: Set<String> = emptySet()): List<NoteBlockRow> {
        val result = ArrayList<NoteBlockRow>(blocks.size)
        val counters = HashMap<UInt, Int>()
        val state = RowWalkState()

        for ((offset, block) in blocks.withIndex()) {
            if (state.shouldSkip(block)) continue
            if (block.kind == "table") state.tableDepth = block.depth
            state.toggles.removeAll { it >= block.depth }
            val toggleDepth = state.toggles.size
            val isOpen = state.updateToggle(block, offset, flipped)
            val marker = nextMarker(block, counters)
            result.add(NoteBlockRow(offset, block, marker, isOpen, block.depth.toInt(), toggleDepth))
        }
        return result
    }

    private fun nextMarker(block: Block, counters: MutableMap<UInt, Int>): String? =
        if (block.kind == "numberedListItem") {
            val next = (counters[block.depth] ?: 0) + 1
            counters[block.depth] = next
            "$next."
        } else {
            counters.entries.removeAll { it.key >= block.depth }
            null
        }

    private class RowWalkState {
        var tableDepth: UInt? = null
        var foldedDepth: UInt? = null
        val toggles = ArrayList<UInt>()

        fun shouldSkip(block: Block): Boolean {
            val skipFolded = foldedDepth != null && block.depth > (foldedDepth ?: 0u)
            if (!skipFolded) foldedDepth = null
            val skipTable = !skipFolded && tableDepth != null && block.depth > (tableDepth ?: 0u)
            if (!skipFolded && !skipTable) tableDepth = null
            return skipFolded || skipTable
        }

        fun updateToggle(block: Block, offset: Int, flipped: Set<String>): Boolean {
            if (block.kind != "toggleListItem") return false
            val open = storedOpen(block) != (toggleKey(block, offset) in flipped)
            if (!open) foldedDepth = block.depth
            toggles.add(block.depth)
            return open
        }
    }

    fun toggleKey(block: Block, offset: Int): String = block.id ?: "#$offset"

    fun flipped(current: Set<String>, old: List<Block>, new: List<Block>): Set<String> {
        val before = HashMap<String, Int>()
        for ((offset, block) in old.withIndex()) {
            if (block.kind == "toggleListItem") {
                before[toggleKey(block, offset)] = childCount(offset, old)
            }
        }
        val result = current.toMutableSet()
        for ((offset, block) in new.withIndex()) {
            val key = toggleKey(block, offset)
            val previous = if (block.kind == "toggleListItem") before[key] else null
            if (previous != null) {
                val isOpen = storedOpen(block) != (key in result)
                val count = childCount(offset, new)
                val gained = !isOpen && count > previous
                val emptied = isOpen && count == 0 && previous > 0
                if (gained || emptied) {
                    if (!result.add(key)) result.remove(key)
                }
            }
        }
        return result
    }

    private fun storedOpen(block: Block): Boolean = block.propFlag("open")

    private fun childCount(offset: Int, blocks: List<Block>): Int {
        val depth = blocks[offset].depth
        var count = 0
        for (i in (offset + 1) until blocks.size) {
            val childDepth = blocks[i].depth
            if (childDepth <= depth) break
            if (childDepth == depth + 1u) count += 1
        }
        return count
    }
}
