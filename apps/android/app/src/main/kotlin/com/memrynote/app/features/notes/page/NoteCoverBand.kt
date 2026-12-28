package com.memrynote.app.features.notes.page

import android.graphics.Bitmap
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.clipToBounds
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.IntOffset
import androidx.compose.ui.unit.IntSize
import androidx.compose.ui.unit.dp
import com.memrynote.app.R
import com.memrynote.app.core.ErrorMapping
import com.memrynote.app.design.BitmapDecoding
import com.memrynote.app.design.BitmapMemoryCache
import com.memrynote.app.design.RemoteImage
import com.memrynote.app.design.Tokens
import com.memrynote.app.features.notes.NotesReading
import com.memrynote.app.features.notes.blocks.AttachmentIntegrityCache
import com.memrynote.app.features.sync.VaultFilling
import com.memrynote.core.Reachable
import java.io.File
import kotlin.math.max
import kotlin.math.roundToInt

private const val CREDIT_SCRIM_ALPHA = 0.82f
private const val PERCENT_MAX = 100f
private const val CENTER_FOCUS = 50

@Suppress("LongParameterList")
@Composable
fun NoteCoverBand(
    cover: NoteCoverValue,
    noteId: String,
    reader: NotesReading,
    filler: VaultFilling?,
    reachability: (() -> Reachable)?,
    imagesDir: File?,
    syncPasses: Int,
    modifier: Modifier = Modifier,
    topBleed: Dp = 0.dp,
    heightOverride: Dp? = null,
    integrityCache: AttachmentIntegrityCache = AttachmentIntegrityCache.shared,
    mapping: ErrorMapping? = null,
    openUrl: ((String) -> Unit)? = null,
    onToneChanged: ((NoteCoverToneSample?) -> Unit)? = null
) {
    val seedWash = remember(noteId) { NoteCoverWash.forSeed(noteId) }
    var picture by remember(cover.ref, noteId) { mutableStateOf<NoteCoverPicture>(NoteCoverPicture.Pending) }
    var pictureTone by remember(cover.ref, noteId) { mutableStateOf<NoteCoverTone?>(null) }

    CoverPictureLoadEffects(
        cover = cover,
        noteId = noteId,
        reader = reader,
        filler = filler,
        reachability = reachability,
        imagesDir = imagesDir,
        syncPasses = syncPasses,
        integrityCache = integrityCache,
        mapping = mapping,
        picture = picture,
        onPictureChanged = { picture = it },
        onClearTone = { pictureTone = null }
    )

    val toneSample =
        remember(cover.kind, picture, pictureTone, cover.focus, seedWash, onToneChanged != null) {
            if (onToneChanged ==
                null
            ) {
                null
            } else {
                computeCoverToneSample(cover.kind, picture, pictureTone, cover.focus, seedWash)
            }
        }
    LaunchedEffect(toneSample) { onToneChanged?.invoke(toneSample) }

    val ownHeight = if (topBleed > 0.dp) Tokens.Size.coverHeight / 2 else Tokens.Size.coverHeight
    val bandHeight = heightOverride ?: (ownHeight + topBleed)
    val a11yLabel = coverAccessibilityLabel(cover.kind, picture)

    Box(
        modifier =
            modifier
                .fillMaxWidth()
                .height(bandHeight)
                .clipToBounds()
                .testTag("note.cover")
                .semantics(mergeDescendants = true) { contentDescription = a11yLabel }
    ) {
        CoverPictureLayer(cover.kind, picture, cover.focus, seedWash, onToneChanged != null) { pictureTone = it }
        if (heightOverride == null) {
            CoverCreditChip(cover = cover, openUrl = openUrl, modifier = Modifier.align(Alignment.BottomStart))
        }
    }
}

