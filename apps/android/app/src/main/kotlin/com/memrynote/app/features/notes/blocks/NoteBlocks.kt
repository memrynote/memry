package com.memrynote.app.features.notes.blocks

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyListScope
import androidx.compose.foundation.lazy.items
import androidx.compose.material3.HorizontalDivider
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.TextStyle
import com.memrynote.app.R
import com.memrynote.app.design.LocalAccentPalette
import com.memrynote.app.design.LocalMemryDark
import com.memrynote.app.design.Tokens
import com.memrynote.app.design.readingColumn
import com.memrynote.core.Block
import com.memrynote.core.BlockAttachment

fun LazyListScope.noteBlocks(items: List<NoteBodyItem>, ctx: BlockContext) {
    items(
        items = items,
        key = { it.key },
        contentType = { it.contentType }
    ) { item ->
        NoteBodyItemView(item = item, ctx = ctx)
    }
}

@Composable
fun NoteBlockColumn(
    blocks: List<Block>,
    ctx: BlockContext,
    modifier: Modifier = Modifier,
    flipped: Set<String> = emptySet()
) {
    val rows = NoteBlockList.rows(blocks, flipped = flipped)
    val items = ctx.layout.items(rows)
    val nestedCtx = ctx.copy(insideBox = true)
    Column(
        modifier = modifier.fillMaxWidth(),
        verticalArrangement = Arrangement.spacedBy(Tokens.Space.medium)
    ) {
        for (item in items) {
            NoteBodyItemView(item = item, ctx = nestedCtx)
        }
    }
}

@Composable
private fun NoteBodyItemView(item: NoteBodyItem, ctx: BlockContext) {
    when (item) {
        is NoteBodyItem.Row -> BlockRowFrame(row = item.row, ctx = ctx)

        is NoteBodyItem.Columns -> {
            val nestedCtx = ctx.copy(insideBox = true)
            val colsModifier =
                if (ctx.insideBox) {
                    Modifier.fillMaxWidth()
                } else {
                    Modifier
                        .fillMaxWidth()
                        .padding(horizontal = Tokens.Space.screenInline)
                        .readingColumn()
                }
            Column(
                modifier = colsModifier,
                verticalArrangement = Arrangement.spacedBy(Tokens.Space.medium)
            ) {
                for (column in item.columns) {
                    for (child in column.items) {
                        NoteBodyItemView(item = child, ctx = nestedCtx)
                    }
                }
            }
        }
    }
}

@Composable
internal fun buildRowAnnotated(row: NoteBlockRow, ctx: BlockContext): AnnotatedString {
    val dark = LocalMemryDark.current
    val accent = LocalAccentPalette.current
    val dateStrings = rememberDateMentionStrings()
    val raw =
        NoteInline.annotated(
            runs = row.block.inline,
            dark = dark,
            accent = accent,
            callbacks =
                InlineStyleCallbacks(
                    openWikiTarget = ctx.openWikiTarget,
                    openTag = ctx.openTag,
                    openUrl = ctx.openUrl,
                    toggleCheckbox = ctx.onToggleCheckbox,
                    titleExists = ctx.titleExists,
                    tagColors = ctx.tagColors
                ),
            checkboxBase = ctx.checkboxBase,
            dateStrings = dateStrings
        )
    return ctx.inlineTransform(row, raw)
}

@Composable
internal fun rowTextStyle(block: Block, base: TextStyle, inheritsInk: Boolean): TextStyle {
    val blockInk = block.blockInkName?.let { Tokens.Content.ink(it) }?.color
    val resolvedColor =
        when {
            blockInk != null -> blockInk
            inheritsInk -> Color.Unspecified
            else -> Tokens.Text.primary.color
        }
    return base.copy(color = resolvedColor)
}

