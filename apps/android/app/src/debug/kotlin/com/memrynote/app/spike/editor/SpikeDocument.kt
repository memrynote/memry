package com.memrynote.app.spike.editor

import com.memrynote.core.Block
import com.memrynote.core.BlockProp
import com.memrynote.core.InlineRun
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.atomic.AtomicInteger
import kotlin.random.Random
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.update

data class RecordedCommit(val blockId: String, val text: String, val base: String)

class SpikeDocument(initialBlocks: List<Block>) {
    val blocks: MutableStateFlow<List<Block>> = MutableStateFlow(initialBlocks)
    private val commitLog = CopyOnWriteArrayList<RecordedCommit>()
    private val nextId = AtomicInteger(initialBlocks.size + 1)

    val commits: List<RecordedCommit>
        get() = commitLog.toList()

    fun blockById(blockId: String): Block? = blocks.value.firstOrNull { it.id == blockId }

    fun indexOf(blockId: String): Int = blocks.value.indexOfFirst { it.id == blockId }

    fun applyPeerEdit(blockId: String, newRuns: List<InlineRun>) {
        blocks.update { list ->
            list.map { block ->
                if (block.id == blockId) block.copy(inline = newRuns) else block
            }
        }
    }

    fun commit(blockId: String, text: String, base: String, runs: List<InlineRun>? = null) {
        commitLog.add(RecordedCommit(blockId = blockId, text = text, base = base))
        if (runs != null) {
            blocks.update { list ->
                list.map { block ->
                    if (block.id == blockId) block.copy(inline = runs) else block
                }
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
        blocks.update { list ->
            val idx = list.indexOfFirst { it.id == afterBlockId }
            if (idx < 0) {
                list + created
            } else {
                list.toMutableList().apply { add(idx + 1, created) }
            }
        }
        return created
    }

    fun removeBlock(blockId: String) {
        blocks.update { list -> list.filterNot { it.id == blockId } }
    }

    fun updateBlockKind(blockId: String, kind: String, props: List<BlockProp>, inline: List<InlineRun>) {
        blocks.update { list ->
            list.map { block ->
                if (block.id == blockId) {
                    block.copy(kind = kind, props = props, inline = inline)
                } else {
                    block
                }
            }
        }
    }

    fun clearCommits() {
        commitLog.clear()
    }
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
