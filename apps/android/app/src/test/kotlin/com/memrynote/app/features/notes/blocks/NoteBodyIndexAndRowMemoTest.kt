package com.memrynote.app.features.notes.blocks

import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.LinkAnnotation
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.buildAnnotatedString
import com.memrynote.app.design.AccentColor
import com.memrynote.app.features.notes.DateMentionStrings
import com.memrynote.core.Block
import com.memrynote.core.InlineRun
import java.time.Instant
import java.time.LocalDate
import java.time.ZoneOffset
import java.util.Locale
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class NoteBodyIndexAndRowMemoTest {
    private fun block(id: String? = null, kind: String = "paragraph", inline: List<InlineRun> = emptyList()): Block =
        Block(id = id, kind = kind, depth = 0u, props = emptyList(), inline = inline)

    private fun rowItem(blockIndex: Int, id: String = "b$blockIndex"): NoteBodyItem.Row = NoteBodyItem.Row(
        row = NoteBlockRow(index = blockIndex, block = block(id = id), marker = null),
        key = "b:$id"
    )

    private fun referenceLinearLookup(items: List<NoteBodyItem>, blockIndex: Int): Int? {
        val exact = HashMap<Int, Int>(items.size)
        fun collect(item: NoteBodyItem, itemIdx: Int) {
            when (item) {
                is NoteBodyItem.Row -> exact[item.row.index] = itemIdx

                is NoteBodyItem.Columns -> {
                    exact[item.listIndex] = itemIdx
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
        val sorted = exact.entries.sortedBy { it.key }.map { it.key to it.value }
        return exact[blockIndex] ?: if (sorted.isEmpty()) {
            null
        } else {
            var preceding: Int? = null
            for ((knownBlock, itemIdx) in sorted) {
                if (knownBlock <= blockIndex) preceding = itemIdx else break
            }
            preceding ?: sorted.first().second
        }
    }

    @Test
    fun noteBodyIndexEmptyReturnsNull() {
        val index = NoteBodyIndex(emptyList())
        assertNull(index.itemIndexForBlock(0))
        assertNull(index.itemIndexForBlock(-1))
        assertNull(index.itemIndexForBlock(42))
    }

    @Test
    fun noteBodyIndexMatchesLinearReferenceAcrossContiguousSparseCollapsedColumnsAndEdges() {
        val contiguous = (0 until 50).map { rowItem(it) }
        val contiguousIndex = NoteBodyIndex(contiguous)
        for (q in -3..55) {
            assertEquals(
                "contiguous query $q",
                referenceLinearLookup(contiguous, q),
                contiguousIndex.itemIndexForBlock(q)
            )
        }

        // Sparse indices simulating hidden toggle children, tables, and a multi-column block.
        val sparse =
            listOf<NoteBodyItem>(
                rowItem(5),
                rowItem(10),
                NoteBodyItem.Columns(
                    listIndex = 12,
                    indent = 0,
                    columns =
                        listOf(
                            ColumnOf(weight = 1f, items = listOf(rowItem(14), rowItem(17))),
                            ColumnOf(weight = 1f, items = listOf(rowItem(20)))
                        ),
                    key = "cols:12"
                ),
                rowItem(30),
                rowItem(55)
            )
        val sparseIndex = NoteBodyIndex(sparse)
        for (q in -5..70) {
            assertEquals("sparse query $q", referenceLinearLookup(sparse, q), sparseIndex.itemIndexForBlock(q))
        }
    }

    @Test
    fun noteBodyIndexHandlesOutOfOrderAndDuplicateIndicesWithExactParity() {
        val custom = listOf(rowItem(20, "first20"), rowItem(5, "b5"), rowItem(20, "dup20"), rowItem(12, "b12"))
        val index = NoteBodyIndex(custom)
        for (q in -2..30) {
            assertEquals("out-of-order query $q", referenceLinearLookup(custom, q), index.itemIndexForBlock(q))
        }
    }

    @Test
    fun noteBodyIndex5000BlockInputMatchesLinearReferenceForEveryBlock() {
        // Every 5th block is a visible row (simulating 1,000 visible items with 4,000 hidden/collapsed blocks).
        val items = (0 until 1_000).map { itemIdx -> rowItem(blockIndex = itemIdx * 5 + 3) }
        val index = NoteBodyIndex(items)
        // Check before-first, every exact & hidden block in 0..5005, and after-last.
        for (q in -1..5_010) {
            val expected =
                when {
                    q < 3 -> 0
                    else -> ((q - 3) / 5).coerceAtMost(999)
                }
            assertEquals("5k query $q", expected, index.itemIndexForBlock(q))
        }
    }

    @Suppress("LongMethod")
    @Test
    fun computeRowAnnotatedParityAcrossWikiLinksTagsDateMentionsAndFindHighlight() {
        val runs =
            listOf(
                InlineRun(text = "See ", marks = emptyList(), target = null, markAttrs = emptyMap()),
                InlineRun(
                    text = "Plan",
                    marks = listOf("wikiLink"),
                    target = "Plan",
                    markAttrs = mapOf("wikiLink.target" to "Plan")
                ),
                InlineRun(text = " and ", marks = emptyList(), target = null, markAttrs = emptyMap()),
                InlineRun(
                    text = "Ghost",
                    marks = listOf("wikiLink"),
                    target = "Ghost",
                    markAttrs = mapOf("wikiLink.target" to "Ghost")
                ),
                InlineRun(text = " #focus ", marks = emptyList(), target = null, markAttrs = emptyMap()),
                InlineRun(
                    text = "",
                    marks = listOf("dateMention"),
                    target = null,
                    markAttrs =
                        mapOf(
                            "dateMention.dateISO" to "2026-06-19",
                            "dateMention.dateFormat" to "relative",
                            "dateMention.remind" to "10m"
                        )
                )
            )
        val row = NoteBlockRow(index = 4, block = block(id = "r4", inline = runs), marker = null)
        val customDates =
            DateMentionStrings(
                fallback = "Fecha",
                today = "Hoy",
                tomorrow = "Manana",
                yesterday = "Ayer",
                thisWeekday = { day -> "Este $day" },
                nextWeekday = { day -> "Proximo $day" },
                lastWeekday = { day -> "Pasado $day" }
            )
        val highlightTransform: (NoteBlockRow, AnnotatedString) -> AnnotatedString = { targetRow, base ->
            buildAnnotatedString {
                append(base)
                if (targetRow.index == 4) {
                    val idx = base.text.indexOf("Plan")
                    if (idx >= 0) {
                        addStyle(SpanStyle(background = Color.Yellow), idx, idx + 4)
                    }
                }
            }
        }
        val ctx =
            BlockContext(
                noteId = "n1",
                renderers = BlockRenderers(),
                openWikiTarget = {},
                openTag = {},
                openUrl = {},
                titleExists = { it == "Plan" },
                tagColors = mapOf("focus" to "emerald"),
                inlineTransform = highlightTransform,
                dateStrings = customDates
            )
        val now = Instant.parse("2026-06-17T00:00:00Z")
        val palette = AccentColor.palette(AccentColor.DEFAULT_HEX)

        val computed =
            computeRowAnnotated(
                row = row,
                ctx = ctx,
                dark = false,
                accent = palette,
                dateStrings = customDates,
                now = now,
                zoneId = ZoneOffset.UTC,
                locale = Locale.US
            )

        assertTrue(computed.text.contains("See Plan and Ghost #focus @Este Friday"))
        assertTrue(computed.text.endsWith("\u23F0\uFE0E"))
        val dashes = computed.getStringAnnotations(NoteInline.DASH_ANNOTATION_TAG, 0, computed.length)
        assertEquals(1, dashes.size)
        assertEquals("Ghost", computed.text.substring(dashes[0].start, dashes[0].end))
        val linkTags = computed.getLinkAnnotations(0, computed.length).map { (it.item as LinkAnnotation.Clickable).tag }
        assertEquals(listOf("wiki:Plan", "wiki:Ghost", "tag:focus"), linkTags)
        assertTrue(computed.spanStyles.any { it.item.background == Color.Yellow })
    }

    @Suppress("LongMethod")
    @Test
    fun rowAnnotatedKeySkipsUnrelatedContextChurnAndInvalidatesOnRealChanges() {
        val plainRow =
            NoteBlockRow(
                index = 0,
                block =
                    block(
                        "p0",
                        inline =
                            listOf(
                                InlineRun(
                                    text = "Hello #work",
                                    marks = emptyList(),
                                    target = null,
                                    markAttrs = emptyMap()
                                )
                            )
                    ),
                marker = null
            )
        val dateRow =
            NoteBlockRow(
                index = 1,
                block =
                    block(
                        "d1",
                        inline =
                            listOf(
                                InlineRun(
                                    text = "",
                                    marks = listOf("dateMention"),
                                    target = null,
                                    markAttrs = mapOf("dateMention.dateISO" to "2026-06-17")
                                )
                            )
                    ),
                marker = null
            )
        val openWiki: (String) -> Unit = {}
        val openTag: (String) -> Unit = {}
        val openUrl: (String) -> Unit = {}
        val titleExistsV1: (String) -> Boolean = { true }
        val titleExistsV2: (String) -> Boolean = { false }
        val baseCtx =
            BlockContext(
                noteId = "n1",
                renderers = BlockRenderers(),
                openWikiTarget = openWiki,
                openTag = openTag,
                openUrl = openUrl,
                titleExists = titleExistsV1,
                tagColors = mapOf("work" to "blue"),
                dateStrings = DateMentionStrings.Default,
                highlightedBlockIndex = null,
                syncPasses = 0,
                attachmentReloadGeneration = 0
            )
        val paletteA = AccentColor.palette(AccentColor.DEFAULT_HEX)
        val paletteB = AccentColor.palette("#6366f1")
        val day1 = LocalDate.of(2026, 6, 17)
        val day2 = LocalDate.of(2026, 6, 18)
        fun keyFor(
            row: NoteBlockRow = plainRow,
            ctx: BlockContext = baseCtx,
            dark: Boolean = false,
            accent: AccentColor.Palette = paletteA,
            locale: Locale = Locale.US,
            today: LocalDate = day1
        ): RowAnnotatedKey = rowAnnotatedKey(
            row = row,
            ctx = ctx,
            dark = dark,
            accent = accent,
            dateStrings = DateMentionStrings.Default,
            locale = locale,
            zoneId = ZoneOffset.UTC,
            today = today
        )

        val baseKey = keyFor()

        // Highlight move, sync pass bump, and attachment reload generation keep exact same key.
        val afterFindMoveCtx = baseCtx.copy(highlightedBlockIndex = 0, syncPasses = 5, attachmentReloadGeneration = 3)
        assertEquals(baseKey, keyFor(ctx = afterFindMoveCtx, today = day2))

        // Theme, accent, link index, tag colors, locale, and inlineTransform all invalidate the key.
        assertNotEquals(baseKey, keyFor(dark = true))
        assertNotEquals(baseKey, keyFor(accent = paletteB))
        assertNotEquals(baseKey, keyFor(ctx = baseCtx.copy(titleExists = titleExistsV2)))
        assertNotEquals(baseKey, keyFor(ctx = baseCtx.copy(tagColors = mapOf("work" to "red"))))
        assertNotEquals(baseKey, keyFor(locale = Locale.FRANCE))
        assertNotEquals(baseKey, keyFor(ctx = baseCtx.copy(inlineTransform = { _, text -> text })))

        // Date-mention rows invalidate when the calendar day rolls over.
        assertNotEquals(keyFor(row = dateRow, today = day1), keyFor(row = dateRow, today = day2))
    }
}
