package com.memrynote.app.spike.editor

import androidx.compose.runtime.Immutable
import androidx.compose.runtime.Stable
import com.memrynote.core.Block
import com.memrynote.core.BlockProp
import com.memrynote.core.InlineRun
import java.util.concurrent.atomic.AtomicInteger
import kotlin.random.Random
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow

data class RecordedCommit(val blockId: String, val text: String, val base: String)

@Immutable
data class BlockSlot(val key: String, val blockId: String?, val kind: String)

/**
 * Immutable 32-ary persistent [List] of [Block] supporting O(log32 N) single-element updates and
 * structural-sharing reference short-circuiting in [equals], avoiding O(N) list copies and O(N)
 * [MutableStateFlow] equality scans on per-block commits.
 */
internal class PersistentBlockList private constructor(
    override val size: Int,
    private val shift: Int,
    private val root: Array<Any?>
) : AbstractList<Block>(),
    RandomAccess {
    @Suppress("UNCHECKED_CAST")
    override fun get(index: Int): Block {
        if (index !in 0 until size) {
            throw IndexOutOfBoundsException("Index $index out of bounds for length $size")
        }
        var node = root
        var s = shift
        while (s > 0) {
            node = node[(index ushr s) and MASK] as Array<Any?>
            s -= BITS
        }
        return node[index and MASK] as Block
    }

    fun withUpdated(index: Int, value: Block): PersistentBlockList {
        if (index !in 0 until size) {
            throw IndexOutOfBoundsException("Index $index out of bounds for length $size")
        }
        if (get(index) === value) return this
        return PersistentBlockList(size, shift, updateNode(root, shift, index, value))
    }

    override fun equals(other: Any?): Boolean {
        if (this === other) return true
        if (other is PersistentBlockList) {
            if (size != other.size) return false
            if (size == 0) return true
            return shift == other.shift && nodesEqual(root, other.root, shift)
        }
        return super.equals(other)
    }

    override fun hashCode(): Int = super.hashCode()

    companion object {
        private const val BITS = 5
        private const val WIDTH = 1 shl BITS
        private const val MASK = WIDTH - 1
        private val EMPTY = PersistentBlockList(0, 0, emptyArray())

        fun fromList(items: List<Block>): PersistentBlockList = when {
            items is PersistentBlockList -> items

            items.isEmpty() -> EMPTY

            else -> {
                var level: List<Array<Any?>> = buildLeaves(items)
                var shift = 0
                while (level.size > 1) {
                    level = buildParents(level)
                    shift += BITS
                }
                PersistentBlockList(items.size, shift, level[0])
            }
        }

        private fun buildLeaves(items: List<Block>): List<Array<Any?>> {
            val count = items.size
            val leaves = ArrayList<Array<Any?>>((count + WIDTH - 1) / WIDTH)
            var idx = 0
            while (idx < count) {
                val len = minOf(WIDTH, count - idx)
                val leaf = arrayOfNulls<Any?>(len)
                for (i in 0 until len) leaf[i] = items[idx + i]
                leaves.add(leaf)
                idx += len
            }
            return leaves
        }

        private fun buildParents(children: List<Array<Any?>>): List<Array<Any?>> {
            val parents = ArrayList<Array<Any?>>((children.size + WIDTH - 1) / WIDTH)
            var pIdx = 0
            while (pIdx < children.size) {
                val len = minOf(WIDTH, children.size - pIdx)
                val parent = arrayOfNulls<Any?>(len)
                for (i in 0 until len) parent[i] = children[pIdx + i]
                parents.add(parent)
                pIdx += len
            }
            return parents
        }

        @Suppress("UNCHECKED_CAST")
        private fun updateNode(node: Array<Any?>, shift: Int, index: Int, value: Block): Array<Any?> {
            val slot = (index ushr shift) and MASK
            val copy = node.copyOf()
            copy[slot] =
                if (shift == 0) {
                    value
                } else {
                    updateNode(node[slot] as Array<Any?>, shift - BITS, index, value)
                }
            return copy
        }

        @Suppress("UNCHECKED_CAST")
        private fun nodesEqual(a: Array<Any?>, b: Array<Any?>, shift: Int): Boolean {
            var equal = a === b || a.size == b.size
            if (equal && a !== b) {
                for (i in 0 until a.size) {
                    val ai = a[i]
                    val bi = b[i]
                    if (ai !== bi) {
                        val childEqual =
                            if (shift == 0) {
                                ai == bi
                            } else {
                                nodesEqual(ai as Array<Any?>, bi as Array<Any?>, shift - BITS)
                            }
                        if (!childEqual) {
                            equal = false
                            break
                        }
                    }
                }
            }
            return equal
        }
    }
}

