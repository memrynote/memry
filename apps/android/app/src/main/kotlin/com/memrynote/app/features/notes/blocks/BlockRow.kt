package com.memrynote.app.features.notes.blocks

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import com.memrynote.app.R
import com.memrynote.app.design.Tokens
import com.memrynote.app.design.paneBreakout
import com.memrynote.app.design.readingColumn
import com.memrynote.app.features.notes.DateMentionStrings

@Composable
fun BlockRowFrame(row: NoteBlockRow, ctx: BlockContext, modifier: Modifier = Modifier) {
    val block = row.block
    if (block.isStructuralColumnBlock) return

    val resolved = ctx.renderers.resolve(block)
    val breaksOut = resolved?.breaksOut == true && !ctx.insideBox
    val blockFill = block.blockFillName?.let { Tokens.Content.fill(it) }?.color
    val isHighlighted = ctx.highlightedBlockIndex == row.index
    val effectiveFill =
        when {
            isHighlighted -> Tokens.Canvas.surfaceActive.color
            blockFill != null -> blockFill
            else -> Color.Unspecified
        }
    val toggleShift = Tokens.Space.small + Tokens.Space.tight
    val startIndent = Tokens.Space.inset * row.indent + toggleShift * row.toggleDepth

    Box(
        modifier =
            modifier
                .blockMeasure(insideBox = ctx.insideBox, breaksOut = breaksOut)
                .testTag("note.block.${block.id ?: row.index}")
    ) {
        ctx.rowDecorator.Decorate(row) {
            Box(
                modifier =
                    Modifier
                        .fillMaxWidth()
                        .padding(start = startIndent)
                        .then(
                            if (effectiveFill != Color.Unspecified) {
                                Modifier
                                    .clip(RoundedCornerShape(Tokens.Radius.control))
                                    .background(effectiveFill)
                                    .padding(Tokens.Space.small)
                            } else {
                                Modifier
                            }
                        )
            ) {
                if (resolved != null) {
                    resolved.renderer.Render(row, ctx)
                } else {
                    DefaultParagraphRenderer.Render(row, ctx)
                }
            }
        }
    }
}

private fun Modifier.blockMeasure(insideBox: Boolean, breaksOut: Boolean): Modifier = when {
    insideBox -> fillMaxWidth()

    breaksOut ->
        fillMaxWidth()
            .padding(horizontal = Tokens.Space.screenInline)
            .readingColumn()
            .paneBreakout()

    else ->
        fillMaxWidth()
            .padding(horizontal = Tokens.Space.screenInline)
            .readingColumn()
}

@Composable
fun rememberDateMentionStrings(): DateMentionStrings {
    val fallback = stringResource(R.string.notes_date_fallback)
    val today = stringResource(R.string.notes_date_today)
    val tomorrow = stringResource(R.string.notes_date_tomorrow)
    val yesterday = stringResource(R.string.notes_date_yesterday)
    val thisTpl = stringResource(R.string.notes_date_this_weekday, "%s")
    val nextTpl = stringResource(R.string.notes_date_next_weekday, "%s")
    val lastTpl = stringResource(R.string.notes_date_last_weekday, "%s")
    return DateMentionStrings(
        fallback = fallback,
        today = today,
        tomorrow = tomorrow,
        yesterday = yesterday,
        thisWeekday = { day -> thisTpl.replace("%s", day) },
        nextWeekday = { day -> nextTpl.replace("%s", day) },
        lastWeekday = { day -> lastTpl.replace("%s", day) }
    )
}
