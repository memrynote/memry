package com.memrynote.app.features.notes.blocks

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.aspectRatio
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.Icon
import androidx.compose.material3.OutlinedCard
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
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.role
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.memrynote.app.R
import com.memrynote.app.core.links.LinkPage
import com.memrynote.app.core.links.LinkPageCache
import com.memrynote.app.design.LocalWebFetch
import com.memrynote.app.design.MemryIcons
import com.memrynote.app.design.RemoteImage
import com.memrynote.app.design.Tokens
import java.net.URI
import java.net.URISyntaxException
import java.util.Locale

private const val YOUTUBE_ASPECT = 16f / 9f
private const val YOUTUBE_ID_LENGTH = 11
private val YOUTUBE_BADGE_SIZE = 52.dp
private val YOUTUBE_PLAY_SIZE = 28.dp
private val BOOKMARK_IMAGE_WIDTH = 96.dp
private val BOOKMARK_IMAGE_HEIGHT = 72.dp
private val BOOKMARK_GLOBE_SIZE = 14.dp

object YouTubeLink {
    fun videoId(address: String): String? {
        val uri =
            try {
                URI(address.trim())
            } catch (_: URISyntaxException) {
                null
            }
        val host = uri?.host?.lowercase(Locale.ROOT)
        val path = uri?.rawPath.orEmpty()
        val segments = path.split('/').filter { it.isNotEmpty() }
        val candidate =
            when {
                host == "youtu.be" -> segments.firstOrNull()

                host == "youtube.com" || host?.endsWith(".youtube.com") == true ->
                    when {
                        path == "/watch" ->
                            uri.rawQuery?.split('&')?.firstOrNull { it.startsWith("v=") }?.removePrefix("v=")

                        segments.size >= 2 && (segments[0] == "embed" || segments[0] == "shorts") -> segments[1]

                        else -> null
                    }

                else -> null
            }
        return validId(candidate)
    }

    private fun validId(candidate: String?): String? {
        if (candidate == null || candidate.length != YOUTUBE_ID_LENGTH) return null
        val ok = candidate.all { ch -> ch in 'A'..'Z' || ch in 'a'..'z' || ch in '0'..'9' || ch == '_' || ch == '-' }
        return if (ok) candidate else null
    }
}

@Composable
fun YouTubeCard(
    videoUrl: String?,
    videoId: String?,
    title: String?,
    openUrl: (String) -> Unit,
    modifier: Modifier = Modifier
) {
    val cleanUrl = videoUrl?.takeIf { it.isNotEmpty() }
    val resolvedId = videoId?.takeIf { it.isNotEmpty() } ?: cleanUrl?.let(YouTubeLink::videoId)
    val thumbUrl = resolvedId?.let { "https://img.youtube.com/vi/$it/hqdefault.jpg" }
    val a11yLabel = title?.takeIf { it.isNotEmpty() } ?: stringResource(R.string.notes_youtube_video)

    Column(
        modifier = modifier.fillMaxWidth(),
        verticalArrangement = Arrangement.spacedBy(Tokens.Space.small)
    ) {
        YouTubeThumbnail(
            thumbUrl = thumbUrl,
            a11yLabel = a11yLabel,
            onClick = cleanUrl?.let { url -> { openUrl(url) } }
        )
        if (cleanUrl != null) {
            Text(
                text = cleanUrl,
                style = Tokens.Typography.caption.style,
                color = Tokens.Text.tint.color,
                maxLines = 1,
                overflow = TextOverflow.MiddleEllipsis
            )
        }
    }
}

@Composable
private fun YouTubeThumbnail(thumbUrl: String?, a11yLabel: String, onClick: (() -> Unit)?) {
    val shape = RoundedCornerShape(Tokens.Radius.card)
    val interactive =
        if (onClick != null) {
            Modifier
                .clickable(role = Role.Button, onClick = onClick)
                .semantics(mergeDescendants = true) {
                    contentDescription = a11yLabel
                    role = Role.Button
                }
        } else {
            Modifier
        }
    Box(
        modifier =
            Modifier
                .fillMaxWidth()
                .aspectRatio(YOUTUBE_ASPECT)
                .clip(shape)
                .background(Tokens.Canvas.surface.color)
                .then(interactive),
        contentAlignment = Alignment.Center
    ) {
        if (thumbUrl != null) {
            RemoteImage(
                url = thumbUrl,
                contentDescription = null,
                contentScale = ContentScale.Crop,
                modifier = Modifier.fillMaxSize(),
                placeholder = { Box(Modifier.fillMaxSize().background(Tokens.Canvas.surface.color)) }
            )
        }
        Box(
            modifier =
                Modifier
                    .size(YOUTUBE_BADGE_SIZE)
                    .clip(CircleShape)
                    .background(Tokens.Cover.youtubeBadgeFill),
            contentAlignment = Alignment.Center
        ) {
            Icon(
                imageVector = MemryIcons.playArrow,
                contentDescription = null,
                tint = Tokens.Cover.youtubeBadgeIcon,
                modifier = Modifier.size(YOUTUBE_PLAY_SIZE)
            )
        }
    }
}