@Stable
class SpikeDocument(initialBlocks: List<Block>) {
    private val lock = Any()
    private var currentList: PersistentBlockList = PersistentBlockList.fromList(initialBlocks)
    private val indexById = HashMap<String, Int>(initialBlocks.size * 2 + 1)
    private val indexByKey = HashMap<String, Int>(initialBlocks.size * 2 + 1)
    private val blockFlows = HashMap<String, MutableStateFlow<Block?>>()
    private val commitLog = ArrayList<RecordedCommit>()
    private val nextId = AtomicInteger(initialBlocks.size + 1)

    val blocks: MutableStateFlow<List<Block>> = MutableStateFlow(currentList)
    private val _blockSlots = MutableStateFlow(buildBlockSlots(currentList))
    val blockSlots: StateFlow<List<BlockSlot>> = _blockSlots

    init {
        rebuildBlockIndices(currentList, indexById, indexByKey)
    }

    val commits: List<RecordedCommit>
        get() = synchronized(lock) { commitLog.toList() }

    internal val activeBlockFlowCount: Int
        get() = synchronized(lock) { blockFlows.size }

    fun blockFlow(key: String): StateFlow<Block?> = synchronized(lock) {
        val idx = indexByKey[key]
        if (idx == null) {
            EMPTY_BLOCK_FLOW
        } else {
            blockFlows.getOrPut(key) { MutableStateFlow(currentList[idx]) }
        }
    }

    fun blockById(blockId: String): Block? = synchronized(lock) {
        val idx = indexById[blockId] ?: return null
        currentList[idx]
    }

    fun indexOf(blockId: String): Int = synchronized(lock) { indexById[blockId] ?: -1 }

    fun previousBlock(blockId: String): Block? = synchronized(lock) {
        val idx = indexById[blockId] ?: return null
        if (idx > 0) currentList[idx - 1] else null
    }

    fun applyPeerEdit(blockId: String, newRuns: List<InlineRun>) {
        synchronized(lock) {
            val idx = indexById[blockId] ?: return
            val existing = currentList[idx]
            if (existing.inline == newRuns) return
            val updated = existing.copy(inline = newRuns)
            updateBlockAtLocked(idx, updated, kindChanged = false)
        }
    }

    fun commit(blockId: String, text: String, base: String, runs: List<InlineRun>? = null) {
        synchronized(lock) {
            commitLog.add(RecordedCommit(blockId = blockId, text = text, base = base))
            if (runs != null) {
                val idx = indexById[blockId] ?: return
                val existing = currentList[idx]
                if (existing.inline == runs) return
                val updated = existing.copy(inline = runs)
                updateBlockAtLocked(idx, updated, kindChanged = false)
            }
        }
    }

    fun insertBlockAfter(
        afterBlockId: String,
        kind: String = "paragraph",
        props: List<BlockProp> = emptyList(),
        inline: List<InlineRun> = emptyList()
    ): Block {
        val created =
            Block(
                id = "gen-${nextId.getAndIncrement()}",
                kind = kind,
                depth = 0u,
                props = props,
                inline = inline
            )
        synchronized(lock) {
            val idx = indexById[afterBlockId]
            val mutable = ArrayList<Block>(currentList.size + 1)
            mutable.addAll(currentList)
            if (idx == null) {
                mutable.add(created)
            } else {
                mutable.add(idx + 1, created)
            }
            val next = PersistentBlockList.fromList(mutable)
            currentList = next
            rebuildBlockIndices(next, indexById, indexByKey)
            blocks.value = next
            _blockSlots.value = buildBlockSlots(next)
            blockFlows[slotKeyFor(created)]?.value = created
        }
        return created
    }

