package com.memrynote.app.features.notes.blocks

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalLocale
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.AnnotatedString
import com.memrynote.app.R
import com.memrynote.app.design.AccentColor
import com.memrynote.app.design.LocalAccentPalette
import com.memrynote.app.design.LocalMemryDark
import com.memrynote.app.design.Tokens
import com.memrynote.app.design.paneBreakout
import com.memrynote.app.design.readingColumn
import com.memrynote.app.features.notes.DateMentionStrings
import com.memrynote.app.features.notes.portal.strippedAnchor
import com.memrynote.core.InlineRun
import java.time.Instant
import java.time.LocalDate
import java.time.ZoneId
import java.util.Locale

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
    return remember(fallback, today, tomorrow, yesterday, thisTpl, nextTpl, lastTpl) {
        DateMentionStrings(
            fallback = fallback,
            today = today,
            tomorrow = tomorrow,
            yesterday = yesterday,
            thisWeekday = { day -> thisTpl.replace("%s", day) },
            nextWeekday = { day -> nextTpl.replace("%s", day) },
            lastWeekday = { day -> lastTpl.replace("%s", day) }
        )
    }
}

internal data class RowAnnotatedKey(
    val rowKey: Any,
    val dark: Boolean,
    val accent: AccentColor.Palette,
    val openWikiTarget: ((String) -> Unit)?,
    val openTag: ((String) -> Unit)?,
    val openUrl: (String) -> Unit,
    val onToggleCheckbox: ((Int) -> Unit)?,
    val titleExists: ((String) -> Boolean)?,
    val tagColors: Map<String, String>,
    val checkboxBase: Int?,
    val inlineTransform: (NoteBlockRow, AnnotatedString) -> AnnotatedString,
    val dateStrings: DateMentionStrings,
    val locale: Locale,
    val zoneId: ZoneId,
    val today: LocalDate?
)

@Suppress("LongParameterList")
internal fun rowAnnotatedKey(
    row: NoteBlockRow,
    ctx: BlockContext,
    dark: Boolean,
    accent: AccentColor.Palette,
    dateStrings: DateMentionStrings,
    locale: Locale,
    zoneId: ZoneId,
    today: LocalDate?
): RowAnnotatedKey {
    val inlineTransform = ctx.inlineTransform
    val rowKey: Any = if (inlineTransform === BlockContext.IdentityInlineTransform) row.block.inline else row
    return RowAnnotatedKey(
        rowKey = rowKey,
        dark = dark,
        accent = accent,
        openWikiTarget = ctx.openWikiTarget,
        openTag = ctx.openTag,
        openUrl = ctx.openUrl,
        onToggleCheckbox = ctx.onToggleCheckbox,
        titleExists = ctx.titleExists,
        tagColors = ctx.tagColors,
        checkboxBase = ctx.checkboxBase,
        inlineTransform = inlineTransform,
        dateStrings = dateStrings,
        locale = locale,
        zoneId = zoneId,
        today = if (today != null && row.block.inline.hasDateMention()) today else null
    )
}

@Suppress("LongParameterList")
internal fun computeRowAnnotated(
    row: NoteBlockRow,
    ctx: BlockContext,
    dark: Boolean,
    accent: AccentColor.Palette,
    dateStrings: DateMentionStrings,
    now: Instant,
    zoneId: ZoneId,
    locale: Locale
): AnnotatedString {
    val raw =
        NoteInline.annotated(
            runs = strippedAnchor(row.block.inline),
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
            now = now,
            zoneId = zoneId,
            locale = locale,
            dateStrings = dateStrings
        )
    return ctx.inlineTransform(row, raw)
}

@Composable
internal fun buildRowAnnotated(row: NoteBlockRow, ctx: BlockContext): AnnotatedString {
    val dark = LocalMemryDark.current
    val accent = LocalAccentPalette.current
    val dateStrings = ctx.dateStrings ?: rememberDateMentionStrings()
    val locale = LocalLocale.current.platformLocale
    val zoneId = ZoneId.systemDefault()
    val today = if (row.block.inline.hasDateMention()) LocalDate.now(zoneId) else null
    val key = rowAnnotatedKey(row, ctx, dark, accent, dateStrings, locale, zoneId, today)
    return remember(key) {
        val now = today?.atStartOfDay(zoneId)?.toInstant() ?: Instant.now()
        computeRowAnnotated(row, ctx, dark, accent, dateStrings, now, zoneId, locale)
    }
}

private fun List<InlineRun>.hasDateMention(): Boolean = any { "dateMention" in it.marks }
