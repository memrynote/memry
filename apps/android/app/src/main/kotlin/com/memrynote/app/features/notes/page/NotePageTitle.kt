package com.memrynote.app.features.notes.page

import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.memrynote.app.app.VaultGraph
import com.memrynote.app.editor.metadata.NoteMetadataModel
import com.memrynote.app.editor.metadata.NoteMetadataSection
import com.memrynote.app.editor.metadata.NoteNamesLine
import com.memrynote.app.editor.metadata.NoteTitleField
import com.memrynote.app.features.notes.cover.NoteCoverMenu
import com.memrynote.app.features.notes.cover.NoteCoverSheets
import com.memrynote.core.NoteDetail

internal fun registerNoteMetadata(graph: VaultGraph) {
    val slots = graph.notePageSlots
    slots.editor = { page -> graph.metadataEditor(page) }
    slots.title = { page, detail -> NotePageTitle(graph.metadataEditor(page), page, detail, slots) }
    slots.metadata = { page, metadata, openTag ->
        val model = graph.metadataEditor(page)
        if (model.canEdit) {
            val index by page.linkIndex.collectAsStateWithLifecycle()
            NoteMetadataSection(model, metadata, index)
        } else {
            androidx.compose.foundation.layout.Column {
                NoteNamesLine(metadata.aliases, onEdit = null)
                NoteMetaView(metadata, onOpenTag = openTag)
            }
        }
    }
    slots.menuCover += NoteMenuEntry("cover") { page, dismiss ->
        NoteCoverMenu(page, graph.metadataEditor(page), dismiss)
    }
    slots.pageOverlays.add { page ->
        val model = graph.metadataEditor(page)
        NoteCoverSheets(page, model, graph.syncPasses, uploader = null)
        val failure by model.failure.collectAsStateWithLifecycle()
        failure?.let { ActionFailureDialog(it, model::dismissFailure) }
    }
}

@Composable
private fun VaultGraph.metadataEditor(page: NotePageStore) = screenStore("note-metadata:${page.route.id}") {
    NoteMetadataModel(
        page = page,
        writer = if (page.isJournalDay) null else noteMetadataWriter,
        onWrite = {
            requestSync()
            notesBrowseStore.notifyVaultChanged()
        },
        phase = app.lifecycle.phase
    )
}

@Composable
private fun NotePageTitle(model: NoteMetadataModel, page: NotePageStore, detail: NoteDetail, slots: NotePageSlots) {
    if (!model.canEdit) {
        NoteHeader(detail.summary)
        return
    }
    val blocksRead by page.blocksRead.collectAsStateWithLifecycle()
    val metadata by page.metadata.collectAsStateWithLifecycle()
    NoteTitleField(
        model = model,
        title = detail.summary.title,
        icon = metadata?.icon ?: detail.summary.emoji,
        iconColor = metadata?.iconColor ?: detail.summary.iconColor,
        autofocus = slots.titleFocus.mayAutofocus(page.route.id),
        onFocused = slots.titleFocus.onFocused,
        ready = blocksRead || !detail.body.present,
        returnToBody = slots.returnToBody?.let { hand -> { take -> hand(page, take) } }
    )
}
