package com.memrynote.app.features.notes.blocks

import android.graphics.Bitmap
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import com.memrynote.app.R
import com.memrynote.app.design.BitmapDecoding
import com.memrynote.app.design.BitmapMemoryCache
import com.memrynote.app.design.MemryIcons
import com.memrynote.app.design.RemoteImage
import com.memrynote.app.design.Tokens
import com.memrynote.core.BlockAttachment
import com.memrynote.core.CachedAttachment
import java.io.File

private val PLACEHOLDER_IMAGE_HEIGHT = 160.dp

@Suppress("LongParameterList")
@Composable
fun NoteImageBlock(
    url: String?,
    name: String?,
    caption: String?,
    previewWidth: Double?,
    binding: BlockAttachment,
    ctx: BlockContext,
    modifier: Modifier = Modifier
) {
    val label =
        name?.takeIf { it.isNotEmpty() }
            ?: url?.takeIf { it.isNotEmpty() }?.let(::attachmentBasename)
            ?: stringResource(R.string.notes_attachment_picture_fallback)
    val maxWidthDp = previewWidth?.takeIf { it.isFinite() && it > 0.0 }?.dp

    Column(
        modifier = modifier.fillMaxWidth(),
        verticalArrangement = Arrangement.spacedBy(Tokens.Space.small)
    ) {
        when (binding) {
            is BlockAttachment.Remote -> RemoteImageContent(binding.url, label, maxWidthDp)

            is BlockAttachment.Bound -> BoundLocalImage(binding.attachment, label, maxWidthDp, ctx)

            BlockAttachment.Unknown -> {
                WaitingAttachmentCard(
                    attachmentId = null,
                    icon = MemryIcons.photo,
                    label = label,
                    detail = stringResource(R.string.notes_attachment_not_downloaded),
                    ctx = ctx
                )
            }

            is BlockAttachment.Ambiguous -> {
                AttachmentCard(
                    icon = MemryIcons.warning,
                    label = label,
                    detail = stringResource(R.string.notes_attachment_ambiguous)
                )
            }
        }
        if (!caption.isNullOrEmpty()) {
            Text(
                text = caption,
                style = Tokens.Typography.caption.style,
                color = Tokens.Text.secondary.color
            )
        }
    }
}

@Composable
private fun RemoteImageContent(url: String, label: String, maxWidthDp: Dp?) {
    RemoteImage(
        url = url,
        contentDescription = label,
        contentScale = ContentScale.Fit,
        modifier =
            Modifier
                .then(if (maxWidthDp != null) Modifier.widthIn(max = maxWidthDp) else Modifier)
                .fillMaxWidth()
                .clip(RoundedCornerShape(Tokens.Radius.card)),
        placeholder = {
            AttachmentCard(
                icon = MemryIcons.photo,
                label = label,
                detail = stringResource(R.string.notes_attachment_loading)
            )
        },
        error = {
            AttachmentCard(
                icon = MemryIcons.photo,
                label = label,
                detail = stringResource(R.string.notes_attachment_remote_failed)
            )
        }
    )
}

@Composable
private fun BoundLocalImage(attachment: CachedAttachment, label: String, maxWidthDp: Dp?, ctx: BlockContext) {
    val density = LocalDensity.current
    val maxPx =
        with(density) {
            val target = if (maxWidthDp != null) minOf(maxWidthDp, Tokens.Size.reading) else Tokens.Size.reading
            target.roundToPx().coerceAtLeast(1)
        }
    var verifiedPath by remember(attachment, ctx.vaultImagesDir, ctx.attachmentReloadGeneration) {
        mutableStateOf(ctx.integrityCache.cachedIntactPath(attachment, ctx.vaultImagesDir))
    }
    var checking by remember(attachment, ctx.vaultImagesDir, ctx.attachmentReloadGeneration) {
        mutableStateOf(verifiedPath == null && !attachment.localPath.isNullOrEmpty())
    }
    LaunchedEffect(attachment, ctx.vaultImagesDir, ctx.attachmentReloadGeneration) {
        if (verifiedPath != null || attachment.localPath.isNullOrEmpty()) {
            checking = false
            return@LaunchedEffect
        }
        verifiedPath = ctx.integrityCache.verifyAsync(attachment, ctx.vaultImagesDir)
        checking = false
    }

    val activePath = verifiedPath
    val imagesDir = ctx.vaultImagesDir
    when {
        checking -> {
            Box(
                modifier =
                    Modifier
                        .then(if (maxWidthDp != null) Modifier.widthIn(max = maxWidthDp) else Modifier)
                        .fillMaxWidth()
                        .height(PLACEHOLDER_IMAGE_HEIGHT)
                        .clip(RoundedCornerShape(Tokens.Radius.card))
                        .background(Tokens.Canvas.surface.color)
            )
        }

        activePath != null && imagesDir != null -> {
            LocalDecodedImage(
                file = File(imagesDir, activePath),
                label = label,
                maxWidthDp = maxWidthDp,
                maxPx = maxPx,
                reloadGeneration = ctx.attachmentReloadGeneration
            )
        }

        else -> {
            WaitingAttachmentCard(
                attachmentId = attachment.attachmentId,
                icon = MemryIcons.photo,
                label = label,
                detail = stringResource(R.string.notes_attachment_not_downloaded),
                ctx = ctx
            )
        }
    }
}

@Composable
private fun LocalDecodedImage(file: File, label: String, maxWidthDp: Dp?, maxPx: Int, reloadGeneration: Int) {
    val cacheKey = remember(file.path, maxPx, reloadGeneration) { "local:${file.path}@$maxPx#$reloadGeneration" }
    var bitmap by remember(cacheKey) { mutableStateOf<Bitmap?>(BitmapMemoryCache.get(cacheKey)) }
    var failed by remember(cacheKey) { mutableStateOf(false) }

    LaunchedEffect(cacheKey) {
        if (bitmap != null) return@LaunchedEffect
        val decoded = BitmapDecoding.decodeFile(file, maxPx, maxPx)
        if (decoded != null) {
            BitmapMemoryCache.put(cacheKey, decoded)
            bitmap = decoded
        } else {
            failed = true
        }
    }

    val loaded = bitmap
    when {
        loaded != null -> {
            Image(
                bitmap = loaded.asImageBitmap(),
                contentDescription = label,
                contentScale = ContentScale.FillWidth,
                modifier =
                    Modifier
                        .then(if (maxWidthDp != null) Modifier.widthIn(max = maxWidthDp) else Modifier)
                        .fillMaxWidth()
                        .clip(RoundedCornerShape(Tokens.Radius.card))
            )
        }

        failed -> {
            AttachmentCard(
                icon = MemryIcons.warning,
                label = label,
                detail = stringResource(R.string.notes_attachment_decode_failed)
            )
        }

        else -> {
            Box(
                modifier =
                    Modifier
                        .then(if (maxWidthDp != null) Modifier.widthIn(max = maxWidthDp) else Modifier)
                        .fillMaxWidth()
                        .height(PLACEHOLDER_IMAGE_HEIGHT)
                        .clip(RoundedCornerShape(Tokens.Radius.card))
                        .background(Tokens.Canvas.surface.color)
            )
        }
    }
}
