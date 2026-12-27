package com.memrynote.app.spike.editor

import androidx.compose.ui.text.TextRange
import com.memrynote.core.InlineRun

private const val UTF8_1_BYTE_LIMIT = 0x80
private const val UTF8_2_BYTE_LIMIT = 0x800
private const val HIGH_SURROGATE_MIN = 0xD800
private const val HIGH_SURROGATE_MAX = 0xDBFF
private const val LOW_SURROGATE_MIN = 0xDC00
private const val LOW_SURROGATE_MAX = 0xDFFF
private const val UTF8_3_BYTES = 3
private const val UTF8_4_BYTES = 4

@Suppress("TooManyFunctions") // Public BlockTextModel API plus segment-indexed marksAt overload.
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

    fun isNode(run: InlineRun): Boolean {
        val marks = run.marks
        for (i in marks.indices) {
            if (marks[i] in NODE_KINDS) return true
        }
        return false
    }

    fun segments(runs: List<InlineRun>): List<Segment> = SegmentCursor.buildSegments(runs, computeCoreBytes = true)

    fun shownText(runs: List<InlineRun>): String = when {
        runs.isEmpty() -> ""
        runs.size == 1 && !isNode(runs[0]) -> runs[0].text
        else -> SegmentCursor.buildShownText(runs)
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
        if (remaining == 0 || runs.isEmpty()) return 0
        var bytes = 0
        var i = 0
        while (i < runs.size && remaining > 0) {
            val run = runs[i]
            if (isNode(run)) {
                val (nextIndex, nodeBytes) = SegmentCursor.consumeMergedNodeBytes(runs, i)
                remaining -= 1
                bytes += nodeBytes
                i = nextIndex
            } else {
                val take = minOf(remaining, run.text.length)
                bytes += utf8ByteLength(run.text, 0, take)
                remaining -= take
                i += 1
            }
        }
        return bytes
    }

    fun marksAt(runs: List<InlineRun>, utf16: Int): Set<String> = if (runs.isEmpty() || utf16 < 0) {
        emptySet()
    } else {
        SegmentCursor.findMarksInRuns(runs, utf16)
    }

    @JvmName("marksAtSegments")
    fun marksAt(segments: List<Segment>, utf16: Int): Set<String> = if (segments.isEmpty() || utf16 < 0) {
        emptySet()
    } else {
        SegmentCursor.findMarksInSegments(segments, utf16)
    }

    fun chipRange(runs: List<InlineRun>, match: (InlineRun) -> Boolean): TextRange? {
        var cursor = 0
        var i = 0
        while (i < runs.size) {
            val run = runs[i]
            if (isNode(run)) {
                val nextIndex = SegmentCursor.skipMergedNode(runs, i)
                if (match(run)) return TextRange(cursor, cursor + 1)
                cursor += 1
                i = nextIndex
            } else {
                cursor += run.text.length
                i += 1
            }
        }
        return null
    }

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

internal fun layoutSegmentsFor(runs: List<InlineRun>): List<BlockTextModel.Segment> =
    SegmentCursor.buildSegments(runs, computeCoreBytes = false)

internal fun utf8ByteLength(text: CharSequence, start: Int = 0, end: Int = text.length): Int {
    var bytes = 0
    var i = start
    while (i < end) {
        val c = text[i].code
        when {
            c < UTF8_1_BYTE_LIMIT -> {
                bytes += 1
                i += 1
            }

            c < UTF8_2_BYTE_LIMIT -> {
                bytes += 2
                i += 1
            }

            isValidSurrogatePair(text, i, end, c) -> {
                bytes += UTF8_4_BYTES
                i += 2
            }

            c in HIGH_SURROGATE_MIN..LOW_SURROGATE_MAX -> {
                // Matches String.toByteArray(Charsets.UTF_8) replacement byte '?' (1 byte) for lone surrogates.
                bytes += 1
                i += 1
            }

            else -> {
                bytes += UTF8_3_BYTES
                i += 1
            }
        }
    }
    return bytes
}

private fun isValidSurrogatePair(text: CharSequence, index: Int, end: Int, codeUnit: Int): Boolean =
    codeUnit in HIGH_SURROGATE_MIN..HIGH_SURROGATE_MAX &&
        index + 1 < end &&
        text[index + 1].code in LOW_SURROGATE_MIN..LOW_SURROGATE_MAX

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

