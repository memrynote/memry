package com.memrynote.app.features.notes

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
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
import androidx.compose.ui.platform.LocalLocale
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.pluralStringResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import com.memrynote.app.R
import com.memrynote.app.app.rememberRestoredLazyListState
import com.memrynote.app.core.text.NameOrder
import com.memrynote.app.design.AccentColor
import com.memrynote.app.design.ErrorNotice
import com.memrynote.app.design.LocalAccentPalette
import com.memrynote.app.design.LocalMemryDark
import com.memrynote.app.design.MemryButton
import com.memrynote.app.design.MemryButtonKind
import com.memrynote.app.design.Tokens
import com.memrynote.app.features.folders.VaultOutline
import com.memrynote.core.BookmarkEntry
import com.memrynote.core.NoteSummary
import com.memrynote.core.TagSummary

private val FAB_BOTTOM_CLEARANCE = 88.dp

@Suppress("LongParameterList", "LongMethod")
@Composable
internal fun NotesRootBody(
    phase: BrowsePhase,
    outline: VaultOutline?,
    bookmarks: List<BookmarkEntry>,
    tags: List<TagSummary>,
    sort: BrowseSort,
    rowStyle: NoteRowStyle,
    detailsRevision: Int,
    collectionsCollapsed: Boolean,
    bookmarksCollapsed: Boolean,
    tagsCollapsed: Boolean,
    expandedSet: Set<String>,
    selectedFolder: String?,
    canWrite: Boolean,
    detailFor: (String, Boolean, AccentColor.Palette) -> NoteRowDetail?,
    onRetry: () -> Unit,
    onToggleCollections: () -> Unit,
    onToggleBookmarks: () -> Unit,
    onToggleTags: () -> Unit,
    onToggleFolder: (String) -> Unit,
    onOpenFolder: (String) -> Unit,
    onOpenNote: (String) -> Unit,
    onOpenTag: (String) -> Unit,
    onOpenTagList: () -> Unit,
    onOpenBookmarkList: () -> Unit,
    onOpenJournalDay: (String) -> Unit,
    onOpenTask: (String) -> Unit,
    onFolderLongPress: (String, String) -> Unit,
    onNoteLongPress: (NoteSummary) -> Unit,
    onNoteSwipeDelete: (NoteSummary) -> Unit,
    modifier: Modifier = Modifier
) {
    when (phase) {
        BrowsePhase.Loading -> {
            Box(modifier = modifier.testTag("notes.loading"), contentAlignment = Alignment.Center) {
                Column(
                    horizontalAlignment = Alignment.CenterHorizontally,
                    verticalArrangement = Arrangement.spacedBy(Tokens.Space.small)
                ) {
                    CircularProgressIndicator(color = Tokens.Text.secondary.color)
                    Text(
                        text = stringResource(R.string.notes_loading),
                        style = Tokens.Typography.supporting.style,
                        color = Tokens.Text.secondary.color
                    )
                }
            }
        }

        BrowsePhase.Empty -> {
            Box(modifier = modifier, contentAlignment = Alignment.TopCenter) {
                EmptyVaultNotice()
            }
        }

        is BrowsePhase.Unreadable -> {
            Column(
                modifier =
                    modifier
                        .padding(horizontal = Tokens.Space.screenInline, vertical = Tokens.Space.inset)
                        .testTag("notes.unreadable"),
                verticalArrangement = Arrangement.spacedBy(Tokens.Space.medium)
            ) {
                ErrorNotice(error = phase.error, code = null)
                MemryButton(
                    kind = MemryButtonKind.SECONDARY,
                    onClick = onRetry,
                    modifier = Modifier.testTag("notes.retry")
                ) {
                    Text(text = stringResource(R.string.notes_try_again))
                }
            }
        }

        is BrowsePhase.Ready -> {
            NotesOutlineList(
                outline = outline ?: phase.outline,
                bookmarks = bookmarks,
                tags = tags,
                sort = sort,
                rowStyle = rowStyle,
                detailsRevision = detailsRevision,
                collectionsCollapsed = collectionsCollapsed,
                bookmarksCollapsed = bookmarksCollapsed,
                tagsCollapsed = tagsCollapsed,
                expandedSet = expandedSet,
                selectedFolder = selectedFolder,
                canWrite = canWrite,
                detailFor = detailFor,
                onToggleCollections = onToggleCollections,
                onToggleBookmarks = onToggleBookmarks,
                onToggleTags = onToggleTags,
                onToggleFolder = onToggleFolder,
                onOpenFolder = onOpenFolder,
                onOpenNote = onOpenNote,
                onOpenTag = onOpenTag,
                onOpenTagList = onOpenTagList,
                onOpenBookmarkList = onOpenBookmarkList,
                onOpenJournalDay = onOpenJournalDay,
                onOpenTask = onOpenTask,
                onFolderLongPress = onFolderLongPress,
                onNoteLongPress = onNoteLongPress,
                onNoteSwipeDelete = onNoteSwipeDelete,
                modifier = modifier
            )
        }
    }
}

