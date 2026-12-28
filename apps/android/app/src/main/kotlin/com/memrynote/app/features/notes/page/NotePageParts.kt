package com.memrynote.app.features.notes.page

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import com.memrynote.app.R
import com.memrynote.app.core.UserFacingError
import com.memrynote.app.design.EmptyState
import com.memrynote.app.design.ErrorNotice
import com.memrynote.app.design.MemryButton
import com.memrynote.app.design.MemryButtonKind
import com.memrynote.app.design.MemryIcons
import com.memrynote.app.design.StoredIcon
import com.memrynote.app.design.StoredIconKind
import com.memrynote.app.design.Tokens
import com.memrynote.app.design.blockSurface
import com.memrynote.core.NoteSummary
import java.time.Instant
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.time.format.FormatStyle
import java.util.Locale

private val HEADER_BADGE_SIZE = 36.dp
private val HEADER_BADGE_RADIUS = 10.dp
private val FETCH_SPINNER_SIZE = 18.dp
private val FETCH_SPINNER_STROKE = 2.dp

object NoteHeaderDates {
    fun formatInstant(
        epochMs: Long?,
        zoneId: ZoneId = ZoneId.systemDefault(),
        locale: Locale = Locale.getDefault()
    ): String? {
        if (epochMs == null) return null
        val formatter =
            DateTimeFormatter.ofLocalizedDateTime(FormatStyle.MEDIUM, FormatStyle.SHORT).withLocale(locale)
        return Instant.ofEpochMilli(epochMs).atZone(zoneId).format(formatter)
    }

    @Suppress("LongParameterList")
    fun metadataLine(
        createdAt: Long?,
        modifiedAt: Long?,
        createdFormat: (String) -> String,
        editedFormat: (String) -> String,
        zoneId: ZoneId = ZoneId.systemDefault(),
        locale: Locale = Locale.getDefault()
    ): String? {
        val parts = ArrayList<String>(2)
        formatInstant(createdAt, zoneId, locale)?.let { parts.add(createdFormat(it)) }
        formatInstant(modifiedAt, zoneId, locale)?.let { parts.add(editedFormat(it)) }
        return if (parts.isEmpty()) null else parts.joinToString(separator = " \u00B7 ")
    }
}

@Composable
fun NoteHeader(summary: NoteSummary, modifier: Modifier = Modifier) {
    val context = LocalContext.current
    val hasTitle = summary.title.isNotEmpty()
    val displayTitle = if (hasTitle) summary.title else stringResource(R.string.notes_untitled)
    val createdTpl = stringResource(R.string.notes_header_created, "%s")
    val editedTpl = stringResource(R.string.notes_header_edited, "%s")
    val datesLine =
        NoteHeaderDates.metadataLine(
            createdAt = summary.createdAt,
            modifiedAt = summary.modifiedAt,
            createdFormat = { createdTpl.replace("%s", it) },
            editedFormat = { editedTpl.replace("%s", it) }
        )

    Column(
        modifier = modifier.fillMaxWidth().testTag("note.header"),
        verticalArrangement = Arrangement.spacedBy(Tokens.Space.small)
    ) {
        val iconValue = summary.emoji
        if (!iconValue.isNullOrEmpty() && StoredIconKind.parse(iconValue, context).isRenderable) {
            StoredIcon(
                value = iconValue,
                badge = true,
                iconColor = summary.iconColor,
                badgeSize = HEADER_BADGE_SIZE,
                cornerRadius = HEADER_BADGE_RADIUS
            )
        }
        Text(
            text = displayTitle,
            style = Tokens.Typography.screenTitle.style,
            color = if (hasTitle) Tokens.Text.primary.color else Tokens.Text.secondary.color,
            modifier = Modifier.semantics { heading() }.testTag("note.title")
        )
        if (datesLine != null) {
            Text(
                text = datesLine,
                style = Tokens.Typography.caption.style,
                color = Tokens.Text.tertiary.color,
                modifier = Modifier.testTag("note.dates")
            )
        }
    }
}

@Composable
fun NoteBodyView(preview: NoteBodyPreview, fetch: BodyFetch, onDownload: (() -> Unit)?, modifier: Modifier = Modifier) {
    Column(
        modifier = modifier.fillMaxWidth(),
        verticalArrangement = Arrangement.spacedBy(Tokens.Space.medium)
    ) {
        when (preview) {
            is NoteBodyPreview.Text -> {
                NoteTextPreview(text = preview.text)
                NoteFetchState(fetch = fetch, onDownload = onDownload)
            }

            NoteBodyPreview.NotPulled -> {
                if (fetch == BodyFetch.Fetching) {
                    NoteFetchState(fetch = fetch, onDownload = onDownload)
                } else {
                    EmptyState(
                        icon = MemryIcons.cloudDownload,
                        title = stringResource(R.string.notes_body_not_pulled_title),
                        body = stringResource(R.string.notes_body_not_pulled_body),
                        modifier = Modifier.testTag("note.notPulled")
                    )
                    NoteFetchState(fetch = fetch, onDownload = onDownload)
                }
            }

            NoteBodyPreview.Empty -> {
                EmptyState(
                    icon = MemryIcons.notes,
                    title = stringResource(R.string.notes_body_empty_title),
                    body = stringResource(R.string.notes_body_empty_body),
                    modifier = Modifier.testTag("note.emptyBody")
                )
            }
        }
    }
}