private object SegmentCursor {
    fun buildSegments(runs: List<InlineRun>, computeCoreBytes: Boolean): List<BlockTextModel.Segment> {
        if (runs.isEmpty()) return emptyList()
        val out = ArrayList<BlockTextModel.Segment>(runs.size)
        var cursor = 0
        for (i in runs.indices) {
            val run = runs[i]
            val node = BlockTextModel.isNode(run)
            val prev = if (out.isEmpty()) null else out[out.lastIndex]
            val runBytes = if (computeCoreBytes) utf8ByteLength(run.text) else 0
            if (prev != null && canMergeNode(prev.run, prev.isNode, prev.text, run, node)) {
                out[out.lastIndex] =
                    prev.copy(
                        coreBytes = prev.coreBytes + runBytes,
                        text = prev.text + run.text
                    )
            } else {
                val shownLen = if (node) 1 else run.text.length
                out.add(
                    BlockTextModel.Segment(
                        run = run,
                        isNode = node,
                        coreBytes = runBytes,
                        text = run.text,
                        shownStart = cursor,
                        shownEnd = cursor + shownLen
                    )
                )
                cursor += shownLen
            }
        }
        return out
    }

    fun buildShownText(runs: List<InlineRun>): String {
        var totalLen = 0
        var i = 0
        while (i < runs.size) {
            val run = runs[i]
            if (BlockTextModel.isNode(run)) {
                totalLen += 1
                i = skipMergedNode(runs, i)
            } else {
                totalLen += run.text.length
                i += 1
            }
        }
        val sb = StringBuilder(totalLen)
        i = 0
        while (i < runs.size) {
            val run = runs[i]
            if (BlockTextModel.isNode(run)) {
                sb.append(BlockTextModel.PLACEHOLDER_CHAR)
                i = skipMergedNode(runs, i)
            } else {
                sb.append(run.text)
                i += 1
            }
        }
        return sb.toString()
    }

    fun skipMergedNode(runs: List<InlineRun>, startIndex: Int): Int {
        val first = runs[startIndex]
        var mergedText = first.text
        var j = startIndex + 1
        while (j < runs.size) {
            val next = runs[j]
            if (!canMergeNode(first, true, mergedText, next, BlockTextModel.isNode(next))) break
            mergedText += next.text
            j += 1
        }
        return j
    }

    fun consumeMergedNodeBytes(runs: List<InlineRun>, startIndex: Int): Pair<Int, Int> {
        val first = runs[startIndex]
        var mergedText = first.text
        var bytes = utf8ByteLength(first.text)
        var j = startIndex + 1
        while (j < runs.size) {
            val next = runs[j]
            if (!canMergeNode(first, true, mergedText, next, BlockTextModel.isNode(next))) break
            mergedText += next.text
            bytes += utf8ByteLength(next.text)
            j += 1
        }
        return j to bytes
    }

    fun findMarksInRuns(runs: List<InlineRun>, utf16: Int): Set<String> {
        var cursor = 0
        var trailingPlain: InlineRun? = null
        var i = 0
        while (i < runs.size) {
            val run = runs[i]
            val node = BlockTextModel.isNode(run)
            val start = cursor
            val end: Int
            if (node) {
                i = skipMergedNode(runs, i)
                end = start + 1
            } else {
                i += 1
                end = start + run.text.length
            }
            if (utf16 in start until end) return marksToSet(run.marks)
            if (!node && end == utf16) trailingPlain = run
            cursor = end
        }
        return trailingPlain?.let { marksToSet(it.marks) }.orEmpty()
    }

    fun findMarksInSegments(segments: List<BlockTextModel.Segment>, utf16: Int): Set<String> {
        var lo = 0
        var hi = segments.size
        while (lo < hi) {
            val mid = (lo + hi) ushr 1
            if (segments[mid].shownEnd <= utf16) lo = mid + 1 else hi = mid
        }
        val direct = if (lo < segments.size && utf16 >= segments[lo].shownStart) segments[lo] else null
        if (direct != null) return marksToSet(direct.run.marks)

        var result: Set<String> = emptySet()
        var idx = segments.lastIndex
        while (idx >= 0 && segments[idx].shownEnd == utf16) {
            val seg = segments[idx]
            if (!seg.isNode) {
                result = marksToSet(seg.run.marks)
                break
            }
            idx -= 1
        }
        return result
    }

    private fun marksToSet(marks: List<String>): Set<String> = if (marks.isEmpty()) emptySet() else marks.toSet()

    private fun canMergeNode(
        prevRun: InlineRun,
        prevIsNode: Boolean,
        prevText: String,
        run: InlineRun,
        isNode: Boolean
    ): Boolean {
        val bothNodes = isNode && prevIsNode
        val bothHaveText = run.text.isNotEmpty() && prevText.isNotEmpty()
        return bothNodes && bothHaveText && nodeAttrs(prevRun) == nodeAttrs(run)
    }

    private fun nodeAttrs(run: InlineRun): Map<String, String> {
        val filtered =
            run.markAttrs.filterKeys { key -> BlockTextModel.NODE_KINDS.any { kind -> key.startsWith("$kind.") } }
                .toMutableMap()
        filtered["_tag"] = run.marks.firstOrNull { it in BlockTextModel.NODE_KINDS }.orEmpty()
        return filtered
    }
}