@Suppress("LongParameterList")
@Composable
private fun CoverPictureLoadEffects(
    cover: NoteCoverValue,
    noteId: String,
    reader: NotesReading,
    filler: VaultFilling?,
    reachability: (() -> Reachable)?,
    imagesDir: File?,
    syncPasses: Int,
    integrityCache: AttachmentIntegrityCache,
    mapping: ErrorMapping?,
    picture: NoteCoverPicture,
    onPictureChanged: (NoteCoverPicture) -> Unit,
    onClearTone: () -> Unit
) {
    var provisional by remember(cover.ref, noteId) { mutableStateOf<NoteCoverBinding?>(null) }
    var generation by remember(cover.ref, noteId) { mutableIntStateOf(0) }
    var reloadKey by remember(cover.ref, noteId) { mutableIntStateOf(0) }
    var keptOnReload by remember(cover.ref, noteId) { mutableStateOf<NoteCoverPicture?>(null) }

    LaunchedEffect(cover.ref, noteId, reloadKey) {
        val currentGen = generation + 1
        generation = currentGen
        val resolved =
            NoteCoverLoader.loadPicture(
                cover,
                noteId,
                reader,
                filler,
                reachability,
                imagesDir,
                integrityCache,
                mapping,
                keptOnReload,
                provisional
            )
        if (currentGen == generation) {
            onPictureChanged(resolved.picture)
            provisional = resolved.provisional
            if (resolved.clearTone) onClearTone()
        }
    }

    LaunchedEffect(syncPasses) {
        if (syncPasses <= 0) return@LaunchedEffect
        val shouldReload = NoteCoverSource.reloadsAfterPass(picture, provisional, cover.ref, noteId, reader, mapping)
        if (shouldReload) {
            keptOnReload = picture
            if (picture is NoteCoverPicture.Waiting || picture is NoteCoverPicture.Unbound) {
                onPictureChanged(NoteCoverPicture.Pending)
            }
            reloadKey += 1
        }
    }
}

private fun computeCoverToneSample(
    kind: NoteCoverValue.Kind,
    picture: NoteCoverPicture,
    pictureTone: NoteCoverTone?,
    focus: Int,
    seedWash: NoteCoverWash
): NoteCoverToneSample? {
    val seed = NoteCoverToneSample(NoteCoverTone.fromWash(seedWash), 0)
    return when (kind) {
        is NoteCoverValue.Kind.Wash -> NoteCoverToneSample(NoteCoverTone.fromWash(kind.wash), 0)

        is NoteCoverValue.Kind.Image ->
            when (picture) {
                is NoteCoverPicture.Local -> pictureTone?.let { NoteCoverToneSample(it, focus) }

                is NoteCoverPicture.Remote -> pictureTone?.let { NoteCoverToneSample(it, CENTER_FOCUS) } ?: seed

                NoteCoverPicture.Pending,
                NoteCoverPicture.Waiting,
                NoteCoverPicture.Missing,
                NoteCoverPicture.Unbound -> seed
            }
    }
}

@Suppress("LongParameterList")
@Composable
private fun CoverPictureLayer(
    kind: NoteCoverValue.Kind,
    picture: NoteCoverPicture,
    focus: Int,
    seedWash: NoteCoverWash,
    sampleTone: Boolean,
    onSampledTone: (NoteCoverTone?) -> Unit
) {
    when (kind) {
        is NoteCoverValue.Kind.Wash -> CoverWashFill(kind.wash)

        is NoteCoverValue.Kind.Image ->
            when (picture) {
                is NoteCoverPicture.Local -> {
                    LocalCoverImage(
                        file = picture.file,
                        focus = focus,
                        fallbackWash = seedWash,
                        sampleTone = sampleTone,
                        onSampledTone = onSampledTone
                    )
                }

                is NoteCoverPicture.Remote -> {
                    RemoteCoverImage(
                        url = picture.url,
                        seedWash = seedWash,
                        sampleTone = sampleTone,
                        onSampledTone = onSampledTone
                    )
                }

                NoteCoverPicture.Pending,
                NoteCoverPicture.Waiting,
                NoteCoverPicture.Missing,
                NoteCoverPicture.Unbound -> CoverWashFill(seedWash)
            }
    }
}

@Composable
private fun RemoteCoverImage(
    url: String,
    seedWash: NoteCoverWash,
    sampleTone: Boolean,
    onSampledTone: (NoteCoverTone?) -> Unit
) {
    var remoteBitmap by remember(url) { mutableStateOf<Bitmap?>(null) }
    LaunchedEffect(remoteBitmap, sampleTone) {
        val bmp = remoteBitmap
        if (bmp != null && sampleTone) {
            onSampledTone(NoteCoverTone.fromBitmap(bmp, useBitmapSize = true))
        }
    }
    RemoteImage(
        url = url,
        contentDescription = null,
        contentScale = ContentScale.Crop,
        modifier = Modifier.fillMaxSize(),
        onBitmapLoaded = { remoteBitmap = it },
        placeholder = { CoverWashFill(seedWash) }
    )
}

