package com.memrynote.app.spike.editor

import androidx.compose.ui.text.TextRange
import com.memrynote.core.InlineRun

object BlockTextModel {
    const val PLACEHOLDER_CHAR: Char = '\uFFFC'
    const val PLACEHOLDER: String = "\uFFFC"

    val NODE_KINDS: Set<String> =
        setOf(
            "wikiLink",
            "hashTag",
            "dateMention",
            "linkMention",
            "inlineImage",
            "inlineCheckbox",
            "htmlComment"
        )

    data class Segment(
        val run: InlineRun,
        val isNode: Boolean,
        val coreBytes: Int,
        val text: String,
        val shownStart: Int,
        val shownEnd: Int
    )

    fun isNode(run: InlineRun): Boolean = run.marks.any { it in NODE_KINDS }

    fun segments(runs: List<InlineRun>): List<Segment> {
        val merged = mutableListOf<MutableSegment>()
        for (run in runs) {
            val node = isNode(run)
            val prev = merged.lastOrNull()
            if (prev != null && canMergeNode(prev, run, node)) {
                prev.coreBytes += run.text.toByteArray(Charsets.UTF_8).size
                prev.text += run.text
            } else {
                merged +=
                    MutableSegment(
                        run = run,
                        isNode = node,
                        coreBytes = run.text.toByteArray(Charsets.UTF_8).size,
                        text = run.text
                    )
            }
        }
        var cursor = 0
        return merged.map { seg ->
            val shownLen = if (seg.isNode) 1 else seg.text.length
            Segment(
                run = seg.run,
                isNode = seg.isNode,
                coreBytes = seg.coreBytes,
                text = seg.text,
                shownStart = cursor,
                shownEnd = cursor + shownLen
            ).also { cursor += shownLen }
        }
    }

    fun shownText(runs: List<InlineRun>): String = buildString {
        for (seg in segments(runs)) {
            append(if (seg.isNode) PLACEHOLDER_CHAR else seg.text)
        }
    }

    fun chipLabel(run: InlineRun): String = when (run.marks.firstOrNull { it in NODE_KINDS }) {
        "hashTag" -> formatHashTagLabel(run)
        "dateMention" -> formatDateLabel(run)
        "wikiLink" -> formatWikiLabel(run)
        "linkMention" -> run.text.ifEmpty { run.target ?: "Link" }
        else -> run.text.ifEmpty { run.target ?: "Chip" }
    }

    fun chipTapTarget(run: InlineRun): BlockTapTarget? = when (run.marks.firstOrNull { it in NODE_KINDS }) {
        "hashTag" -> BlockTapTarget.Tag((run.target ?: run.text).removePrefix("#"))
        "wikiLink" -> BlockTapTarget.WikiLink(run.target ?: run.text)
        "dateMention" -> BlockTapTarget.Date(run)
        else -> null
    }

    fun coreOffset(runs: List<InlineRun>, utf16: Int): Int {
        var remaining = utf16.coerceAtLeast(0)
        var bytes = 0
        for (seg in segments(runs)) {
            if (remaining <= 0) break
            if (seg.isNode) {
                remaining -= 1
                bytes += seg.coreBytes
            } else {
                val take = minOf(remaining, seg.text.length)
                bytes += seg.text.substring(0, take).toByteArray(Charsets.UTF_8).size
                remaining -= take
            }
        }
        return bytes
    }

    fun marksAt(runs: List<InlineRun>, utf16: Int): Set<String> {
        val segs = segments(runs)
        val hit =
            segs.firstOrNull { utf16 in it.shownStart until it.shownEnd }
                ?: segs.lastOrNull { it.shownEnd == utf16 && !it.isNode }
        return hit?.run?.marks?.toSet().orEmpty()
    }

    fun chipRange(runs: List<InlineRun>, match: (InlineRun) -> Boolean): TextRange? =
        segments(runs).firstOrNull { it.isNode && match(it.run) }?.let { TextRange(it.shownStart, it.shownEnd) }

    fun applyEdit(
        runs: List<InlineRun>,
        range: TextRange,
        replacement: String,
        replacementRun: InlineRun? = null
    ): List<InlineRun> = BlockRunEdits.applyEdit(runs, range, replacement, replacementRun)

