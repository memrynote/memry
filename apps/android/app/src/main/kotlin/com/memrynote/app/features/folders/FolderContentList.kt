package com.memrynote.app.features.folders

import androidx.compose.foundation.ExperimentalFoundationApi
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalLocale
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import com.memrynote.app.R
import com.memrynote.app.core.text.NameOrder
import com.memrynote.app.design.EmptyState
import com.memrynote.app.design.LocalAccentPalette
import com.memrynote.app.design.LocalMemryDark
import com.memrynote.app.design.MemryIcons
import com.memrynote.app.design.Tokens
import com.memrynote.app.features.notes.BrowseRow
import com.memrynote.app.features.notes.BrowseRowItem
import com.memrynote.app.features.notes.BrowseSort
import com.memrynote.app.features.notes.NoteRowStyle
import com.memrynote.app.features.notes.NotesBrowseStore
import com.memrynote.app.features.notes.browseRows
import com.memrynote.app.features.notes.sortedNotes
import com.memrynote.core.NoteSummary

private val FAB_BOTTOM_CLEARANCE = 88.dp

@OptIn(ExperimentalFoundationApi::class)
@Suppress("LongParameterList", "LongMethod")
@Composable
internal fun FolderNodeContent(
    node: FolderNode,
    sort: BrowseSort,
    grouping: FolderNoteGrouping,
    rowStyle: NoteRowStyle,
    detailsRevision: Int,
    expandedSet: Set<String>,
    selectedFolder: String?,
    canWrite: Boolean,
    store: NotesBrowseStore,
    onToggleFolder: (String) -> Unit,
    onOpenFolder: (String) -> Unit,
    onOpenNote: (String) -> Unit,
    onFolderLongPress: (String, String) -> Unit,
    onNoteLongPress: (NoteSummary) -> Unit,
    onNoteSwipeDelete: (NoteSummary) -> Unit,
    modifier: Modifier = Modifier
) {
    if (node.children.isEmpty() && node.notes.isEmpty()) {
        Box(modifier = modifier.testTag("folder.empty"), contentAlignment = Alignment.TopCenter) {
            EmptyState(
                icon = MemryIcons.inbox,
                title = stringResource(R.string.folders_empty_title),
                body = stringResource(R.string.folders_empty_body)
            )
        }
        return
    }
    val isDark = LocalMemryDark.current
    val accent = LocalAccentPalette.current
    val locale = LocalLocale.current.platformLocale
    val nameComparator = remember(locale) { NameOrder.finderFor(locale) }
    val childRows =
        remember(node, expandedSet, sort, nameComparator) {
            node.browseRows(expanded = expandedSet, sort = sort, nameComparator = nameComparator)
        }
    val directNotes =
        remember(node, sort, grouping, nameComparator) {
            if (grouping == FolderNoteGrouping.NONE) {
                node.sortedNotes(sort = sort, nameComparator = nameComparator)
            } else {
                emptyList()
            }
        }

    LazyColumn(
        modifier = modifier.testTag("folder.list"),
        contentPadding = PaddingValues(bottom = FAB_BOTTOM_CLEARANCE)
    ) {
        items(
            items = childRows,
            key = { it.id },
            contentType = { if (it.kind is BrowseRow.Kind.Folder) "folder" else "note" }
        ) { row ->
            val noteDetail =
                if (rowStyle == NoteRowStyle.DETAILED && row.kind is BrowseRow.Kind.Note) {
                    remember(row.kind.note.id, detailsRevision, isDark, accent) {
                        store.detail(row.kind.note.id, isDark, accent)
                    }
                } else {
                    null
                }
            BrowseRowItem(
                row = row,
                rowStyle = rowStyle,
                detail = noteDetail,
                selectedFolder = selectedFolder,
                canWrite = canWrite,
                onToggleFolder = onToggleFolder,
                onOpenFolder = onOpenFolder,
                onOpenNote = onOpenNote,
                onFolderLongPress = onFolderLongPress,
                onNoteLongPress = onNoteLongPress,
                onNoteSwipeDelete = onNoteSwipeDelete
            )
        }
        when (grouping) {
            FolderNoteGrouping.NONE -> {
                items(items = directNotes, key = { "note:${it.id}" }, contentType = { "note" }) { note ->
                    val detail =
                        if (rowStyle == NoteRowStyle.DETAILED) {
                            remember(note.id, detailsRevision, isDark, accent) { store.detail(note.id, isDark, accent) }
                        } else {
                            null
                        }
                    BrowseRowItem(
                        row = BrowseRow.note(note, depth = 0),
                        rowStyle = rowStyle,
                        detail = detail,
                        selectedFolder = null,
                        canWrite = canWrite,
                        onToggleFolder = onToggleFolder,
                        onOpenFolder = null,
                        onOpenNote = onOpenNote,
                        onFolderLongPress = null,
                        onNoteLongPress = onNoteLongPress,
                        onNoteSwipeDelete = onNoteSwipeDelete
                    )
                }
            }

            FolderNoteGrouping.DATE -> {
                val groups = FolderNoteGroup.group(node.notes, sort = sort)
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
                                    .testTag("folder.bucket.${group.bucket.name.lowercase()}")
                        )
                    }
                    items(items = group.notes, key = { "note:${it.id}" }, contentType = { "note" }) { note ->
                        val detail =
                            if (rowStyle == NoteRowStyle.DETAILED) {
                                remember(note.id, detailsRevision, isDark, accent) {
                                    store.detail(note.id, isDark, accent)
                                }
                            } else {
                                null
                            }
                        BrowseRowItem(
                            row = BrowseRow.note(note, depth = 0),
                            rowStyle = rowStyle,
                            detail = detail,
                            selectedFolder = null,
                            canWrite = canWrite,
                            onToggleFolder = onToggleFolder,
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
