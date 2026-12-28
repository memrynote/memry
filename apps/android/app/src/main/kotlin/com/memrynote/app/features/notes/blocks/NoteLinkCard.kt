package com.memrynote.app.features.notes.blocks

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.onClick
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.LinkAnnotation
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.memrynote.app.R
import com.memrynote.app.core.Log
import com.memrynote.app.design.MemryIcons
import com.memrynote.app.design.Tokens
import com.memrynote.app.features.notes.NotesReading
import com.memrynote.app.features.notes.page.NoteCoverBand
import com.memrynote.app.features.notes.page.NoteCoverValue
import kotlinx.coroutines.CancellationException

private val SMALL_ICON_SIZE = 16.dp
private val MEDIUM_ICON_SIZE = 24.dp
private val MEDIUM_TILE_SIZE = 48.dp
private val MEDIUM_TILE_RADIUS = 10.dp
private val SMALL_THUMB_WIDTH = 64.dp
private val SMALL_THUMB_HEIGHT = 44.dp
private val MEDIUM_THUMB_WIDTH = 96.dp
private val MEDIUM_THUMB_HEIGHT = 64.dp
private val SMALL_SPACING = 10.dp
private val MEDIUM_SPACING = 14.dp
private val SMALL_PAD_V = 10.dp
private val SMALL_PAD_H = 12.dp
private val MEDIUM_PAD = 14.dp

data class NoteLinkInfo(val noteId: String, val preview: String?, val cover: NoteCoverValue?) {
    companion object {
        suspend fun load(card: NoteLinkDisplay.Card, reader: NotesReading): NoteLinkInfo? {
            val hit = reader.resolveWikiTarget(card.target) ?: return null
            val display = card.display
            var description: String? = null
            var cover: NoteCoverValue? = null
            if (display.preview || display.cover) {
                val metadata = reader.metadata(hit.id)
                if (metadata != null) {
                    if (display.preview) description = NoteLinkPreview.description(metadata.properties)
                    if (display.cover) cover = NoteCoverValue.of(metadata.coverJson)
                }
            }
            var preview = description
            if (display.preview && preview == null) {
                val detail = reader.read(hit.id)
                if (detail != null) preview = NoteLinkPreview.snippet(detail.body.text)
            }
            return NoteLinkInfo(noteId = hit.id, preview = preview, cover = cover)
        }
    }
}

private sealed interface LinkCardPhase {
    data object Loading : LinkCardPhase

    data class Ready(val info: NoteLinkInfo) : LinkCardPhase

    data object Missing : LinkCardPhase
}

@Suppress("TooGenericExceptionCaught")
@Composable
fun NoteLinkCard(
    card: NoteLinkDisplay.Card,
    chip: AnnotatedString,
    ctx: BlockContext,
    modifier: Modifier = Modifier,
    preloaded: NoteLinkInfo? = null
) {
    var phase by remember(card, preloaded) {
        mutableStateOf<LinkCardPhase>(
            if (preloaded != null) LinkCardPhase.Ready(preloaded) else LinkCardPhase.Loading
        )
    }
    LaunchedEffect(card, ctx.linkSource, preloaded) {
        if (preloaded != null) return@LaunchedEffect
        val reader = ctx.linkSource ?: return@LaunchedEffect
        try {
            val info = NoteLinkInfo.load(card, reader)
            phase = if (info != null) LinkCardPhase.Ready(info) else LinkCardPhase.Missing
        } catch (cancelled: CancellationException) {
            throw cancelled
        } catch (_: Throwable) {
            Log.storage.error("a linked note could not be read")
        }
    }

    val info = (phase as? LinkCardPhase.Ready)?.info
    when (phase) {
        LinkCardPhase.Missing -> UnresolvedNoteLink(card = card, ctx = ctx, modifier = modifier)

        LinkCardPhase.Loading, is LinkCardPhase.Ready -> {
            if (card.isBoxed) {
                NoteLinkBox(card = card, info = info, ctx = ctx, modifier = modifier)
            } else {
                InlinePreviewLink(chip = chip, previewText = info?.preview, modifier = modifier)
            }
        }
    }
}

@Composable
private fun UnresolvedNoteLink(card: NoteLinkDisplay.Card, ctx: BlockContext, modifier: Modifier) {
    val unresolved =
        buildAnnotatedString {
            val start = length
            append(card.title)
            addStyle(SpanStyle(color = Tokens.Text.secondary.color), start, length)
            addStringAnnotation(NoteInline.DASH_ANNOTATION_TAG, "true", start, length)
            val open = ctx.openWikiTarget
            if (open != null) {
                addLink(
                    LinkAnnotation.Clickable("${NoteInline.WIKI_TAG_PREFIX}${card.target}") { open(card.target) },
                    start,
                    length
                )
            }
        }
    BlockText(
        text = unresolved,
        style = Tokens.Typography.body.style,
        align = TextAlign.Start,
        modifier = modifier.fillMaxWidth()
    )
}