object NoteTextPreviewLimits {
    const val LIMIT: Int = 10_000

    fun shown(text: String): String = if (text.length > LIMIT) text.substring(0, LIMIT) else text
}

@Composable
fun NoteTextPreview(text: String, modifier: Modifier = Modifier) {
    val shown = NoteTextPreviewLimits.shown(text)
    val baseCaption = stringResource(R.string.notes_text_preview_caption)
    val caption =
        if (shown.length < text.length) {
            stringResource(
                R.string.notes_text_preview_caption_shortened,
                baseCaption,
                stringResource(R.string.notes_text_preview_shortened)
            )
        } else {
            baseCaption
        }

    Column(
        modifier =
            modifier
                .fillMaxWidth()
                .blockSurface()
                .padding(Tokens.Space.inset)
                .testTag("note.textPreview"),
        verticalArrangement = Arrangement.spacedBy(Tokens.Space.medium)
    ) {
        SelectionContainer {
            Text(
                text = shown,
                style = Tokens.Typography.body.style,
                color = Tokens.Text.primary.color
            )
        }
        Text(
            text = caption,
            style = Tokens.Typography.supporting.style,
            color = Tokens.Text.secondary.color
        )
    }
}

@Composable
fun NoteMissingNotice(modifier: Modifier = Modifier) {
    EmptyState(
        icon = MemryIcons.notes,
        title = stringResource(R.string.notes_missing_title),
        body = stringResource(R.string.notes_missing_body),
        modifier = modifier.testTag("note.missing")
    )
}

@Composable
fun NoteFetchState(fetch: BodyFetch, onDownload: (() -> Unit)?, modifier: Modifier = Modifier) {
    Column(
        modifier = modifier.fillMaxWidth(),
        verticalArrangement = Arrangement.spacedBy(Tokens.Space.small)
    ) {
        when (fetch) {
            BodyFetch.Idle ->
                if (onDownload != null) {
                    FetchActionButton(
                        label = stringResource(R.string.notes_body_download_button),
                        tag = "note.downloadBody",
                        onClick = onDownload
                    )
                }

            BodyFetch.Fetching -> FetchProgressRow()

            BodyFetch.Incomplete -> {
                Text(
                    text = stringResource(R.string.notes_body_incomplete),
                    style = Tokens.Typography.supporting.style,
                    color = Tokens.Text.secondary.color,
                    modifier = Modifier.testTag("note.incompleteBody")
                )
                if (onDownload != null) {
                    FetchActionButton(
                        label = stringResource(R.string.notes_body_try_rest),
                        tag = "note.tryRestBody",
                        onClick = onDownload
                    )
                }
            }

            is BodyFetch.Failed -> {
                ErrorNotice(error = fetch.error, code = null, modifier = Modifier.testTag("note.fetchFailed"))
                if (fetch.error.recourse == UserFacingError.Recourse.RETRY && onDownload != null) {
                    FetchActionButton(
                        label = stringResource(R.string.notes_try_again),
                        tag = "note.retryFetchBody",
                        onClick = onDownload
                    )
                }
            }
        }
    }
}

@Composable
private fun FetchActionButton(label: String, tag: String, onClick: () -> Unit) {
    MemryButton(
        kind = MemryButtonKind.SECONDARY,
        onClick = onClick,
        modifier = Modifier.testTag(tag)
    ) {
        Text(text = label)
    }
}

@Composable
private fun FetchProgressRow() {
    Row(
        modifier = Modifier.testTag("note.downloadingBody"),
        horizontalArrangement = Arrangement.spacedBy(Tokens.Space.small),
        verticalAlignment = Alignment.CenterVertically
    ) {
        CircularProgressIndicator(
            modifier = Modifier.size(FETCH_SPINNER_SIZE),
            strokeWidth = FETCH_SPINNER_STROKE,
            color = Tokens.Text.secondary.color
        )
        Text(
            text = stringResource(R.string.notes_body_downloading),
            style = Tokens.Typography.supporting.style,
            color = Tokens.Text.secondary.color
        )
    }
}
