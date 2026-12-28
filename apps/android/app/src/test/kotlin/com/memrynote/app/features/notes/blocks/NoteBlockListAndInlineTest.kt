package com.memrynote.app.features.notes.blocks

import androidx.compose.ui.text.LinkAnnotation
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextDecoration
import com.memrynote.app.design.AccentColor
import com.memrynote.app.features.notes.DateMentionStrings
import com.memrynote.app.features.notes.NoteInlineLabel
import com.memrynote.core.Block
import com.memrynote.core.BlockProp
import com.memrynote.core.InlineRun
import com.memrynote.core.NoteProperty
import java.time.Instant
import java.time.ZoneOffset
import java.util.Locale
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class NoteBlockListAndInlineTest {
    private fun block(
        id: String? = null,
        kind: String = "paragraph",
        depth: UInt = 0u,
        props: List<BlockProp> = emptyList(),
        inline: List<InlineRun> = emptyList()
    ): Block = Block(id = id, kind = kind, depth = depth, props = props, inline = inline)

    private fun run(
        text: String = "",
        marks: List<String> = emptyList(),
        target: String? = null,
        attrs: Map<String, String> = emptyMap()
    ): InlineRun = InlineRun(text = text, marks = marks, target = target, markAttrs = attrs)

    @Test
    fun noteBlockListNumbersResetsFoldsTogglesSkipsTableChildrenAndAutoOpensOnNewChild() {
        val blocks =
            listOf(
                block("n1", "numberedListItem", 0u),
                block("n2", "numberedListItem", 0u),
                block("sub1", "numberedListItem", 1u),
                block("p", "paragraph", 0u),
                block("n3", "numberedListItem", 0u),
                block("t1", "toggleListItem", 0u, props = listOf(BlockProp("open", "false"))),
                block("child1", "paragraph", 1u),
                block("tbl", "table", 0u),
                block("row", "tableRow", 1u),
                block("after", "paragraph", 0u)
            )
        val rows = NoteBlockList.rows(blocks)
        assertEquals(listOf("n1", "n2", "sub1", "p", "n3", "t1", "tbl", "after"), rows.map { it.block.id })
        assertEquals(listOf("1.", "2.", "1.", null, "1.", null, null, null), rows.map { it.marker })
        assertFalse(rows.first { it.block.id == "t1" }.isOpen)

        val opened = NoteBlockList.rows(blocks, flipped = setOf("t1"))
        val childRow = opened.first { it.block.id == "child1" }
        assertEquals(1, childRow.toggleDepth)

        // Adding a child under a closed toggle flips it open; emptying an open toggle closes it.
        val closedWithoutChild = listOf(block("t1", "toggleListItem", 0u))
        val closedWithChild = listOf(block("t1", "toggleListItem", 0u), block("c1", "paragraph", 1u))
        assertEquals(setOf("t1"), NoteBlockList.flipped(emptySet(), closedWithoutChild, closedWithChild))
        assertEquals(emptySet<String>(), NoteBlockList.flipped(setOf("t1"), closedWithChild, closedWithoutChild))
    }

    @Test
    fun defaultBodyLayoutKeepsStableBlockKeysUnwrapsColumnsAndMapsHiddenIndices() {
        val blocks =
            listOf(
                block("a", "paragraph", 0u),
                block(null, "columnList", 0u),
                block(null, "column", 1u),
                block("c1", "paragraph", 2u),
                block("dup", "paragraph", 0u),
                block("dup", "paragraph", 0u),
                block("t", "toggleListItem", 0u),
                block("hidden", "paragraph", 1u)
            )
        val items = DefaultNoteBodyLayout.items(NoteBlockList.rows(blocks))
        assertEquals(listOf("b:a", "b:c1", "i:4", "i:5", "b:t"), items.map { it.key })
        val colChild = items[1] as NoteBodyItem.Row
        assertEquals(0, colChild.row.indent)

        // Inserting a block above does not alter downstream b:<id> keys.
        val prepended = listOf(block("inserted", "paragraph", 0u)) + blocks
        val nextItems = DefaultNoteBodyLayout.items(NoteBlockList.rows(prepended))
        assertEquals("b:a", nextItems[1].key)
        assertEquals("b:c1", nextItems[2].key)

        // Block hidden inside a closed toggle resolves to the containing toggle item index.
        val index = NoteBodyIndex(items)
        assertEquals(4, index.itemIndexForBlock(6))
        assertEquals(4, index.itemIndexForBlock(7))
    }

    @Test
    fun noteInlineRendersTextStylesBrokenWikiDashTagsLinksCheckboxesAndUnknownMarks() {
        val opened = ArrayList<String>()
        val callbacks =
            InlineStyleCallbacks(
                openWikiTarget = { opened.add("wiki:$it") },
                openTag = { opened.add("tag:$it") },
                openUrl = { opened.add("url:$it") },
                toggleCheckbox = { opened.add("check:$it") },
                titleExists = { it == "Known" },
                tagColors = mapOf("work" to "blue")
            )
        val runs =
            listOf(
                run(
                    text = "Styled",
                    marks = listOf("bold", "italic", "code", "underline", "strike", "textColor", "backgroundColor"),
                    attrs = mapOf("textColor" to "red", "backgroundColor" to "yellow")
                ),
                run(text = "Known", marks = listOf("wikiLink"), attrs = mapOf("wikiLink.target" to "Known")),
                run(text = "Missing", marks = listOf("wikiLink"), attrs = mapOf("wikiLink.target" to "Missing")),
                run(text = "plain #work text", marks = emptyList()),
                run(text = "", marks = listOf("inlineCheckbox"), attrs = mapOf("inlineCheckbox.checked" to "true")),
                run(text = "site", marks = listOf("link"), target = "https://memrynote.com"),
                run(text = "future", marks = listOf("unknownFutureMark"))
            )
        val annotated =
            NoteInline.annotated(
                runs = runs,
                dark = false,
                accent = AccentColor.palette(AccentColor.DEFAULT_HEX),
                callbacks = callbacks,
                checkboxBase = 3
            )
        assertTrue(annotated.text.contains("StyledKnownMissingplain #work text\u2611sitefuture"))

        val styledSpan = annotated.spanStyles.first { it.start == 0 && it.end == 6 }.item
        assertEquals(FontWeight.Bold, styledSpan.fontWeight)
        assertEquals(FontStyle.Italic, styledSpan.fontStyle)
        assertEquals(FontFamily.Monospace, styledSpan.fontFamily)
        assertEquals(
            TextDecoration.combine(listOf(TextDecoration.Underline, TextDecoration.LineThrough)),
            styledSpan.textDecoration
        )

        val dashes = annotated.getStringAnnotations(NoteInline.DASH_ANNOTATION_TAG, 0, annotated.length)
        assertEquals(1, dashes.size)
        assertEquals("Missing", annotated.text.substring(dashes[0].start, dashes[0].end))

        val links = annotated.getLinkAnnotations(0, annotated.length).map { it.item as LinkAnnotation.Clickable }
        assertEquals(
            listOf("wiki:Known", "wiki:Missing", "tag:work", "check:3", "url:https://memrynote.com"),
            links.map { it.tag }
        )
    }

    @Test
    fun dateMentionLabelsRespectMondayFirstWeeksRelativeAndAbsoluteFormats() {
        // Wednesday 2026-06-17 in UTC
        val now = Instant.parse("2026-06-17T12:00:00Z")
        val zone = ZoneOffset.UTC
        val locale = Locale.US

        fun labelFor(iso: String, format: String = "relative", remind: String = "none"): String {
            val inline =
                run(
                    text = "",
                    marks = listOf("dateMention"),
                    attrs =
                        mapOf(
                            "dateMention.dateISO" to iso,
                            "dateMention.dateFormat" to format,
                            "dateMention.remind" to remind
                        )
                )
            return NoteInlineLabel.text(inline, now, zone, locale, DateMentionStrings.Default)
        }

        assertEquals("@Today", labelFor("2026-06-17"))
        assertEquals("@Tomorrow", labelFor("2026-06-18"))
        assertEquals("@Yesterday", labelFor("2026-06-16"))
        assertEquals("@This Friday", labelFor("2026-06-19"))
        assertEquals("@Monday", labelFor("2026-06-15"))
        assertEquals("@Next Tuesday", labelFor("2026-06-23"))
        assertEquals("@Last Sunday", labelFor("2026-06-14"))
        assertEquals("@17 Jun, 2026", labelFor("2026-06-17", format = "full"))
        assertTrue(labelFor("2026-06-18", remind = "10m").endsWith("\u23F0\uFE0E"))
    }

    @Test
    fun noteLinkDisplayDetectsStandaloneCardsAndExtractsDescriptionOrSnippet() {
        val cardBlock =
            block(
                id = "c1",
                kind = "paragraph",
                inline =
                    listOf(
                        run(
                            text = "",
                            marks = listOf("wikiLink"),
                            attrs =
                                mapOf(
                                    "wikiLink.target" to "Design Spec",
                                    "wikiLink.size" to "medium",
                                    "wikiLink.cover" to "true",
                                    "wikiLink.preview" to "true"
                                )
                        )
                    )
            )
        val card = NoteLinkDisplay.card(cardBlock)
        assertNotNull(card)
        assertEquals("Design Spec", card!!.target)
        assertTrue(card.isBoxed)
        assertTrue(card.display.cover)
        assertTrue(card.display.preview)

        val inlineOnly =
            block(
                id = "p1",
                kind = "paragraph",
                inline = listOf(run(text = "see "), run(text = "Spec", marks = listOf("wikiLink"), target = "Spec"))
            )
        assertNull(NoteLinkDisplay.card(inlineOnly))

        val props =
            listOf(
                NoteProperty(
                    name = "description",
                    valueJson = "\"  Short summary  \"",
                    typeName = null,
                    optionsJson = null,
                    color = null
                )
            )
        assertEquals("Short summary", NoteLinkPreview.description(props))
        assertEquals("First Second Third", NoteLinkPreview.snippet("# First\n- Second\n* Third\nFourth"))
    }
}