@Suppress("LongParameterList", "LongMethod", "CyclomaticComplexMethod")
@Composable
private fun NotesOutlineList(
    outline: VaultOutline,
    bookmarks: List<BookmarkEntry>,
    tags: List<TagSummary>,
    sort: BrowseSort,
    rowStyle: NoteRowStyle,
    detailsRevision: Int,
    collectionsCollapsed: Boolean,
    bookmarksCollapsed: Boolean,
    tagsCollapsed: Boolean,
    expandedSet: Set<String>,
    selectedFolder: String?,
    canWrite: Boolean,
    detailFor: (String, Boolean, AccentColor.Palette) -> NoteRowDetail?,
    onToggleCollections: () -> Unit,
    onToggleBookmarks: () -> Unit,
    onToggleTags: () -> Unit,
    onToggleFolder: (String) -> Unit,
    onOpenFolder: (String) -> Unit,
    onOpenNote: (String) -> Unit,
    onOpenTag: (String) -> Unit,
    onOpenTagList: () -> Unit,
    onOpenBookmarkList: () -> Unit,
    onOpenJournalDay: (String) -> Unit,
    onOpenTask: (String) -> Unit,
    onFolderLongPress: (String, String) -> Unit,
    onNoteLongPress: (NoteSummary) -> Unit,
    onNoteSwipeDelete: (NoteSummary) -> Unit,
    modifier: Modifier = Modifier
) {
    val listState = rememberRestoredLazyListState("notes.root")
    val isDark = LocalMemryDark.current
    val accent = LocalAccentPalette.current
    val locale = LocalLocale.current.platformLocale
    val nameComparator = remember(locale) { NameOrder.finderFor(locale) }
    val hasShortcuts = bookmarks.isNotEmpty() || tags.isNotEmpty()
    val treeRows =
        remember(outline, expandedSet, sort, nameComparator) {
            outline.browseRows(expanded = expandedSet, sort = sort, nameComparator = nameComparator)
        }
    val unplacedRows =
        remember(outline, sort, nameComparator) {
            outline.unplacedRows(sort = sort, nameComparator = nameComparator)
        }

    LazyColumn(
        state = listState,
        modifier = modifier.testTag("notes.list"),
        contentPadding = PaddingValues(bottom = FAB_BOTTOM_CLEARANCE)
    ) {
        if (hasShortcuts) {
            item(key = "header.collections", contentType = "section_header") {
                ShortcutsTitleRow(
                    title = stringResource(R.string.notes_section_collections),
                    isCollapsed = collectionsCollapsed,
                    onToggle = onToggleCollections,
                    tag = "notes.section.collections"
                )
            }
        }
        if (!hasShortcuts || !collectionsCollapsed) {
            items(
                items = treeRows,
                key = { it.id },
                contentType = { if (it.kind is BrowseRow.Kind.Folder) "folder" else "note" }
            ) { row ->
                val noteDetail =
                    if (rowStyle == NoteRowStyle.DETAILED && row.kind is BrowseRow.Kind.Note) {
                        remember(row.kind.note.id, detailsRevision, isDark, accent) {
                            detailFor(row.kind.note.id, isDark, accent)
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
            if (unplacedRows.isNotEmpty()) {
                item(key = "header.unplaced", contentType = "unplaced_header") {
                    Text(
                        text = stringResource(R.string.notes_unplaced_header),
                        style = Tokens.Typography.caption.style,
                        color = Tokens.Text.secondary.color,
                        modifier =
                            Modifier
                                .fillMaxWidth()
                                .padding(
                                    start = Tokens.Space.inset,
                                    end = Tokens.Space.inset,
                                    top = Tokens.Space.medium,
                                    bottom = Tokens.Space.tight
                                )
                                .semantics { heading() }
                    )
                }
                items(items = unplacedRows, key = { "unplaced:${it.id}" }, contentType = { "note" }) { row ->
                    val noteDetail =
                        if (rowStyle == NoteRowStyle.DETAILED && row.kind is BrowseRow.Kind.Note) {
                            remember(row.kind.note.id, detailsRevision, isDark, accent) {
                                detailFor(row.kind.note.id, isDark, accent)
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
                        onOpenFolder = null,
                        onOpenNote = onOpenNote,
                        onFolderLongPress = null,
                        onNoteLongPress = onNoteLongPress,
                        onNoteSwipeDelete = onNoteSwipeDelete
                    )
                }
                item(key = "footer.unplaced", contentType = "unplaced_footer") {
                    Text(
                        text = stringResource(R.string.notes_unplaced_footer),
                        style = Tokens.Typography.caption.style,
                        color = Tokens.Text.tertiary.color,
                        modifier =
                            Modifier
                                .fillMaxWidth()
                                .padding(horizontal = Tokens.Space.inset, vertical = Tokens.Space.tight)
                    )
                }
            }
        }
        if (bookmarks.isNotEmpty()) {
            item(key = "header.bookmarks", contentType = "section_header") {
                ShortcutsTitleRow(
                    title = stringResource(R.string.notes_section_bookmarks),
                    isCollapsed = bookmarksCollapsed,
                    onToggle = onToggleBookmarks,
                    tag = "notes.section.bookmarks"
                )
            }
            if (!bookmarksCollapsed) {
                items(
                    items = bookmarks.take(NotesShortcutsLimit.ROOT),
                    key = { "bookmark:${it.id}" },
                    contentType = { "bookmark" }
                ) { bookmark ->
                    BookmarkRow(
                        bookmark = bookmark,
                        onOpenNote = onOpenNote,
                        onOpenFolder = onOpenFolder,
                        onOpenTag = onOpenTag,
                        onOpenJournalDay = onOpenJournalDay,
                        onOpenTask = onOpenTask
                    )
                }
                if (bookmarks.size > NotesShortcutsLimit.ROOT) {
                    item(key = "showall.bookmarks", contentType = "show_all") {
                        ShowAllRow(
                            title =
                                pluralStringResource(
                                    R.plurals.notes_bookmarks_show_all,
                                    bookmarks.size,
                                    bookmarks.size
                                ),
                            onClick = onOpenBookmarkList,
                            tag = "notes.bookmarks.showAll"
                        )
                    }
                }
            }
        }
        if (tags.isNotEmpty()) {
            item(key = "header.tags", contentType = "section_header") {
                ShortcutsTitleRow(
                    title = stringResource(R.string.notes_section_tags),
                    isCollapsed = tagsCollapsed,
                    onToggle = onToggleTags,
                    tag = "notes.section.tags"
                )
            }
            if (!tagsCollapsed) {
                item(key = "content.tags", contentType = "tags_flow") {
                    TagsChipFlow(tags = tags.take(NotesShortcutsLimit.ROOT), onOpenTag = onOpenTag)
                }
                if (tags.size > NotesShortcutsLimit.ROOT) {
                    item(key = "showall.tags", contentType = "show_all") {
                        ShowAllRow(
                            title = pluralStringResource(R.plurals.notes_tags_show_all, tags.size, tags.size),
                            onClick = onOpenTagList,
                            tag = "notes.tags.showAll"
                        )
                    }
                }
            }
        }
    }
}
