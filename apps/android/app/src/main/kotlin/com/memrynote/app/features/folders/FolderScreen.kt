package com.memrynote.app.features.folders

import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.ExperimentalMaterial3Api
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
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.lifecycle.compose.LifecycleResumeEffect
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.memrynote.app.R
import com.memrynote.app.design.BackNavigationIcon
import com.memrynote.app.design.EmptyState
import com.memrynote.app.design.FloatingAddButton
import com.memrynote.app.design.MemryIcons
import com.memrynote.app.design.Tokens
import com.memrynote.app.features.notes.BrowsePhase
import com.memrynote.app.features.notes.FolderActionDialog
import com.memrynote.app.features.notes.FolderRowActionsHost
import com.memrynote.app.features.notes.NewFolderDialog
import com.memrynote.app.features.notes.NoteActionDialog
import com.memrynote.app.features.notes.NoteRowActionsHost
import com.memrynote.app.features.notes.NotesBrowseStore
import com.memrynote.app.features.notes.NotesMoreMenu
import com.memrynote.app.features.notes.WriteFailureDialog
import com.memrynote.app.features.notes.createFolder
import com.memrynote.app.features.notes.createNote
import com.memrynote.app.features.notes.deleteFolder
import com.memrynote.app.features.notes.deleteNote
import com.memrynote.app.features.notes.exportNote
import com.memrynote.app.features.notes.moveFolder
import com.memrynote.app.features.notes.moveNote
import com.memrynote.app.features.notes.renameFolder
import com.memrynote.app.features.notes.renameNote
import com.memrynote.app.features.notes.setFolderIcon
import com.memrynote.app.features.notes.setNoteIcon
import com.memrynote.app.features.notes.shareNoteExport

