package com.memrynote.app.features.notes.portal

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.retain.retain
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalLocale
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.LayoutDirection
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.memrynote.app.R
import com.memrynote.app.design.Tokens
import com.memrynote.app.features.notes.NoteRoute
import com.memrynote.app.features.notes.blocks.BlockContext
import com.memrynote.app.features.notes.blocks.BlockTextSlot
import com.memrynote.app.features.notes.blocks.CodeRow
import com.memrynote.app.features.notes.blocks.NoteBlockColumn
import com.memrynote.app.features.notes.blocks.NoteBlockRow
import com.memrynote.app.features.notes.blocks.RowDecorator
import com.memrynote.app.features.notes.blocks.plainText
import java.text.NumberFormat

@Composable
internal fun PortalBlock(row: NoteBlockRow, ctx: BlockContext) {
    val reader = ctx.linkSource
    val text = row.block.plainText
    if (reader == null) {
        CodeRow(row, PortalFence.LANGUAGE, text, ctx.copy(textSlot = BlockTextSlot.Default))
        return
    }
    val ancestry = ctx.portalAncestry.withHost(ctx.noteId)
    val filler = ctx.linkFiller
    val store = retain(reader, filler, text, ancestry) { PortalStore(reader, filler, text, ancestry) }
    key(store) {
        val phase by store.phase.collectAsStateWithLifecycle()
        LaunchedEffect(store, ctx.syncPasses) { store.observe(ctx.syncPasses) }
        PortalFrame(phase, store.target, ctx)
    }
}

@Composable
private fun PortalFrame(phase: PortalPhase, target: PortalTarget?, ctx: BlockContext) {
    val source = target as? PortalTarget.Source
    val openNote = ctx.openNote
    val stopped = phase as? PortalPhase.Stopped
    val open =
        if (source != null && openNote != null && stopped?.state?.offersSource != false) {
            { openNote(NoteRoute(source.id)) }
        } else {
            null
        }
    val rail = Tokens.Text.tertiary.color.copy(alpha = 0.45f)
    Column(
        modifier =
            Modifier
                .fillMaxWidth()
                .drawBehind {
                    val width = 2.dp.toPx()
                    val x = if (layoutDirection == LayoutDirection.Ltr) width / 2 else size.width - width / 2
                    drawLine(rail, Offset(x, 0f), Offset(x, size.height), width, StrokeCap.Round)
                }
                .padding(start = Tokens.Space.medium),
        verticalArrangement = Arrangement.spacedBy(Tokens.Space.small)
    ) {
        when (phase) {
            PortalPhase.Loading -> {
                PortalHeader(null, open)
                val loading = stringResource(R.string.notes_portal_loading)
                CircularProgressIndicator(
                    modifier = Modifier.size(16.dp).semantics { contentDescription = loading },
                    color = Tokens.Text.secondary.color,
                    strokeWidth = 2.dp
                )
            }

            is PortalPhase.Stopped -> PortalHeader(phase.message(target), open, isHeading = false)

            is PortalPhase.Ready -> {
                PortalHeader(phase.title?.ifEmpty { stringResource(R.string.notes_bookmark_untitled) }, open)
                if (source != null) {
                    NoteBlockColumn(phase.blocks, ctx.forPortal(source.id, phase))
                }
            }
        }
    }
}

private fun BlockContext.forPortal(id: String, ready: PortalPhase.Ready): BlockContext = copy(
    noteId = id,
    portalAncestry = ready.ancestry,
    tables = ready.tables,
    attachments = ready.attachments,
    attachmentFetches = emptyMap(),
    retryAttachments = null,
    taskCards = emptyMap(),
    inlineTransform = BlockContext.IdentityInlineTransform,
    textSlot = BlockTextSlot.Default,
    rowDecorator = RowDecorator.Default,
    highlightedBlockIndex = null,
    checkboxBase = null,
    onToggleBlock = null,
    onToggleCheckbox = null
)

private const val STACK_ACTION_FONT_SCALE = 1.5f

@Composable
private fun PortalHeader(label: String?, open: (() -> Unit)?, isHeading: Boolean = true) {
    val action: @Composable () -> Unit = {
        if (open != null) {
            TextButton(onClick = open, modifier = Modifier.heightIn(min = Tokens.Size.minimumHitArea)) {
                Text(
                    stringResource(R.string.notes_portal_open),
                    style = Tokens.Typography.caption.style,
                    color = Tokens.Text.tint.color
                )
            }
        }
    }
    val caption: @Composable (Modifier) -> Unit = { modifier ->
        Text(
            label.orEmpty(),
            modifier = if (isHeading && label != null) modifier.semantics { heading() } else modifier,
            style = Tokens.Typography.caption.style,
            color = Tokens.Text.secondary.color,
            maxLines = if (isHeading) 1 else Int.MAX_VALUE,
            overflow = TextOverflow.Ellipsis
        )
    }
    if (LocalDensity.current.fontScale >= STACK_ACTION_FONT_SCALE && open != null) {
        Column {
            if (label != null) caption(Modifier)
            action()
        }
    } else {
        Row(
            modifier = Modifier.fillMaxWidth(),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(Tokens.Space.small)
        ) {
            caption(Modifier.weight(1f))
            action()
        }
    }
}

@Composable
private fun PortalPhase.Stopped.message(target: PortalTarget?): String = when (state) {
    PortalState.CYCLE -> stringResource(R.string.notes_portal_cycle)

    PortalState.TOO_DEEP ->
        stringResource(
            R.string.notes_portal_too_deep,
            NumberFormat.getIntegerInstance(LocalLocale.current.platformLocale).format(PortalAncestry.MAX_DEPTH)
        )

    PortalState.MISSING_NOTE -> stringResource(R.string.notes_portal_missing_note)

    PortalState.INVALID -> stringResource(R.string.notes_portal_invalid)

    PortalState.FAILED -> stringResource(R.string.notes_portal_failed)

    PortalState.MISSING_BLOCK ->
        stringResource(
            R.string.notes_portal_missing_block,
            title.orEmpty().ifEmpty { stringResource(R.string.notes_bookmark_untitled) }
        )

    PortalState.SEARCH -> {
        val search = target as PortalTarget.Search
        val query = listOfNotNull(search.text, search.tag?.let { "#$it" }).joinToString(" ")
        stringResource(R.string.notes_portal_search, query)
    }
}
