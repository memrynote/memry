package com.memrynote.app.features.notes.cover

import android.net.Uri
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.stringResource
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.memrynote.app.R
import com.memrynote.app.design.MemryIcons
import com.memrynote.app.design.Tokens
import com.memrynote.app.editor.metadata.NoteMetadataModel
import com.memrynote.app.editor.metadata.NoteMetadataModel.CoverSheet
import com.memrynote.app.features.notes.page.NoteCoverBand
import com.memrynote.app.features.notes.page.NoteCoverValue
import com.memrynote.app.features.notes.page.NoteMenuRow
import com.memrynote.app.features.notes.page.NotePageStore
import kotlinx.coroutines.flow.StateFlow

@Composable
internal fun NoteCoverMenu(page: NotePageStore, model: NoteMetadataModel, dismiss: () -> Unit) {
    if (!model.canEdit) return
    val metadata by page.metadata.collectAsStateWithLifecycle()
    NoteMenuRow(
        stringResource(R.string.notes_cover_change),
        MemryIcons.photo,
        "note.cover.change",
        onClick = {
            dismiss()
            model.showCoverPicker()
        }
    )
    if (NoteCoverValue.of(metadata?.coverJson)?.kind is NoteCoverValue.Kind.Image) {
        NoteMenuRow(
            stringResource(R.string.notes_cover_reposition_menu),
            MemryIcons.unfoldMore,
            "note.cover.reposition",
            onClick = {
                dismiss()
                model.showCoverReposition()
            }
        )
    }
}

@Composable
internal fun NoteCoverSheets(
    page: NotePageStore,
    model: NoteMetadataModel,
    syncPasses: StateFlow<Int>,
    uploader: NoteCoverUploader?
) {
    val sheet by model.coverSheet.collectAsStateWithLifecycle()
    if (sheet == null || !model.canEdit) return
    val metadata by page.metadata.collectAsStateWithLifecycle()
    val cover = NoteCoverValue.of(metadata?.coverJson)
    when (sheet) {
        CoverSheet.Picker -> {
            val context = LocalContext.current.applicationContext
            val unreadable by model.coverUnreadable.collectAsStateWithLifecycle()
            val preparing by model.pickingCover.collectAsStateWithLifecycle()
            NoteCoverPickerSheet(
                cover,
                uploader,
                preparing,
                unreadable,
                onPicked = { uri: Uri? ->
                    if (uri != null && uploader != null) {
                        model.pickCover(uploader) {
                            NoteCoverUpload.prepare(context.contentResolver, uri, context.cacheDir)
                        }
                    }
                },
                apply = { model.setCover(it) },
                cancel = model::closeCoverSheet
            )
        }

        CoverSheet.Reposition -> if (cover != null && cover.kind is NoteCoverValue.Kind.Image) {
            val passes by syncPasses.collectAsStateWithLifecycle()
            key(cover.ref, cover.focus) {
                NoteCoverRepositionSheet(
                    cover,
                    cancel = model::closeCoverSheet,
                    save = { model.setCover(cover.ref, it) }
                ) { focus ->
                    NoteCoverBand(
                        cover = cover.copy(focus = focus),
                        noteId = page.route.id,
                        reader = page.reader,
                        filler = page.filler,
                        reachability = page.reachability,
                        imagesDir = page.imagesDir,
                        syncPasses = passes,
                        heightOverride = Tokens.Size.coverHeight,
                        mapping = page.mapping()
                    )
                }
            }
        }

        null -> Unit
    }
}