internal val DefaultParagraphRenderer =
    BlockRenderer { row, ctx ->
        val block = row.block
        val inlineImages = block.inlineImageRuns
        val annotated = buildRowAnnotated(row, ctx)
        val style = rowTextStyle(block, Tokens.Typography.body.style, ctx.inheritsInk)
        if (inlineImages.isNotEmpty()) {
            Column(
                modifier = Modifier.fillMaxWidth(),
                verticalArrangement = Arrangement.spacedBy(Tokens.Space.small)
            ) {
                if (annotated.isNotEmpty()) {
                    ctx.textSlot.Text(
                        row = row,
                        text = annotated,
                        style = style,
                        align = block.blockTextAlign,
                        modifier = Modifier.fillMaxWidth()
                    )
                }
                for (img in inlineImages) {
                    val src = img.markAttrs["inlineImage.src"] ?: img.target
                    val binding = src?.let { ctx.attachments[it] } ?: BlockAttachment.Unknown
                    NoteImageBlock(
                        url = src,
                        name = img.markAttrs["inlineImage.alt"],
                        caption = null,
                        previewWidth = null,
                        binding = binding,
                        ctx = ctx
                    )
                }
            }
        } else {
            ctx.textSlot.Text(
                row = row,
                text = annotated,
                style = style,
                align = block.blockTextAlign,
                modifier = Modifier.fillMaxWidth()
            )
        }
    }