    fun removeBlock(blockId: String) {
        synchronized(lock) {
            val idx = indexById[blockId] ?: return
            val removed = currentList[idx]
            val mutable = ArrayList<Block>(currentList.size - 1)
            for (i in currentList.indices) {
                val item = currentList[i]
                if (item.id != blockId) mutable.add(item)
            }
            val next = PersistentBlockList.fromList(mutable)
            currentList = next
            rebuildBlockIndices(next, indexById, indexByKey)
            blocks.value = next
            _blockSlots.value = buildBlockSlots(next)
            val removedKey = slotKeyFor(removed)
            blockFlows.remove(removedKey)?.value = null
        }
    }

    fun updateBlockKind(blockId: String, kind: String, props: List<BlockProp>, inline: List<InlineRun>) {
        synchronized(lock) {
            val idx = indexById[blockId] ?: return
            val existing = currentList[idx]
            val kindChanged = existing.kind != kind
            val updated = existing.copy(kind = kind, props = props, inline = inline)
            if (updated == existing) return
            updateBlockAtLocked(idx, updated, kindChanged = kindChanged)
        }
    }

    fun clearCommits() {
        synchronized(lock) { commitLog.clear() }
    }

    private fun updateBlockAtLocked(idx: Int, updated: Block, kindChanged: Boolean) {
        val next = currentList.withUpdated(idx, updated)
        currentList = next
        blocks.value = next
        val key = slotKeyFor(updated)
        blockFlows[key]?.value = updated
        if (kindChanged) {
            val prevSlots = _blockSlots.value
            val nextSlots = prevSlots.toMutableList()
            nextSlots[idx] = BlockSlot(key = key, blockId = updated.id, kind = updated.kind)
            _blockSlots.value = nextSlots
        }
    }

    companion object {
        private val EMPTY_BLOCK_FLOW: StateFlow<Block?> = MutableStateFlow(null)

        internal fun slotKeyFor(block: Block): String = "b:${block.id ?: block.hashCode()}"
    }
}

private fun rebuildBlockIndices(
    list: List<Block>,
    indexById: MutableMap<String, Int>,
    indexByKey: MutableMap<String, Int>
) {
    indexById.clear()
    indexByKey.clear()
    for (i in list.indices) {
        val block = list[i]
        val id = block.id
        if (id != null && id !in indexById) {
            indexById[id] = i
        }
        indexByKey[SpikeDocument.slotKeyFor(block)] = i
    }
}

private fun buildBlockSlots(list: List<Block>): List<BlockSlot> {
    val out = ArrayList<BlockSlot>(list.size)
    for (i in list.indices) {
        val block = list[i]
        out.add(BlockSlot(key = SpikeDocument.slotKeyFor(block), blockId = block.id, kind = block.kind))
    }
    return out
}

object SpikeDocumentGenerator {
    private const val DEFAULT_SEED = 4559L
    private const val PERCENT_PARAGRAPH = 70
    private const val PERCENT_HEADING = 80
    private const val PERCENT_LIST = 90
    private const val PERCENT_CHECK = 95
    private const val MARK_STRIDE = 10
    private const val CHIP_STRIDE = 20
    private const val MIN_PARAGRAPH_CHARS = 80
    private const val MAX_PARAGRAPH_CHARS = 240
    private const val CHIP_KIND_COUNT = 3
    private const val HEADING_LEVEL_COUNT = 3
    private const val LIST_MIN_CHARS = 40
    private const val LIST_MAX_CHARS = 110
    private const val CHECK_MIN_CHARS = 30
    private const val CHECK_MAX_CHARS = 90
    private const val CODE_MODULO = 17
    private const val HEADING_MIN_CHARS = 24
    private const val HEADING_MAX_CHARS = 48
    private const val HUNDRED = 100