    fun toggleMark(runs: List<InlineRun>, range: TextRange, mark: String): List<InlineRun> =
        BlockRunEdits.toggleMark(runs, range, mark)

    fun applyMark(runs: List<InlineRun>, range: TextRange, mark: String, add: Boolean = true): List<InlineRun> =
        BlockRunEdits.applyMark(runs, range, mark, add)
}

private class MutableSegment(val run: InlineRun, val isNode: Boolean, var coreBytes: Int, var text: String)

private fun canMergeNode(prev: MutableSegment, run: InlineRun, isNode: Boolean): Boolean {
    val bothNodes = isNode && prev.isNode
    val bothHaveText = run.text.isNotEmpty() && prev.text.isNotEmpty()
    return bothNodes && bothHaveText && nodeAttrs(prev.run) == nodeAttrs(run)
}

private fun nodeAttrs(run: InlineRun): Map<String, String> {
    val filtered =
        run.markAttrs.filterKeys { key -> BlockTextModel.NODE_KINDS.any { kind -> key.startsWith("$kind.") } }
            .toMutableMap()
    filtered["_tag"] = run.marks.firstOrNull { it in BlockTextModel.NODE_KINDS }.orEmpty()
    return filtered
}

private fun formatHashTagLabel(run: InlineRun): String {
    val raw = run.target ?: run.text.ifEmpty { "tag" }
    return if (raw.startsWith('#')) raw else "#$raw"
}

private fun formatDateLabel(run: InlineRun): String {
    val raw = run.markAttrs["dateMention.date"] ?: run.target ?: run.text.ifEmpty { "today" }
    return if (raw.startsWith('@')) raw else "@$raw"
}

private fun formatWikiLabel(run: InlineRun): String {
    val display = run.markAttrs["wikiLink.displayAs"]?.takeIf { it.isNotEmpty() }
    return display ?: run.text.ifEmpty { run.target ?: "Note" }
}

private object BlockRunEdits {
    private data class InheritedMarks(val marks: List<String>, val attrs: Map<String, String>)

    fun applyEdit(
        runs: List<InlineRun>,
        range: TextRange,
        replacement: String,
        replacementRun: InlineRun?
    ): List<InlineRun> {
        val segs = BlockTextModel.segments(runs)
        val totalLen = segs.lastOrNull()?.shownEnd ?: 0
        val start = range.min.coerceIn(0, totalLen)
        val end = range.max.coerceIn(start, totalLen)
        val out = mutableListOf<InlineRun>()
        var inserted = false

        fun emitReplacement() {
            if (!inserted) {
                inserted = true
                buildReplacementRun(segs, start, end, replacement, replacementRun)?.let { out += it }
            }
        }

        for (seg in segs) {
            appendEditedSegment(seg, start, end, out, ::emitReplacement)
        }
        emitReplacement()
        return coalescePlainRuns(out)
    }

    fun toggleMark(runs: List<InlineRun>, range: TextRange, mark: String): List<InlineRun> {
        val segs = BlockTextModel.segments(runs)
        val totalLen = segs.lastOrNull()?.shownEnd ?: 0
        val start = range.min.coerceIn(0, totalLen)
        val end = range.max.coerceIn(start, totalLen)
        if (start == end) return runs
        val allMarked =
            segs.filter { !it.isNode && it.shownEnd > start && it.shownStart < end }
                .all { mark in it.run.marks }
        return applyMark(runs, TextRange(start, end), mark, add = !allMarked)
    }

    fun applyMark(runs: List<InlineRun>, range: TextRange, mark: String, add: Boolean): List<InlineRun> {
        val segs = BlockTextModel.segments(runs)
        val totalLen = segs.lastOrNull()?.shownEnd ?: 0
        val start = range.min.coerceIn(0, totalLen)
        val end = range.max.coerceIn(start, totalLen)
        if (start == end) return runs

        val out = mutableListOf<InlineRun>()
        for (seg in segs) {
            if (seg.isNode || seg.shownEnd <= start || seg.shownStart >= end) {
                out += seg.run
            } else {
                appendMarkedSlices(seg, TextRange(start, end), mark, add, out)
            }
        }
        return coalescePlainRuns(out)
    }