@Composable
private fun InlinePreviewLink(chip: AnnotatedString, previewText: String?, modifier: Modifier) {
    val combined =
        buildAnnotatedString {
            append(chip)
            if (!previewText.isNullOrEmpty()) {
                val start = length
                append("  $previewText")
                addStyle(SpanStyle(color = Tokens.Text.secondary.color), start, length)
            }
        }
    BlockText(
        text = combined,
        style = Tokens.Typography.body.style,
        align = TextAlign.Start,
        modifier = modifier.fillMaxWidth()
    )
}

@Composable
private fun NoteLinkBox(
    card: NoteLinkDisplay.Card,
    info: NoteLinkInfo?,
    ctx: BlockContext,
    modifier: Modifier = Modifier
) {
    val medium = card.display.size == NoteLinkDisplay.Size.MEDIUM
    val shape = RoundedCornerShape(if (medium) Tokens.Radius.card else Tokens.Radius.control)
    val openLabel = stringResource(R.string.notes_link_card_open_label)
    val open = ctx.openWikiTarget
    val clickModifier =
        if (open != null) {
            Modifier
                .clickable(role = Role.Button) { open(card.target) }
                .semantics(mergeDescendants = true) { onClick(label = openLabel, action = null) }
        } else {
            Modifier.semantics(mergeDescendants = true) {}
        }

    Row(
        modifier =
            modifier
                .fillMaxWidth()
                .clip(shape)
                .border(Tokens.Size.hairline, Tokens.Line.border.color, shape)
                .then(clickModifier)
                .padding(
                    horizontal = if (medium) MEDIUM_PAD else SMALL_PAD_H,
                    vertical = if (medium) MEDIUM_PAD else SMALL_PAD_V
                ),
        horizontalArrangement = Arrangement.spacedBy(if (medium) MEDIUM_SPACING else SMALL_SPACING),
        verticalAlignment = Alignment.CenterVertically
    ) {
        NoteLinkBoxIcon(medium = medium)
        NoteLinkBoxTexts(title = card.title, preview = info?.preview, medium = medium, modifier = Modifier.weight(1f))
        val cover = info?.cover
        val reader = ctx.linkSource
        if (cover != null && reader != null) {
            val thumbW = if (medium) MEDIUM_THUMB_WIDTH else SMALL_THUMB_WIDTH
            val thumbH = if (medium) MEDIUM_THUMB_HEIGHT else SMALL_THUMB_HEIGHT
            NoteCoverBand(
                cover = cover,
                noteId = info.noteId,
                reader = reader,
                filler = ctx.linkFiller,
                reachability = ctx.linkReachability,
                imagesDir = ctx.vaultImagesDir,
                syncPasses = ctx.syncPasses,
                heightOverride = thumbH,
                integrityCache = ctx.integrityCache,
                modifier = Modifier.size(width = thumbW, height = thumbH).clip(RoundedCornerShape(Tokens.Radius.small))
            )
        }
    }
}

@Composable
private fun NoteLinkBoxIcon(medium: Boolean) {
    if (medium) {
        Box(
            modifier =
                Modifier
                    .size(MEDIUM_TILE_SIZE)
                    .clip(RoundedCornerShape(MEDIUM_TILE_RADIUS))
                    .background(Tokens.Canvas.surface.color),
            contentAlignment = Alignment.Center
        ) {
            Icon(
                imageVector = MemryIcons.article,
                contentDescription = null,
                tint = Tokens.Text.secondary.color,
                modifier = Modifier.size(MEDIUM_ICON_SIZE)
            )
        }
    } else {
        Icon(
            imageVector = MemryIcons.article,
            contentDescription = null,
            tint = Tokens.Text.secondary.color,
            modifier = Modifier.size(SMALL_ICON_SIZE)
        )
    }
}

@Composable
private fun NoteLinkBoxTexts(title: String, preview: String?, medium: Boolean, modifier: Modifier) {
    Column(modifier = modifier, verticalArrangement = Arrangement.spacedBy(Tokens.Space.tight)) {
        Text(
            text = title,
            style = Tokens.Typography.body.style.copy(fontWeight = FontWeight.SemiBold),
            color = Tokens.Text.primary.color,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis
        )
        if (!preview.isNullOrEmpty()) {
            Text(
                text = preview,
                style = Tokens.Typography.supporting.style,
                color = Tokens.Text.secondary.color,
                maxLines = if (medium) 2 else 1,
                overflow = TextOverflow.Ellipsis
            )
        }
    }
}
