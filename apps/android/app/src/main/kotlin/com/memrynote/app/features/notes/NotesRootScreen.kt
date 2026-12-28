package com.memrynote.app.features.notes

import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.sizeIn
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Text
import androidx.compose.material3.TopAppBar
import androidx.compose.material3.TopAppBarDefaults
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.lifecycle.compose.LifecycleResumeEffect
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.memrynote.app.R
import com.memrynote.app.app.shell.QuickCaptureToolbarButton
import com.memrynote.app.app.shell.SwitchVaultToolbarButton
import com.memrynote.app.design.FloatingAddButton
import com.memrynote.app.design.MemryIcons
import com.memrynote.app.design.Tokens

@OptIn(ExperimentalMaterial3Api::class)
@Suppress("LongParameterList", "LongMethod")
@Composable
fun NotesRootScreen(
    store: NotesBrowseStore,
    onOpenNote: (String) -> Unit,
    onOpenFolder: (String) -> Unit,
    onOpenTag: (String) -> Unit,
    onOpenTagList: () -> Unit,
    onOpenBookmarkList: () -> Unit,
    onOpenJournalDay: (String) -> Unit,
    onOpenTask: (String) -> Unit,
    modifier: Modifier = Modifier,
    onOpenSearch: (() -> Unit)? = null,
    onFromTemplate: (() -> Unit)? = null
) {
    val phase by store.phase.collectAsStateWithLifecycle()
    val bookmarks by store.bookmarks.collectAsStateWithLifecycle()
    val tags by store.tags.collectAsStateWithLifecycle()
    val writeFailure by store.writeFailure.collectAsStateWithLifecycle()
    val detailsRevision by store.detailsRevision.collectAsStateWithLifecycle()
    val sort by store.prefs.sort.collectAsStateWithLifecycle()
    val rowStyle by store.prefs.rowStyle.collectAsStateWithLifecycle()
    val collectionsCollapsed by store.prefs.collectionsCollapsed.collectAsStateWithLifecycle()
    val bookmarksCollapsed by store.prefs.bookmarksCollapsed.collectAsStateWithLifecycle()
    val tagsCollapsed by store.prefs.tagsCollapsed.collectAsStateWithLifecycle()

    var expandedPaths by rememberSaveable { mutableStateOf(emptyList<String>()) }
    var selectedFolder by rememberSaveable { mutableStateOf<String?>(null) }
    var showingNewFolder by rememberSaveable { mutableStateOf(false) }
    var newFolderDraft by rememberSaveable { mutableStateOf("") }
    var activeNoteId by rememberSaveable { mutableStateOf<String?>(null) }
    var noteDialog by rememberSaveable { mutableStateOf(NoteActionDialog.NONE) }
    var activeFolderPath by rememberSaveable { mutableStateOf<String?>(null) }
    var activeFolderTitle by rememberSaveable { mutableStateOf("") }
    var folderDialog by rememberSaveable { mutableStateOf(FolderActionDialog.NONE) }

    val canWrite = store.writer != null
    val outline = (phase as? BrowsePhase.Ready)?.outline
    val expandedSet = remember(expandedPaths) { expandedPaths.toSet() }
    val activeNote = remember(outline, activeNoteId) {
        activeNoteId?.let { id -> outline?.allNotes?.firstOrNull { it.id == id } }
    }

    LaunchedEffect(store) {
        store.loadIfNeeded()
    }
    LifecycleResumeEffect(store) {
        store.launchAction { refresh() }
        onPauseOrDispose {}
    }

    Scaffold(
        modifier = modifier.fillMaxSize().testTag("notes.root"),
        containerColor = Tokens.Canvas.background.color,
        topBar = {
            NotesRootTopBar(
                isReady = phase is BrowsePhase.Ready,
                canWrite = canWrite,
                sort = sort,
                rowStyle = rowStyle,
                onSelectSort = store.prefs::setSort,
                onSelectRowStyle = store::setRowStyle,
                onNewFolder = {
                    newFolderDraft = ""
                    showingNewFolder = true
                },
                onOpenSearch = onOpenSearch,
                onFromTemplate = onFromTemplate
            )
        },
        floatingActionButton = {
            if (canWrite) {
                val label = stringResource(R.string.notes_create_new_note)
                FloatingAddButton(
                    label = label,
                    clickLabel = label,
                    tag = "notes.addButton",
                    onClick = {
                        store.launchAction {
                            val id = createNote(folderPath = null)
                            if (id != null) onOpenNote(id)
                        }
                    }
                )
            }
        }
    ) { innerPadding ->
        NotesRootBody(
            phase = phase,
            outline = outline,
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
            detailFor = { id, dark, accent -> store.detail(id, dark, accent) },
            onRetry = { store.launchAction { reload() } },
            onToggleCollections = { store.prefs.setCollectionsCollapsed(!collectionsCollapsed) },
            onToggleBookmarks = { store.prefs.setBookmarksCollapsed(!bookmarksCollapsed) },
            onToggleTags = { store.prefs.setTagsCollapsed(!tagsCollapsed) },
            onToggleFolder = { path ->
                expandedPaths = if (path in expandedPaths) expandedPaths - path else expandedPaths + path
                selectedFolder = path
            },
            onOpenFolder = onOpenFolder,
            onOpenNote = onOpenNote,
            onOpenTag = onOpenTag,
            onOpenTagList = onOpenTagList,
            onOpenBookmarkList = onOpenBookmarkList,
            onOpenJournalDay = onOpenJournalDay,
            onOpenTask = onOpenTask,
            onFolderLongPress = { path, title ->
                activeFolderPath = path
                activeFolderTitle = title
                folderDialog = FolderActionDialog.SHEET
            },
            onNoteLongPress = { note ->
                activeNoteId = note.id
                noteDialog = NoteActionDialog.SHEET
            },
            onNoteSwipeDelete = { note ->
                activeNoteId = note.id
                noteDialog = NoteActionDialog.DELETE
            },
            modifier = Modifier.fillMaxSize().padding(innerPadding)
        )
    }

    if (showingNewFolder) {
        NewFolderDialog(
            draft = newFolderDraft,
            supportingText = stringResource(R.string.notes_new_folder_root_place),
            onDraftChange = { newFolderDraft = it },
            onCreate = {
                val name = newFolderDraft
                showingNewFolder = false
                store.launchAction { createFolder(name = name, parent = null) }
            },
            onDismiss = { showingNewFolder = false }
        )
    }

    NoteRowActionsHost(
        activeNote = activeNote,
        dialog = noteDialog,
        outline = outline,
        canSetIcon = store.canSetIcon,
        onDismiss = {
            noteDialog = NoteActionDialog.NONE
            activeNoteId = null
        },
        onOpenDialog = { noteDialog = it },
        onRename = { id, title -> store.launchAction { renameNote(id, title) } },
        onMove = { id, folder -> store.launchAction { moveNote(id, folder) } },
        onSetIcon = { id, icon, color -> store.launchAction { setNoteIcon(id, icon, color) } },
        onShare = { id, ctx ->
            store.launchAction { exportNote(id)?.let { shareNoteExport(ctx, it) } }
        },
        onDelete = { id -> store.launchAction { deleteNote(id) } }
    )

    FolderRowActionsHost(
        activePath = activeFolderPath,
        activeTitle = activeFolderTitle,
        dialog = folderDialog,
        outline = outline,
        canWrite = canWrite,
        onDismiss = {
            folderDialog = FolderActionDialog.NONE
            activeFolderPath = null
        },
        onOpenDialog = { folderDialog = it },
        onOpenFolder = onOpenFolder,
        onCreateNoteInFolder = { path ->
            store.launchAction {
                val id = createNote(folderPath = path)
                if (id != null) onOpenNote(id)
            }
        },
        onCreateSubfolder = { parent, name ->
            store.launchAction {
                val created = createFolder(name = name, parent = parent)
                if (created != null && parent !in expandedPaths) {
                    expandedPaths = expandedPaths + parent
                }
            }
        },
        onSetExpandedSubtree = { paths, isOpen ->
            expandedPaths = if (isOpen) (expandedPaths + paths).distinct() else expandedPaths - paths.toSet()
        },
        onMoveFolder = { path, parent -> store.launchAction { moveFolder(path, parent) } },
        onRenameFolder = { path, name -> store.launchAction { renameFolder(path, name) } },
        onSetFolderIcon = { path, icon, color -> store.launchAction { setFolderIcon(path, icon, color) } },
        onDeleteFolder = { path -> store.launchAction { deleteFolder(path) } }
    )

    WriteFailureDialog(error = writeFailure, onDismiss = store::dismissWriteFailure)
}