    private fun appendEditedSegment(
        seg: BlockTextModel.Segment,
        start: Int,
        end: Int,
        out: MutableList<InlineRun>,
        emitReplacement: () -> Unit
    ) {
        when {
            seg.shownEnd <= start -> out += seg.run

            seg.shownStart >= end -> {
                emitReplacement()
                out += seg.run
            }

            seg.isNode -> {
                if (start == end) {
                    emitReplacement()
                    out += seg.run
                }
            }

            else -> {
                val keepPrefix = (start - seg.shownStart).coerceIn(0, seg.text.length)
                if (keepPrefix > 0) out += seg.run.copy(text = seg.text.substring(0, keepPrefix))
                emitReplacement()
                val suffixOffset = (end - seg.shownStart).coerceIn(0, seg.text.length)
                if (suffixOffset < seg.text.length) out += seg.run.copy(text = seg.text.substring(suffixOffset))
            }
        }
    }

    private fun appendMarkedSlices(
        seg: BlockTextModel.Segment,
        range: TextRange,
        mark: String,
        add: Boolean,
        out: MutableList<InlineRun>
    ) {
        val localStart = (range.min - seg.shownStart).coerceIn(0, seg.text.length)
        val localEnd = (range.max - seg.shownStart).coerceIn(localStart, seg.text.length)
        if (localStart > 0) out += seg.run.copy(text = seg.text.substring(0, localStart))
        if (localEnd > localStart) {
            val updatedMarks =
                if (add) {
                    if (mark in seg.run.marks) seg.run.marks else seg.run.marks + mark
                } else {
                    seg.run.marks.filter { it != mark }
                }
            out += seg.run.copy(text = seg.text.substring(localStart, localEnd), marks = updatedMarks)
        }
        if (localEnd < seg.text.length) out += seg.run.copy(text = seg.text.substring(localEnd))
    }

    private fun buildReplacementRun(
        segs: List<BlockTextModel.Segment>,
        start: Int,
        end: Int,
        replacement: String,
        replacementRun: InlineRun?
    ): InlineRun? = when {
        replacementRun != null -> replacementRun

        replacement.isNotEmpty() -> {
            val inherited = inheritedTextMarks(segs, start, end)
            InlineRun(text = replacement, marks = inherited.marks, markAttrs = inherited.attrs, target = null)
        }

        else -> null
    }

    private fun inheritedTextMarks(segs: List<BlockTextModel.Segment>, start: Int, end: Int): InheritedMarks {
        // Typing next to a chip must never inherit chip marks or attributes (P09.9, Rule 5).
        val touchingNode =
            segs.any { seg ->
                seg.isNode &&
                    (seg.shownEnd == start || seg.shownStart == end || (seg.shownStart < end && seg.shownEnd > start))
            }
        val host =
            if (touchingNode) {
                null
            } else {
                segs.firstOrNull { !it.isNode && start > it.shownStart && start <= it.shownEnd }
                    ?: segs.firstOrNull { !it.isNode && start == it.shownStart && end > it.shownStart }
            }
        return if (host == null) {
            InheritedMarks(emptyList(), emptyMap())
        } else {
            InheritedMarks(host.run.marks.filterNot { it in BlockTextModel.NODE_KINDS }, host.run.markAttrs)
        }
    }

    private fun coalescePlainRuns(runs: List<InlineRun>): List<InlineRun> {
        val out = mutableListOf<InlineRun>()
        for (run in runs) {
            if (!BlockTextModel.isNode(run) && run.text.isEmpty()) continue
            val prev = out.lastOrNull()
            if (prev != null && canCoalesce(prev, run)) {
                out[out.lastIndex] = prev.copy(text = prev.text + run.text)
            } else {
                out += run
            }
        }
        return out
    }

    private fun canCoalesce(prev: InlineRun, run: InlineRun): Boolean {
        val bothPlain = !BlockTextModel.isNode(prev) && !BlockTextModel.isNode(run)
        val sameStyle = prev.marks == run.marks && prev.markAttrs == run.markAttrs
        return bothPlain && sameStyle && prev.target == run.target
    }
}