private fun spliceString(text: String, start: Int, end: Int, replacement: String): String = when {
    start == text.length && end == text.length -> text + replacement

    start == 0 && end == text.length -> replacement

    else -> StringBuilder(text.length - (end - start) + replacement.length)
        .append(text, 0, start)
        .append(replacement)
        .append(text, end, text.length)
        .toString()
}

private object BlockRunEdits {
    private data class InheritedMarks(val marks: List<String>, val attrs: Map<String, String>)

    fun applyEdit(
        runs: List<InlineRun>,
        range: TextRange,
        replacement: String,
        replacementRun: InlineRun?
    ): List<InlineRun> {
        val fast = trySingleRunEdit(runs, range, replacement, replacementRun)
        if (fast != null) return fast

        val segs = layoutSegmentsFor(runs)
        val totalLen = segs.lastOrNull()?.shownEnd ?: 0
        val start = range.min.coerceIn(0, totalLen)
        val end = range.max.coerceIn(start, totalLen)
        val out = ArrayList<InlineRun>(segs.size + 2)
        var inserted = false

        fun emitReplacement() {
            if (!inserted) {
                inserted = true
                buildReplacementRun(segs, start, end, replacement, replacementRun)?.let { out += it }
            }
        }

        for (i in segs.indices) {
            appendEditedSegment(segs[i], start, end, out, ::emitReplacement)
        }
        emitReplacement()
        return coalescePlainRuns(out)
    }

    fun toggleMark(runs: List<InlineRun>, range: TextRange, mark: String): List<InlineRun> {
        val segs = layoutSegmentsFor(runs)
        val totalLen = segs.lastOrNull()?.shownEnd ?: 0
        val start = range.min.coerceIn(0, totalLen)
        val end = range.max.coerceIn(start, totalLen)
        return if (start == end) {
            runs
        } else {
            val allMarked =
                segs.none { !it.isNode && it.shownEnd > start && it.shownStart < end && mark !in it.run.marks }
            applyMarkToSegments(segs, TextRange(start, end), mark, add = !allMarked)
        }
    }

    fun applyMark(runs: List<InlineRun>, range: TextRange, mark: String, add: Boolean): List<InlineRun> {
        val segs = layoutSegmentsFor(runs)
        val totalLen = segs.lastOrNull()?.shownEnd ?: 0
        val start = range.min.coerceIn(0, totalLen)
        val end = range.max.coerceIn(start, totalLen)
        return if (start == end) runs else applyMarkToSegments(segs, TextRange(start, end), mark, add)
    }

    private fun trySingleRunEdit(
        runs: List<InlineRun>,
        range: TextRange,
        replacement: String,
        replacementRun: InlineRun?
    ): List<InlineRun>? {
        val only = if (runs.size == 1 && replacementRun == null) runs[0] else null
        val plain = only != null && !BlockTextModel.isNode(only) && only.target == null
        val start = if (plain) range.min.coerceIn(0, only.text.length) else 0
        val end = if (plain) range.max.coerceIn(start, only.text.length) else 0
        val canFastPath =
            plain && ((only.marks.isEmpty() && only.markAttrs.isEmpty()) || start > 0 || end > 0)
        return if (!canFastPath) {
            null
        } else {
            val updatedText = spliceString(only.text, start, end, replacement)
            if (updatedText.isEmpty()) emptyList() else listOf(only.copy(text = updatedText))
        }
    }

    private fun applyMarkToSegments(
        segs: List<BlockTextModel.Segment>,
        range: TextRange,
        mark: String,
        add: Boolean
    ): List<InlineRun> {
        val start = range.min
        val end = range.max
        val out = ArrayList<InlineRun>(segs.size + 2)
        for (i in segs.indices) {
            val seg = segs[i]
            if (seg.isNode || seg.shownEnd <= start || seg.shownStart >= end) {
                out += seg.run
            } else {
                appendMarkedSlices(seg, range, mark, add, out)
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
            val marks =
                if (host.run.marks.isEmpty()) {
                    emptyList()
                } else {
                    host.run.marks.filterNot { it in BlockTextModel.NODE_KINDS }
                }
            InheritedMarks(marks, host.run.markAttrs)
        }
    }

    private fun coalescePlainRuns(runs: List<InlineRun>): List<InlineRun> {
        val out = ArrayList<InlineRun>(runs.size)
        for (i in runs.indices) {
            val run = runs[i]
            if (!BlockTextModel.isNode(run) && run.text.isEmpty()) continue
            val prev = if (out.isEmpty()) null else out[out.lastIndex]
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