@OptIn(ExperimentalMaterial3Api::class)
@Suppress("LongParameterList", "LongMethod", "CyclomaticComplexMethod")
@Composable
fun FolderScreen(
    folderPath: String,
    store: NotesBrowseStore,
    onBack: () -> Unit,
    onOpenFolder: (String) -> Unit,
    onOpenNote: (String) -> Unit,
    modifier: Modifier = Modifier,
    onFromTemplate: (() -> Unit)? = null
) {
    val phase by store.phase.collectAsStateWithLifecycle()
    val writeFailure by store.writeFailure.collectAsStateWithLifecycle()
    val detailsRevision by store.detailsRevision.collectAsStateWithLifecycle()
    val sort by store.prefs.sort.collectAsStateWithLifecycle()
    val grouping by store.prefs.grouping.collectAsStateWithLifecycle()
    val rowStyle by store.prefs.rowStyle.collectAsStateWithLifecycle()

    val outline = (phase as? BrowsePhase.Ready)?.outline
    val node = remember(outline, folderPath) { outline?.node(folderPath) }
    val title =
        when {
            node == null -> folderPath.substringAfterLast('/')
            node.isPlaceholderTitle -> stringResource(R.string.folders_blank_name)
            else -> node.title
        }
    val canWrite = store.writer != null

    var expandedPaths by rememberSaveable(folderPath) { mutableStateOf(emptyList<String>()) }
    var selectedFolder by rememberSaveable(folderPath) { mutableStateOf<String?>(null) }
    var showingNewFolder by rememberSaveable(folderPath) { mutableStateOf(false) }
    var newFolderDraft by rememberSaveable(folderPath) { mutableStateOf("") }
    var activeNoteId by rememberSaveable(folderPath) { mutableStateOf<String?>(null) }
    var noteDialog by rememberSaveable(folderPath) { mutableStateOf(NoteActionDialog.NONE) }
    var activeSubPath by rememberSaveable(folderPath) { mutableStateOf<String?>(null) }
    var activeSubTitle by rememberSaveable(folderPath) { mutableStateOf("") }
    var folderDialog by rememberSaveable(folderPath) { mutableStateOf(FolderActionDialog.NONE) }

    val expandedSet = remember(expandedPaths) { expandedPaths.toSet() }
    val activeNote = remember(outline, activeNoteId) {
        activeNoteId?.let { id -> outline?.allNotes?.firstOrNull { it.id == id } }
    }

    LaunchedEffect(store) {
        store.loadIfNeeded()
    }
    LifecycleResumeEffect(store, folderPath) {
        store.launchAction { refresh() }
        onPauseOrDispose {}
    }

    Scaffold(
        modifier = modifier.fillMaxSize().testTag("folder.screen"),
        containerColor = Tokens.Canvas.background.color,
        topBar = {
            TopAppBar(
                title = {
                    Text(
                        text = title,
                        style = Tokens.Typography.screenTitle.style,
                        color = Tokens.Text.primary.color
                    )
                },
                navigationIcon = { BackNavigationIcon(onClick = onBack) },
                actions = {
                    if (node != null) {
                        FolderViewMenu(
                            sort = sort,
                            grouping = grouping,
                            rowStyle = rowStyle,
                            onSelectSort = store.prefs::setSort,
                            onSelectGrouping = store.prefs::setGrouping,
                            onSelectRowStyle = store::setRowStyle
                        )
                        if (canWrite) {
                            NotesMoreMenu(
                                onNewFolder = {
                                    newFolderDraft = ""
                                    showingNewFolder = true
                                },
                                onFromTemplate = onFromTemplate
                            )
                        }
                    }
                },
                colors = TopAppBarDefaults.topAppBarColors(containerColor = Tokens.Canvas.background.color)
            )
        },
        floatingActionButton = {
            if (node != null && canWrite) {
                val label = stringResource(R.string.notes_create_new_note)
                FloatingAddButton(
                    label = label,
                    clickLabel = label,
                    tag = "folder.addButton",
                    onClick = {
                        store.launchAction {
                            val id = createNote(folderPath = folderPath)
                            if (id != null) onOpenNote(id)
                        }
                    }
                )
            }
        }
    ) { innerPadding ->
        when {
            node != null -> {
                FolderNodeContent(
                    node = node,
                    sort = sort,
                    grouping = grouping,
                    rowStyle = rowStyle,
                    detailsRevision = detailsRevision,
                    expandedSet = expandedSet,
                    selectedFolder = selectedFolder,
                    canWrite = canWrite,
                    store = store,
                    onToggleFolder = { path ->
                        expandedPaths = if (path in expandedPaths) expandedPaths - path else expandedPaths + path
                        selectedFolder = path
                    },
                    onOpenFolder = onOpenFolder,
                    onOpenNote = onOpenNote,
                    onFolderLongPress = { path, label ->
                        activeSubPath = path
                        activeSubTitle = label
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

            phase is BrowsePhase.Loading -> {
                Box(
                    modifier = Modifier.fillMaxSize().padding(innerPadding).testTag("folder.loading"),
                    contentAlignment = Alignment.Center
                ) {
                    CircularProgressIndicator(color = Tokens.Text.secondary.color)
                }
            }

            else -> {
                Box(
                    modifier = Modifier.fillMaxSize().padding(innerPadding).testTag("folder.missing"),
                    contentAlignment = Alignment.TopCenter
                ) {
                    EmptyState(
                        icon = MemryIcons.folderOff,
                        title = stringResource(R.string.folders_missing_title),
                        body = stringResource(R.string.folders_missing_body)
                    )
                }
            }
        }
    }

    if (showingNewFolder) {
        NewFolderDialog(
            draft = newFolderDraft,
            supportingText = stringResource(R.string.folders_new_inside_place, title),
            onDraftChange = { newFolderDraft = it },
            onCreate = {
                val name = newFolderDraft
                showingNewFolder = false
                store.launchAction { createFolder(name = name, parent = folderPath) }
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
        onRename = { id, newTitle -> store.launchAction { renameNote(id, newTitle) } },
        onMove = { id, dest -> store.launchAction { moveNote(id, dest) } },
        onSetIcon = { id, icon, color -> store.launchAction { setNoteIcon(id, icon, color) } },
        onShare = { id, ctx ->
            store.launchAction { exportNote(id)?.let { shareNoteExport(ctx, it) } }
        },
        onDelete = { id -> store.launchAction { deleteNote(id) } }
    )

    FolderRowActionsHost(
        activePath = activeSubPath,
        activeTitle = activeSubTitle,
        dialog = folderDialog,
        outline = outline,
        canWrite = canWrite,
        onDismiss = {
            folderDialog = FolderActionDialog.NONE
            activeSubPath = null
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
