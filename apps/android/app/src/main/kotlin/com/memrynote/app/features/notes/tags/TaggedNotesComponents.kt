package com.memrynote.app.features.notes.tags

import androidx.compose.foundation.ExperimentalFoundationApi
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.pluralStringResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import com.memrynote.app.R
import com.memrynote.app.design.Chip
import com.memrynote.app.design.EmptyState
import com.memrynote.app.design.ErrorNotice
import com.memrynote.app.design.LocalAccentPalette
import com.memrynote.app.design.LocalMemryDark
import com.memrynote.app.design.MemryIcons
import com.memrynote.app.design.Tokens
import com.memrynote.app.features.folders.FolderNoteGroup
import com.memrynote.app.features.folders.FolderNoteGrouping
import com.memrynote.app.features.notes.BrowseRow
import com.memrynote.app.features.notes.BrowseRowItem
import com.memrynote.app.features.notes.BrowseSort
import com.memrynote.app.features.notes.NoteRowStyle
import com.memrynote.app.features.notes.NotesBrowseStore
import com.memrynote.core.NoteSummary

private val FAB_BOTTOM_CLEARANCE = 88.dp

@OptIn(ExperimentalFoundationApi::class)
@Suppress("LongParameterList", "LongMethod")
@Composable
internal fun TaggedNotesBody(
    phase: TaggedNotesPhase,
    currentTag: String,
    tagColor: Color,
    sort: BrowseSort,
    grouping: FolderNoteGrouping,
    rowStyle: NoteRowStyle,
    detailsRevision: Int,
    browse: NotesBrowseStore,
    onOpenNote: (String) -> Unit,
    onNoteLongPress: (NoteSummary) -> Unit,
    onNoteSwipeDelete: (NoteSummary) -> Unit,
    modifier: Modifier = Modifier
) {
    val canWrite = browse.writer != null
    val isDark = LocalMemryDark.current
    val accent = LocalAccentPalette.current
    when (phase) {
        TaggedNotesPhase.Loading -> {
            Box(modifier = modifier, contentAlignment = Alignment.Center) {
                Column(
                    horizontalAlignment = Alignment.CenterHorizontally,
                    verticalArrangement = Arrangement.spacedBy(Tokens.Space.small)
                ) {
                    CircularProgressIndicator(color = Tokens.Text.secondary.color)
                    Text(
                        text = stringResource(R.string.tags_loading),
                        style = Tokens.Typography.supporting.style,
                        color = Tokens.Text.secondary.color
                    )
                }
            }
        }

        is TaggedNotesPhase.Failed -> {
            Column(
                modifier = modifier.padding(horizontal = Tokens.Space.screenInline, vertical = Tokens.Space.inset)
            ) {
                ErrorNotice(error = phase.error, code = null)
            }
        }

        is TaggedNotesPhase.Ready -> {
            if (phase.notes.isEmpty()) {
                Box(modifier = modifier, contentAlignment = Alignment.TopCenter) {
                    EmptyState(
                        icon = MemryIcons.tag,
                        title = stringResource(R.string.tags_no_notes_title),
                        body = stringResource(R.string.tags_no_notes_body, currentTag)
                    )
                }
            } else {
                LazyColumn(
                    modifier = modifier.testTag("tag.notesList"),
                    contentPadding = PaddingValues(bottom = FAB_BOTTOM_CLEARANCE)
                ) {
                    item(key = "tag.header", contentType = "tag_header") {
                        Row(
                            modifier =
                                Modifier
                                    .fillMaxWidth()
                                    .padding(horizontal = Tokens.Space.inset, vertical = Tokens.Space.small)
                                    .semantics(mergeDescendants = true) {},
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(Tokens.Space.small)
                        ) {
                            Chip(text = currentTag, color = tagColor, symbol = "#")
                            Text(
                                text =
                                    pluralStringResource(R.plurals.tags_note_count, phase.notes.size, phase.notes.size),
                                style = Tokens.Typography.caption.style,
                                color = Tokens.Text.secondary.color
                            )
                        }
                    }
                    when (grouping) {
                        FolderNoteGrouping.NONE -> {
                            val sorted = sort.sorted(phase.notes)
                            items(items = sorted, key = { "note:${it.id}" }, contentType = { "note" }) { note ->
                                val detail =
                                    if (rowStyle == NoteRowStyle.DETAILED) {
                                        remember(note.id, detailsRevision, isDark, accent) {
                                            browse.detail(note.id, isDark, accent)
                                        }
                                    } else {
                                        null
                                    }
                                BrowseRowItem(
                                    row = BrowseRow.note(note),
                                    rowStyle = rowStyle,
                                    detail = detail,
                                    selectedFolder = null,
                                    canWrite = canWrite,
                                    onToggleFolder = {},
                                    onOpenFolder = null,
                                    onOpenNote = onOpenNote,
                                    onFolderLongPress = null,
                                    onNoteLongPress = onNoteLongPress,
                                    onNoteSwipeDelete = onNoteSwipeDelete
                                )
                            }
                        }

                        FolderNoteGrouping.DATE -> {
                            val groups = FolderNoteGroup.group(phase.notes, sort = sort)
                            for (group in groups) {
                                stickyHeader(key = "bucket:${group.bucket.name}", contentType = "bucket_header") {
                                    Text(
                                        text = stringResource(group.bucket.titleRes),
                                        style = Tokens.Typography.caption.style.copy(fontWeight = FontWeight.SemiBold),
                                        color = Tokens.Text.secondary.color,
                                        modifier =
                                            Modifier
                                                .fillMaxWidth()
                                                .background(Tokens.Canvas.background.color)
                                                .padding(horizontal = Tokens.Space.inset, vertical = Tokens.Space.small)
                                                .semantics { heading() }
                                    )
                                }
                                items(
                                    items = group.notes,
                                    key = { "note:${it.id}" },
                                    contentType = { "note" }
                                ) { note ->
                                    val detail =
                                        if (rowStyle == NoteRowStyle.DETAILED) {
                                            remember(note.id, detailsRevision, isDark, accent) {
                                                browse.detail(note.id, isDark, accent)
                                            }
                                        } else {
                                            null
                                        }
                                    BrowseRowItem(
                                        row = BrowseRow.note(note),
                                        rowStyle = rowStyle,
                                        detail = detail,
                                        selectedFolder = null,
                                        canWrite = canWrite,
                                        onToggleFolder = {},
                                        onOpenFolder = null,
                                        onOpenNote = onOpenNote,
                                        onFolderLongPress = null,
                                        onNoteLongPress = onNoteLongPress,
                                        onNoteSwipeDelete = onNoteSwipeDelete
                                    )
                                }
                            }
                        }
                    }
                }
            }
        }
    }
}
