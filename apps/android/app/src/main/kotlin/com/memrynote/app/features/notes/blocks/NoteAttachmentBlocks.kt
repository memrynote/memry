package com.memrynote.app.features.notes.blocks

import android.text.format.Formatter
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.CircularProgressIndicator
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
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.memrynote.app.R
import com.memrynote.app.core.UserFacingError
import com.memrynote.app.design.ErrorNotice
import com.memrynote.app.design.MemryButton
import com.memrynote.app.design.MemryButtonKind
import com.memrynote.app.design.MemryIcons
import com.memrynote.app.design.Tokens
import com.memrynote.app.features.notes.page.BodyFetch
import com.memrynote.app.features.sync.AttachmentFetchState
import com.memrynote.core.BlockAttachment
import com.memrynote.core.NoteFile

private val SPINNER_SIZE = 18.dp
private val SPINNER_STROKE = 2.dp
private val CARD_ICON_SIZE = 20.dp

@Suppress("LongParameterList")
@Composable
fun NoteAttachmentCardBlock(
    kind: String,
    url: String?,
    name: String?,
    sizeBytes: Long?,
    caption: String?,
    binding: BlockAttachment,
    ctx: BlockContext,
    modifier: Modifier = Modifier
) {
    val context = LocalContext.current
    val label =
        name?.takeIf { it.isNotEmpty() }
            ?: url?.takeIf { it.isNotEmpty() }?.let(::attachmentBasename)
            ?: stringResource(R.string.notes_attachment_file_fallback)
    val icon = attachmentKindIcon(kind)
    val measured = sizeBytes?.takeIf { it > 0L }?.let { Formatter.formatShortFileSize(context, it) }

    Column(
        modifier = modifier.fillMaxWidth(),
        verticalArrangement = Arrangement.spacedBy(Tokens.Space.small)
    ) {
        when (binding) {
            is BlockAttachment.Remote ->
                AttachmentCard(icon, label, measured ?: binding.url, onClick = { ctx.openUrl(binding.url) })

            is BlockAttachment.Bound -> BoundAttachmentCard(binding.attachment, icon, label, measured, ctx)

            BlockAttachment.Unknown ->
                WaitingAttachmentCard(
                    null,
                    icon,
                    label,
                    stringResource(R.string.notes_attachment_not_downloaded),
                    ctx
                )

            is BlockAttachment.Ambiguous ->
                AttachmentCard(MemryIcons.warning, label, stringResource(R.string.notes_attachment_ambiguous))
        }
        if (!caption.isNullOrEmpty()) {
            Text(text = caption, style = Tokens.Typography.caption.style, color = Tokens.Text.secondary.color)
        }
    }
}

@Composable
private fun attachmentKindIcon(kind: String): ImageVector = when (kind) {
    "audio" -> MemryIcons.audio
    "video" -> MemryIcons.video
    else -> MemryIcons.file
}

@Composable
private fun BoundAttachmentCard(
    attachment: com.memrynote.core.CachedAttachment,
    icon: ImageVector,
    label: String,
    measured: String?,
    ctx: BlockContext
) {
    var intact by remember(attachment, ctx.vaultImagesDir, ctx.attachmentReloadGeneration) {
        mutableStateOf(ctx.integrityCache.cachedIntactPath(attachment, ctx.vaultImagesDir))
    }
    LaunchedEffect(attachment, ctx.vaultImagesDir, ctx.attachmentReloadGeneration) {
        if (intact == null && !attachment.localPath.isNullOrEmpty()) {
            intact = ctx.integrityCache.verifyAsync(attachment, ctx.vaultImagesDir)
        }
    }
    if (intact != null) {
        AttachmentCard(
            icon = icon,
            label = attachment.filename ?: label,
            detail = measured ?: stringResource(R.string.notes_attachment_downloaded)
        )
    } else {
        val waitingDetail =
            if (measured != null) {
                stringResource(R.string.notes_attachment_size_not_downloaded, measured)
            } else {
                stringResource(R.string.notes_attachment_not_downloaded)
            }
        WaitingAttachmentCard(
            attachmentId = attachment.attachmentId,
            icon = icon,
            label = attachment.filename ?: label,
            detail = waitingDetail,
            ctx = ctx
        )
    }
}