@Suppress("LongMethod")
fun registerDefaultBlockRenderers(renderers: BlockRenderers) {
    renderers.register(kind = "heading") { row, ctx ->
        val role = Tokens.Typography.bodyHeading(row.block.headingLevel)
        val style = rowTextStyle(row.block, role.style, ctx.inheritsInk)
        ctx.textSlot.Text(
            row = row,
            text = buildRowAnnotated(row, ctx),
            style = style,
            align = row.block.blockTextAlign,
            modifier = Modifier.fillMaxWidth().semantics { heading() }
        )
    }

    val listRenderer =
        BlockRenderer { row, ctx ->
            val style = rowTextStyle(row.block, Tokens.Typography.body.style, ctx.inheritsInk)
            MarkerRow(
                row = row,
                marker = row.marker ?: row.block.bulletMarker,
                text = buildRowAnnotated(row, ctx),
                style = style,
                align = row.block.blockTextAlign,
                ctx = ctx
            )
        }
    renderers.register(kind = "bulletListItem", renderer = listRenderer)
    renderers.register(kind = "numberedListItem", renderer = listRenderer)

    renderers.register(kind = "checkListItem") { row, ctx ->
        val style = rowTextStyle(row.block, Tokens.Typography.body.style, ctx.inheritsInk)
        CheckRow(
            row = row,
            isChecked = row.block.propFlag("checked"),
            isCanceled = row.block.propFlag("canceled"),
            text = buildRowAnnotated(row, ctx),
            style = style,
            align = row.block.blockTextAlign,
            ctx = ctx
        )
    }

    renderers.register(kind = "toggleListItem") { row, ctx ->
        val style = rowTextStyle(row.block, Tokens.Typography.body.style, ctx.inheritsInk)
        ToggleRow(
            row = row,
            isOpen = row.isOpen,
            text = buildRowAnnotated(row, ctx),
            style = style,
            align = row.block.blockTextAlign,
            ctx = ctx,
            onToggle = ctx.onToggleBlock?.let { toggle -> { toggle(row) } }
        )
    }

    renderers.register(kind = "quote") { row, ctx ->
        val blockInk = row.block.blockInkName?.let { Tokens.Content.ink(it) }?.color
        val style = Tokens.Typography.body.style.copy(color = blockInk ?: Tokens.Text.secondary.color)
        QuoteRow(
            row = row,
            text = buildRowAnnotated(row, ctx),
            style = style,
            align = row.block.blockTextAlign,
            ctx = ctx
        )
    }

    renderers.register(kind = "callout") { row, ctx ->
        val style = rowTextStyle(row.block, Tokens.Typography.body.style, ctx.inheritsInk)
        CalloutRow(
            row = row,
            type = row.block.propValue("type"),
            text = buildRowAnnotated(row, ctx),
            style = style,
            align = row.block.blockTextAlign,
            ctx = ctx
        )
    }

    renderers.register(kind = "codeBlock") { row, ctx ->
        when (val language = row.block.propValue("language")) {
            "memry-view" -> BlockPlaceholderRow(label = stringResource(R.string.notes_block_placeholder_view))

            "memry-portal" -> BlockPlaceholderRow(label = stringResource(R.string.notes_block_placeholder_portal))

            else ->
                CodeRow(
                    row = row,
                    language = language,
                    text = row.block.plainText,
                    ctx = ctx
                )
        }
    }

    renderers.register(kind = "divider") { _, _ ->
        HorizontalDivider(thickness = Tokens.Size.hairline, color = Tokens.Line.border.color)
    }

    renderers.register(kind = "bookmark") { row, ctx ->
        val subtitle =
            listOf(row.block.propValue("siteName"), row.block.propValue("domain"))
                .firstOrNull { !it.isNullOrEmpty() }
        BookmarkCard(
            url = row.block.propValue("url"),
            title = row.block.propValue("title"),
            subtitle = subtitle,
            openUrl = ctx.openUrl
        )
    }

    renderers.register(kind = "youtubeEmbed") { row, ctx ->
        YouTubeCard(
            videoUrl = row.block.propValue("videoUrl"),
            videoId = row.block.propValue("videoId"),
            title = row.block.propValue("title"),
            openUrl = ctx.openUrl
        )
    }

    renderers.register(
        kind = "paragraph",
        priority = 10,
        applies = { block -> NoteLinkDisplay.card(block) != null }
    ) { row, ctx ->
        val card = NoteLinkDisplay.card(row.block)
        if (card != null) {
            NoteLinkCard(card = card, chip = buildRowAnnotated(row, ctx), ctx = ctx)
        } else {
            DefaultParagraphRenderer.Render(row, ctx)
        }
    }

    val imageRenderer =
        BlockRenderer { row, ctx ->
            val url = row.block.propValue("url")
            val binding = url?.let { ctx.attachments[it] } ?: BlockAttachment.Unknown
            NoteImageBlock(
                url = url,
                name = row.block.propValue("name"),
                caption = row.block.propValue("caption"),
                previewWidth = row.block.propValue("previewWidth")?.toDoubleOrNull(),
                binding = binding,
                ctx = ctx
            )
        }
    renderers.register(kind = "image", renderer = imageRenderer)
    renderers.register(kind = "inlineImage", renderer = imageRenderer)

    val attachmentRenderer =
        BlockRenderer { row, ctx ->
            val url = row.block.propValue("url")
            val binding = url?.let { ctx.attachments[it] } ?: BlockAttachment.Unknown
            NoteAttachmentCardBlock(
                kind = row.block.kind,
                url = url,
                name = row.block.propValue("name"),
                sizeBytes = row.block.propValue("size")?.toLongOrNull(),
                caption = row.block.propValue("caption"),
                binding = binding,
                ctx = ctx
            )
        }
    renderers.register(kind = "file", renderer = attachmentRenderer)
    renderers.register(kind = "audio", renderer = attachmentRenderer)
    renderers.register(kind = "video", renderer = attachmentRenderer)

    registerPlaceholderRenderers(renderers)
}

private fun registerPlaceholderRenderers(renderers: BlockRenderers) {
    renderers.register(kind = "table", breaksOut = true) { _, _ ->
        BlockPlaceholderRow(label = stringResource(R.string.notes_block_placeholder_table))
    }
    renderers.register(kind = "taskBlock") { row, _ ->
        val title = row.block.propValue("title")?.takeIf { it.isNotEmpty() }
        BlockPlaceholderRow(label = title ?: stringResource(R.string.notes_block_placeholder_task))
    }
    renderers.register(kind = "mathBlock") { row, _ ->
        BlockPlaceholderRow(
            label = stringResource(R.string.notes_block_placeholder_math),
            detail = row.block.propValue("latex")?.takeIf { it.isNotEmpty() }
        )
    }
    renderers.register(kind = "diagram") { _, _ ->
        BlockPlaceholderRow(label = stringResource(R.string.notes_block_placeholder_diagram))
    }
    renderers.register(kind = "whiteboard", breaksOut = true) { _, _ ->
        BlockPlaceholderRow(label = stringResource(R.string.notes_block_placeholder_whiteboard))
    }
}