@OptIn(ExperimentalMaterial3Api::class)
@Suppress("LongParameterList")
@Composable
private fun NotesRootTopBar(
    isReady: Boolean,
    canWrite: Boolean,
    sort: BrowseSort,
    rowStyle: NoteRowStyle,
    onSelectSort: (BrowseSort) -> Unit,
    onSelectRowStyle: (NoteRowStyle) -> Unit,
    onNewFolder: () -> Unit,
    onOpenSearch: (() -> Unit)?,
    onFromTemplate: (() -> Unit)?
) {
    TopAppBar(
        title = {
            Text(
                text = stringResource(R.string.shell_tab_notes),
                style = Tokens.Typography.screenTitle.style,
                color = Tokens.Text.primary.color
            )
        },
        actions = {
            SwitchVaultToolbarButton()
            QuickCaptureToolbarButton()
            if (onOpenSearch != null) {
                IconButton(
                    onClick = onOpenSearch,
                    modifier =
                        Modifier
                            .sizeIn(minWidth = Tokens.Size.minimumHitArea, minHeight = Tokens.Size.minimumHitArea)
                            .testTag("notes.searchButton")
                ) {
                    Icon(
                        imageVector = MemryIcons.search,
                        contentDescription = stringResource(R.string.notes_action_search),
                        tint = Tokens.Text.primary.color
                    )
                }
            }
            if (isReady) {
                NotesViewOptionsMenu(
                    sort = sort,
                    rowStyle = rowStyle,
                    onSelectSort = onSelectSort,
                    onSelectRowStyle = onSelectRowStyle
                )
                if (canWrite) {
                    NotesMoreMenu(onNewFolder = onNewFolder, onFromTemplate = onFromTemplate)
                }
            }
        },
        colors = TopAppBarDefaults.topAppBarColors(containerColor = Tokens.Canvas.background.color)
    )
}