@Composable
fun NoteFileView(
    file: NoteFile,
    fetch: BodyFetch,
    ctx: BlockContext,
    onRetry: () -> Unit,
    modifier: Modifier = Modifier
) {
    val name = file.attachment?.filename ?: file.attachmentId
    val binding = file.attachment?.let { BlockAttachment.Bound(it) } ?: BlockAttachment.Unknown

    Column(
        modifier = modifier.fillMaxWidth().testTag("note.file"),
        verticalArrangement = Arrangement.spacedBy(Tokens.Space.small)
    ) {
        if (file.fileType == "image") {
            NoteImageBlock(
                url = name,
                name = name,
                caption = null,
                previewWidth = null,
                binding = binding,
                ctx = ctx
            )
        } else {
            val kind = if (file.fileType == "audio" || file.fileType == "video") file.fileType else "file"
            NoteAttachmentCardBlock(
                kind = kind,
                url = name,
                name = name,
                sizeBytes = file.attachment?.remoteSize,
                caption = null,
                binding = binding,
                ctx = ctx
            )
        }
        when (fetch) {
            BodyFetch.Fetching -> {
                Row(
                    horizontalArrangement = Arrangement.spacedBy(Tokens.Space.small),
                    verticalAlignment = Alignment.CenterVertically
                ) {
                    CircularProgressIndicator(
                        modifier = Modifier.size(SPINNER_SIZE),
                        strokeWidth = SPINNER_STROKE,
                        color = Tokens.Text.secondary.color
                    )
                    Text(
                        text = stringResource(R.string.notes_file_downloading),
                        style = Tokens.Typography.supporting.style,
                        color = Tokens.Text.secondary.color
                    )
                }
            }

            is BodyFetch.Failed -> {
                ErrorNotice(error = fetch.error, code = null)
                MemryButton(kind = MemryButtonKind.SECONDARY, onClick = onRetry) {
                    Text(text = stringResource(R.string.notes_try_again))
                }
            }

            BodyFetch.Idle, BodyFetch.Incomplete -> Unit
        }
    }
}

@Composable
internal fun WaitingAttachmentCard(
    attachmentId: String?,
    icon: ImageVector,
    label: String,
    detail: String,
    ctx: BlockContext
) {
    val fetchState = attachmentId?.let { ctx.attachmentFetches[it] }
    when (fetchState) {
        null -> AttachmentCard(icon = icon, label = label, detail = detail)

        AttachmentFetchState.Downloading -> {
            AttachmentCard(
                icon = icon,
                label = label,
                detail = stringResource(R.string.notes_attachment_downloading),
                busy = true
            )
        }

        is AttachmentFetchState.Failed -> {
            Column(verticalArrangement = Arrangement.spacedBy(Tokens.Space.small)) {
                AttachmentCard(
                    icon = MemryIcons.warning,
                    label = label,
                    detail = stringResource(R.string.notes_attachment_download_failed, fetchState.error.text)
                )
                if (fetchState.error.recourse == UserFacingError.Recourse.RETRY && ctx.retryAttachments != null) {
                    MemryButton(kind = MemryButtonKind.SECONDARY, onClick = ctx.retryAttachments) {
                        Text(text = stringResource(R.string.notes_try_again))
                    }
                }
            }
        }
    }
}

@Composable
internal fun AttachmentCard(
    icon: ImageVector,
    label: String,
    detail: String,
    busy: Boolean = false,
    onClick: (() -> Unit)? = null
) {
    val shape = RoundedCornerShape(Tokens.Radius.card)
    Row(
        modifier =
            Modifier
                .fillMaxWidth()
                .clip(shape)
                .border(Tokens.Size.hairline, Tokens.Line.border.color, shape)
                .then(if (onClick != null) Modifier.clickable(role = Role.Button, onClick = onClick) else Modifier)
                .padding(Tokens.Space.inset)
                .semantics(mergeDescendants = true) { contentDescription = "$label, $detail" },
        horizontalArrangement = Arrangement.spacedBy(Tokens.Space.medium),
        verticalAlignment = Alignment.CenterVertically
    ) {
        Icon(
            imageVector = icon,
            contentDescription = null,
            tint = Tokens.Text.secondary.color,
            modifier = Modifier.size(CARD_ICON_SIZE)
        )
        Column(
            modifier = Modifier.weight(1f),
            verticalArrangement = Arrangement.spacedBy(Tokens.Space.tight)
        ) {
            Text(
                text = label,
                style = Tokens.Typography.supporting.style,
                color = Tokens.Text.primary.color,
                maxLines = 2,
                overflow = TextOverflow.Ellipsis
            )
            Text(
                text = detail,
                style = Tokens.Typography.caption.style,
                color = Tokens.Text.secondary.color
            )
        }
        if (busy) {
            CircularProgressIndicator(
                modifier = Modifier.size(SPINNER_SIZE),
                strokeWidth = SPINNER_STROKE,
                color = Tokens.Text.secondary.color
            )
        }
    }
}

internal fun attachmentBasename(path: String): String =
    path.replace('\\', '/').split('/').lastOrNull { it.isNotEmpty() } ?: path