@Composable
private fun CoverCreditChip(cover: NoteCoverValue, openUrl: ((String) -> Unit)?, modifier: Modifier = Modifier) {
    val creditUrl = cover.creditUrl ?: return
    val unsplashTpl = stringResource(R.string.notes_cover_credit_unsplash, "%s")
    val otherTpl = stringResource(R.string.notes_cover_credit_other, "%s")
    val creditText =
        cover.creditLine(
            unsplashFormat = { name -> unsplashTpl.replace("%s", name) },
            otherFormat = { name -> otherTpl.replace("%s", name) }
        ) ?: return
    Text(
        text = creditText,
        style = Tokens.Typography.caption.style,
        color = Tokens.Text.secondary.color,
        modifier =
            modifier
                .padding(Tokens.Space.small)
                .clip(RoundedCornerShape(Tokens.Radius.small))
                .background(Tokens.Canvas.surface.color.copy(alpha = CREDIT_SCRIM_ALPHA))
                .then(
                    if (openUrl != null) {
                        Modifier.clickable(role = Role.Button) { openUrl(creditUrl) }
                    } else {
                        Modifier
                    }
                )
                .padding(horizontal = Tokens.Space.small, vertical = Tokens.Space.tight)
    )
}

@Composable
private fun coverAccessibilityLabel(kind: NoteCoverValue.Kind, picture: NoteCoverPicture): String = when (kind) {
    is NoteCoverValue.Kind.Wash -> stringResource(R.string.notes_cover_a11y_wash, stringResource(kind.wash.nameRes))

    is NoteCoverValue.Kind.Image ->
        when (picture) {
            NoteCoverPicture.Waiting -> stringResource(R.string.notes_cover_a11y_downloading)

            NoteCoverPicture.Missing, NoteCoverPicture.Unbound -> stringResource(R.string.notes_cover_a11y_missing)

            NoteCoverPicture.Pending, is NoteCoverPicture.Local, is NoteCoverPicture.Remote ->
                stringResource(R.string.notes_cover_a11y_image)
        }
}

@Composable
private fun CoverWashFill(wash: NoteCoverWash) {
    val stops = wash.stops
    Box(
        modifier =
            Modifier
                .fillMaxSize()
                .background(
                    brush =
                        Brush.linearGradient(
                            colors = listOf(stops.fromColor, stops.toColor),
                            start = Offset.Zero,
                            end = Offset.Infinite
                        )
                )
    )
}

@Composable
private fun LocalCoverImage(
    file: File,
    focus: Int,
    fallbackWash: NoteCoverWash,
    sampleTone: Boolean,
    onSampledTone: (NoteCoverTone?) -> Unit
) {
    BoxWithConstraints(modifier = Modifier.fillMaxSize()) {
        val density = LocalDensity.current
        val widthPx = with(density) { maxWidth.roundToPx().coerceAtLeast(1) }
        val heightPx = with(density) { maxHeight.roundToPx().coerceAtLeast(1) }
        val maxDim = max(widthPx, heightPx).coerceAtLeast(1)
        val cacheKey = remember(file.path, maxDim) { "cover:${file.path}@$maxDim" }
        var bitmap by remember(cacheKey) { mutableStateOf<Bitmap?>(BitmapMemoryCache.get(cacheKey)) }

        LaunchedEffect(cacheKey, sampleTone) {
            val loaded =
                bitmap ?: BitmapDecoding.decodeFile(file, maxDim, maxDim)?.also {
                    BitmapMemoryCache.put(cacheKey, it)
                    bitmap = it
                }
            if (loaded != null && sampleTone) {
                onSampledTone(NoteCoverTone.fromBitmap(loaded, useBitmapSize = true))
            }
        }

        val decoded = bitmap
        if (decoded == null) {
            CoverWashFill(fallbackWash)
        } else {
            val imageBitmap = remember(decoded) { decoded.asImageBitmap() }
            Canvas(modifier = Modifier.fillMaxSize()) {
                val imgW = imageBitmap.width.toFloat().coerceAtLeast(1f)
                val imgH = imageBitmap.height.toFloat().coerceAtLeast(1f)
                val scale = max(size.width / imgW, size.height / imgH)
                val drawW = (imgW * scale).roundToInt().coerceAtLeast(1)
                val drawH = (imgH * scale).roundToInt().coerceAtLeast(1)
                val offsetX = ((size.width - drawW) / 2f).roundToInt()
                val offsetY = ((size.height - drawH) * (focus / PERCENT_MAX)).roundToInt()
                drawImage(
                    image = imageBitmap,
                    dstOffset = IntOffset(offsetX, offsetY),
                    dstSize = IntSize(drawW, drawH)
                )
            }
        }
    }
}