@Suppress("LongParameterList")
@Composable
fun BookmarkCard(
    url: String?,
    title: String?,
    subtitle: String?,
    openUrl: (String) -> Unit,
    modifier: Modifier = Modifier,
    cache: LinkPageCache = LinkPageCache.shared
) {
    val cleanUrl = url?.takeIf { it.isNotEmpty() }
    val fetcher = LocalWebFetch.current
    var fetched by remember(cleanUrl) { mutableStateOf(cleanUrl?.let(cache::get)) }

    LaunchedEffect(cleanUrl, fetcher) {
        if (cleanUrl == null || fetched != null || fetcher == null) return@LaunchedEffect
        val head = fetcher.pageHead(cleanUrl) ?: return@LaunchedEffect
        val parsed = LinkPage.read(head.html, head.finalUrl) ?: return@LaunchedEffect
        cache.put(cleanUrl, parsed)
        fetched = parsed
    }

    val fallbackTitle = stringResource(R.string.notes_bookmark_fallback_title)
    val shownTitle = fetched?.title ?: title?.takeIf { it.isNotEmpty() } ?: cleanUrl ?: fallbackTitle
    val shownDescription = fetched?.description
    val shownSite = fetched?.siteName ?: subtitle?.takeIf { it.isNotEmpty() }
    val heroImage = fetched?.heroImage

    OutlinedCard(
        modifier =
            modifier
                .fillMaxWidth()
                .then(if (cleanUrl != null) Modifier.clickable(role = Role.Button) { openUrl(cleanUrl) } else Modifier),
        shape = RoundedCornerShape(Tokens.Radius.card),
        colors = CardDefaults.outlinedCardColors(containerColor = Tokens.Canvas.background.color),
        border = BorderStroke(Tokens.Size.hairline, Tokens.Line.border.color)
    ) {
        BookmarkCardBody(shownTitle, shownDescription, shownSite, heroImage)
    }
}

@Composable
private fun BookmarkCardBody(title: String, description: String?, site: String?, heroImage: String?) {
    Row(
        modifier = Modifier.fillMaxWidth().padding(Tokens.Space.inset),
        horizontalArrangement = Arrangement.spacedBy(Tokens.Space.medium),
        verticalAlignment = Alignment.CenterVertically
    ) {
        Column(
            modifier = Modifier.weight(1f),
            verticalArrangement = Arrangement.spacedBy(Tokens.Space.tight)
        ) {
            Text(
                text = title,
                style = Tokens.Typography.supporting.style.copy(fontWeight = FontWeight.Medium),
                color = Tokens.Text.primary.color,
                maxLines = 2,
                overflow = TextOverflow.Ellipsis
            )
            if (!description.isNullOrEmpty()) {
                Text(
                    text = description,
                    style = Tokens.Typography.caption.style,
                    color = Tokens.Text.secondary.color,
                    maxLines = 2,
                    overflow = TextOverflow.Ellipsis
                )
            }
            if (!site.isNullOrEmpty()) {
                BookmarkSiteRow(site = site)
            }
        }
        if (!heroImage.isNullOrEmpty()) {
            RemoteImage(
                url = heroImage,
                contentDescription = null,
                contentScale = ContentScale.Crop,
                modifier =
                    Modifier
                        .size(width = BOOKMARK_IMAGE_WIDTH, height = BOOKMARK_IMAGE_HEIGHT)
                        .clip(RoundedCornerShape(Tokens.Radius.small)),
                placeholder = { Box(Modifier.fillMaxSize().background(Tokens.Canvas.surface.color)) }
            )
        }
    }
}

@Composable
private fun BookmarkSiteRow(site: String) {
    Row(
        horizontalArrangement = Arrangement.spacedBy(Tokens.Space.tight),
        verticalAlignment = Alignment.CenterVertically
    ) {
        Icon(
            imageVector = MemryIcons.globe,
            contentDescription = null,
            tint = Tokens.Text.secondary.color,
            modifier = Modifier.size(BOOKMARK_GLOBE_SIZE)
        )
        Text(
            text = site,
            style = Tokens.Typography.caption.style,
            color = Tokens.Text.secondary.color,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis
        )
    }
}