    private val WORDS =
        listOf(
            "local", "vault", "block", "draft", "notes", "memory", "graph", "entry",
            "index", "query", "focus", "merge", "state", "frame", "scroll", "typing",
            "cursor", "editor", "layout", "render", "token", "style", "marker", "record",
            "signal", "window", "detail", "anchor", "thread", "stream", "buffer", "offset"
        )

    private val MARKS = listOf("bold", "italic", "strike", "code", "underline")

    fun generate(count: Int = 2000, seed: Long = DEFAULT_SEED): List<Block> {
        val rng = Random(seed)
        val out = ArrayList<Block>(count)
        var runCounter = 0
        var paragraphCounter = 0
        val nextRun = { ++runCounter }

        for (i in 0 until count) {
            val bucket = i % HUNDRED
            val blockId = "blk-$i"
            out +=
                when {
                    bucket < PERCENT_PARAGRAPH -> {
                        paragraphCounter += 1
                        buildParagraphBlock(rng, blockId, paragraphCounter, nextRun)
                    }

                    bucket < PERCENT_HEADING -> buildHeadingBlock(rng, blockId, i, nextRun)

                    bucket < PERCENT_LIST -> buildListBlock(rng, blockId, i, nextRun)

                    bucket < PERCENT_CHECK -> buildCheckBlock(rng, blockId, i, nextRun)

                    else -> buildCodeBlock(blockId, i, nextRun)
                }
        }
        return out
    }

    private fun buildParagraphBlock(rng: Random, blockId: String, paragraphCounter: Int, nextRun: () -> Int): Block {
        val includeChip = paragraphCounter % CHIP_STRIDE == 0
        val targetLen = rng.nextInt(MIN_PARAGRAPH_CHARS, MAX_PARAGRAPH_CHARS + 1)
        val runs = buildRuns(rng, targetLen, includeChip, paragraphCounter / CHIP_STRIDE, nextRun)
        return Block(id = blockId, kind = "paragraph", depth = 0u, props = emptyList(), inline = runs)
    }

    private fun buildHeadingBlock(rng: Random, blockId: String, index: Int, nextRun: () -> Int): Block {
        val level = (index % HEADING_LEVEL_COUNT) + 1
        nextRun()
        val text = "Section $index: ${sentence(rng, HEADING_MIN_CHARS, HEADING_MAX_CHARS)}"
        return Block(
            id = blockId,
            kind = "heading",
            depth = 0u,
            props = listOf(BlockProp("level", level.toString())),
            inline = listOf(plainRun(text))
        )
    }

    private fun buildListBlock(rng: Random, blockId: String, index: Int, nextRun: () -> Int): Block {
        val kind = if (index % 2 == 0) "bulletListItem" else "numberedListItem"
        val runs = buildRuns(rng, rng.nextInt(LIST_MIN_CHARS, LIST_MAX_CHARS), false, 0, nextRun)
        return Block(id = blockId, kind = kind, depth = 0u, props = emptyList(), inline = runs)
    }

    private fun buildCheckBlock(rng: Random, blockId: String, index: Int, nextRun: () -> Int): Block {
        val checked = (index % 2 == 0).toString()
        val runs = buildRuns(rng, rng.nextInt(CHECK_MIN_CHARS, CHECK_MAX_CHARS), false, 0, nextRun)
        return Block(
            id = blockId,
            kind = "checkListItem",
            depth = 0u,
            props = listOf(BlockProp("checked", checked)),
            inline = runs
        )
    }

    private fun buildCodeBlock(blockId: String, index: Int, nextRun: () -> Int): Block {
        nextRun()
        val code =
            "fun block$index(value: Int): Int {\n" +
                "    val next = value + ${index % CODE_MODULO}\n" +
                "    return next * 2\n" +
                "}"
        return Block(
            id = blockId,
            kind = "codeBlock",
            depth = 0u,
            props = listOf(BlockProp("language", "kotlin")),
            inline = listOf(plainRun(code))
        )
    }

