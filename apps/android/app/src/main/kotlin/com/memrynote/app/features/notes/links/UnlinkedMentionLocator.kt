package com.memrynote.app.features.notes.links

import com.memrynote.core.Block
import com.memrynote.core.UnlinkedMention

object UnlinkedMentionLocator {
    data class Spot(val blockId: String, val start: Int, val end: Int)

    private val nodes = setOf(
        "wikiLink",
        "hashTag",
        "dateMention",
        "linkMention",
        "inlineImage",
        "inlineCheckbox",
        "htmlComment"
    )

    fun locate(source: UnlinkedMention, blocks: List<Block>): List<Spot?> {
        val matches = source.mentions.groupingBy { it }.eachCount().mapValues { (text, count) ->
            spots(text, blocks).takeIf { it.size == count }?.iterator()
        }
        return source.mentions.map { matches[it]?.next() }
    }

    fun spots(text: String, blocks: List<Block>): List<Spot> = buildList {
        if (text.isEmpty()) return@buildList
        val byteLength = text.toByteArray().size
        for (block in blocks) {
            val id = block.id ?: continue
            val stretch = StringBuilder()
            var base = 0
            fun flush() {
                val plain = stretch.toString()
                var from = 0
                var offset = base
                while (from < plain.length) {
                    val start = plain.indexOf(text, from)
                    if (start < 0) break
                    val end = start + text.length
                    val byteStart = offset + plain.substring(from, start).toByteArray().size
                    offset = byteStart + byteLength
                    if (wholeWord(plain, start, end)) {
                        add(Spot(id, byteStart, offset))
                    }
                    from = end
                }
                base = offset + plain.substring(from).toByteArray().size
                stretch.clear()
            }
            for (run in block.inline) {
                if (run.marks.any(nodes::contains)) {
                    flush()
                    base += run.text.toByteArray().size
                } else {
                    stretch.append(run.text)
                }
            }
            flush()
        }
    }

    private fun wholeWord(plain: String, start: Int, end: Int): Boolean {
        val left = start == 0 || !word(plain.codePointBefore(start))
        val right = end == plain.length || !word(plain.codePointAt(end))
        return left && right
    }

    private fun word(code: Int): Boolean = code == '_'.code || Character.isAlphabetic(code) ||
        Character.isDigit(code) || Character.getType(code) == Character.OTHER_NUMBER.toInt()
}
