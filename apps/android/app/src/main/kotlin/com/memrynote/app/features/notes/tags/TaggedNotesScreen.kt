package com.memrynote.app.features.notes.tags

import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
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
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.lifecycle.compose.LifecycleResumeEffect
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.memrynote.app.R
import com.memrynote.app.design.BackNavigationIcon
import com.memrynote.app.design.FloatingAddButton
import com.memrynote.app.design.Tokens
import com.memrynote.app.features.folders.FolderViewMenu
import com.memrynote.app.features.notes.BrowsePhase
import com.memrynote.app.features.notes.NoteActionDialog
import com.memrynote.app.features.notes.NoteRowActionsHost
import com.memrynote.app.features.notes.NotesBrowseStore
import com.memrynote.app.features.notes.WriteFailureDialog
import com.memrynote.app.features.notes.deleteNote
import com.memrynote.app.features.notes.exportNote
import com.memrynote.app.features.notes.moveNote
import com.memrynote.app.features.notes.renameNote
import com.memrynote.app.features.notes.setNoteIcon
import com.memrynote.app.features.notes.shareNoteExport

@OptIn(ExperimentalMaterial3Api::class)
@Suppress("LongParameterList", "LongMethod")
@Composable
fun TaggedNotesScreen(
    store: TaggedNotesStore,
    browse: NotesBrowseStore,
    onBack: () -> Unit,
    onOpenNote: (String) -> Unit,
    onTagRenamedOrMerged: (String) -> Unit,
    modifier: Modifier = Modifier
) {
    val currentTag by store.tag.collectAsStateWithLifecycle()
    val phase by store.phase.collectAsStateWithLifecycle()
    val allTags by store.allTags.collectAsStateWithLifecycle()
    val failure by store.failure.collectAsStateWithLifecycle()
    val browsePhase by browse.phase.collectAsStateWithLifecycle()
    val browseTags by browse.tags.collectAsStateWithLifecycle()
    val browseWriteFailure by browse.writeFailure.collectAsStateWithLifecycle()
    val detailsRevision by browse.detailsRevision.collectAsStateWithLifecycle()
    val sort by browse.prefs.sort.collectAsStateWithLifecycle()
    val grouping by browse.prefs.grouping.collectAsStateWithLifecycle()
    val rowStyle by browse.prefs.rowStyle.collectAsStateWithLifecycle()

    var tagDialog by rememberSaveable { mutableStateOf(TagDialog.NONE) }
    var renameDraft by rememberSaveable(currentTag) { mutableStateOf(currentTag) }
    var activeNoteId by rememberSaveable { mutableStateOf<String?>(null) }
    var noteDialog by rememberSaveable { mutableStateOf(NoteActionDialog.NONE) }

    val outline = (browsePhase as? BrowsePhase.Ready)?.outline
    val activeNote = remember(phase, outline, activeNoteId) {
        val id = activeNoteId ?: return@remember null
        (phase as? TaggedNotesPhase.Ready)?.notes?.firstOrNull { it.id == id }
            ?: outline?.allNotes?.firstOrNull { it.id == id }
    }
    val tagColor =
        remember(browseTags, currentTag) {
            val summary = browseTags.firstOrNull { it.name.equals(currentTag, ignoreCase = true) }
            Tokens.Palette.color(summary?.color, tag = currentTag)
        }
    val currentItem = remember(allTags, currentTag) { store.currentItem() }

    LaunchedEffect(store, browse) {
        browse.loadIfNeeded()
        store.loadIfNeeded()
    }
    LifecycleResumeEffect(store, browse) {
        store.launchAction { refresh() }
        browse.launchAction { refresh() }
        onPauseOrDispose {}
    }

    Scaffold(
        modifier = modifier.fillMaxSize().testTag("tag.screen"),
        containerColor = Tokens.Canvas.background.color,
        topBar = {
            TopAppBar(
                title = {
                    Text(
                        text = "#$currentTag",
                        style = Tokens.Typography.screenTitle.style,
                        color = Tokens.Text.primary.color,
                        modifier = Modifier.testTag("tag.title")
                    )
                },
                navigationIcon = { BackNavigationIcon(onClick = onBack) },
                actions = {
                    FolderViewMenu(
                        sort = sort,
                        grouping = grouping,
                        rowStyle = rowStyle,
                        onSelectSort = browse.prefs::setSort,
                        onSelectGrouping = browse.prefs::setGrouping,
                        onSelectRowStyle = browse::setRowStyle
                    )
                    if (store.tagAdmin != null) {
                        TagActionsMenu(
                            onRename = {
                                renameDraft = currentTag
                                tagDialog = TagDialog.RENAME
                            },
                            onStyle = {
                                store.launchAction { loadAllTags() }
                                tagDialog = TagDialog.STYLE
                            },
                            onMerge = {
                                store.launchAction { loadAllTags() }
                                tagDialog = TagDialog.MERGE
                            },
                            onDelete = { tagDialog = TagDialog.DELETE }
                        )
                    }
                },
                colors = TopAppBarDefaults.topAppBarColors(containerColor = Tokens.Canvas.background.color)
            )
        },
        floatingActionButton = {
            if (store.canCreate) {
                val label = stringResource(R.string.tags_new_note_with_tag, currentTag)
                FloatingAddButton(
                    label = label,
                    clickLabel = label,
                    tag = "tag.addButton",
                    onClick = { store.launchAction { createNoteWithTag(onOpenNote) } }
                )
            }
        }
    ) { innerPadding ->
        TaggedNotesBody(
            phase = phase,
            currentTag = currentTag,
            tagColor = tagColor,
            sort = sort,
            grouping = grouping,
            rowStyle = rowStyle,
            detailsRevision = detailsRevision,
            browse = browse,
            onOpenNote = onOpenNote,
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

    TaggedNotesDialogs(
        dialog = tagDialog,
        currentTag = currentTag,
        currentItem = currentItem,
        allTags = allTags,
        itemCount = store.itemCount(),
        renameDraft = renameDraft,
        onRenameDraftChange = { renameDraft = it },
        onDismiss = { tagDialog = TagDialog.NONE },
        onConfirmRename = {
            val next = renameDraft
            tagDialog = TagDialog.NONE
            store.launchAction { renameTag(next, onTagRenamedOrMerged) }
        },
        onSaveStyle = { item, color, icon ->
            tagDialog = TagDialog.NONE
            store.launchAction { styleTag(item, color, icon) }
        },
        onConfirmMerge = { source, target ->
            tagDialog = TagDialog.NONE
            store.launchAction { mergeTag(source, target, onTagRenamedOrMerged) }
        },
        onConfirmDelete = {
            tagDialog = TagDialog.NONE
            store.launchAction { deleteTag(onBack) }
        }
    )

    NoteRowActionsHost(
        activeNote = activeNote,
        dialog = noteDialog,
        outline = outline,
        canSetIcon = browse.canSetIcon,
        onDismiss = {
            noteDialog = NoteActionDialog.NONE
            activeNoteId = null
        },
        onOpenDialog = { noteDialog = it },
        onRename = { id, title ->
            browse.launchAction {
                renameNote(id, title)
                store.refresh()
            }
        },
        onMove = { id, dest ->
            browse.launchAction {
                moveNote(id, dest)
                store.refresh()
            }
        },
        onSetIcon = { id, icon, color ->
            browse.launchAction {
                setNoteIcon(id, icon, color)
                store.refresh()
            }
        },
        onShare = { id, ctx ->
            browse.launchAction { exportNote(id)?.let { shareNoteExport(ctx, it) } }
        },
        onDelete = { id ->
            browse.launchAction {
                deleteNote(id)
                store.refresh()
            }
        }
    )

    WriteFailureDialog(error = failure, onDismiss = store::dismissFailure)
    WriteFailureDialog(error = browseWriteFailure, onDismiss = browse::dismissWriteFailure)
}