    fun showcase(): List<Block> = listOf(
        Block("blk-0", "heading", 0u, listOf(BlockProp("level", "1")), listOf(plainRun("Editor spike heading"))),
        Block(
            "blk-1",
            "paragraph",
            0u,
            emptyList(),
            listOf(plainRun("Hello world paragraph for testing input and selection."))
        ),
        Block("blk-2", "paragraph", 0u, emptyList(), showcaseChipRuns()),
        Block("blk-3", "codeBlock", 0u, listOf(BlockProp("language", "kotlin")), listOf(plainRun("val answer = 42"))),
        Block("blk-4", "paragraph", 0u, emptyList(), listOf(plainRun("")))
    )

    private fun showcaseChipRuns(): List<InlineRun> = listOf(
        plainRun("Review "),
        InlineRun("architecture", listOf("hashTag"), emptyMap(), "architecture"),
        plainRun(" with "),
        InlineRun("Design Doc", listOf("wikiLink"), mapOf("wikiLink.displayAs" to "Design Doc"), "Design Doc"),
        plainRun(" on "),
        InlineRun("2026-11-13", listOf("dateMention"), mapOf("dateMention.date" to "2026-11-13"), "2026-11-13"),
        plainRun(" today.")
    )

    private fun buildRuns(
        rng: Random,
        targetChars: Int,
        includeChip: Boolean,
        chipIndex: Int,
        nextRunIndex: () -> Int
    ): List<InlineRun> {
        val runs = mutableListOf<InlineRun>()
        var remaining = targetChars
        var chipEmitted = false

        while (remaining > 0) {
            val chunkLen = minOf(remaining, rng.nextInt(18, 52))
            val text = sentence(rng, chunkLen, chunkLen + 8)
            val runIdx = nextRunIndex()
            val marks =
                if (runIdx % MARK_STRIDE == 0) {
                    listOf(MARKS[(runIdx / MARK_STRIDE) % MARKS.size])
                } else {
                    emptyList()
                }
            val spaced = if (runs.isEmpty()) text else " $text"
            runs += InlineRun(text = spaced, marks = marks, markAttrs = emptyMap(), target = null)
            remaining -= spaced.length

            if (includeChip && !chipEmitted && remaining <= targetChars / 2) {
                chipEmitted = true
                runs += plainRun(" ")
                runs += sampleChip(chipIndex)
            }
        }
        return runs
    }

    private fun sampleChip(index: Int): InlineRun = when (index % CHIP_KIND_COUNT) {
        0 -> InlineRun(text = "project", marks = listOf("hashTag"), markAttrs = emptyMap(), target = "project")

        1 ->
            InlineRun(
                text = "Roadmap",
                marks = listOf("wikiLink"),
                markAttrs = mapOf("wikiLink.displayAs" to "Roadmap"),
                target = "Roadmap"
            )

        else ->
            InlineRun(
                text = "2026-11-13",
                marks = listOf("dateMention"),
                markAttrs = mapOf("dateMention.date" to "2026-11-13"),
                target = "2026-11-13"
            )
    }

    private fun sentence(rng: Random, minLen: Int, maxLen: Int): String {
        val sb = StringBuilder()
        while (sb.length < minLen) {
            if (sb.isNotEmpty()) sb.append(' ')
            val word = WORDS[rng.nextInt(WORDS.size)]
            if (sb.isEmpty()) {
                sb.append(word.replaceFirstChar { it.uppercaseChar() })
            } else {
                sb.append(word)
            }
        }
        return if (sb.length > maxLen) sb.substring(0, maxLen).trimEnd() else sb.toString()
    }
}

private fun plainRun(text: String): InlineRun =
    InlineRun(text = text, marks = emptyList(), markAttrs = emptyMap(), target = null)
