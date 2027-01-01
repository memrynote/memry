package com.memrynote.app.features.notes.page

import androidx.compose.runtime.Composable
import androidx.compose.ui.text.AnnotatedString
import com.memrynote.app.editor.metadata.NoteMetadataModel
import com.memrynote.app.features.notes.blocks.BlockContext
import com.memrynote.app.features.notes.blocks.BlockRenderers
import com.memrynote.app.features.notes.blocks.BlockTextSlot
import com.memrynote.app.features.notes.blocks.DefaultNoteBodyLayout
import com.memrynote.app.features.notes.blocks.NoteBlockRow
import com.memrynote.app.features.notes.blocks.NoteBodyLayout
import com.memrynote.app.features.notes.blocks.RowDecorator
import com.memrynote.app.features.notes.blocks.registerDefaultBlockRenderers
import com.memrynote.core.NoteDetail
import com.memrynote.core.NoteMetadata

data class PageSection(
    val id: String,
    val order: Int,
    val render: @Composable (store: NotePageStore, detail: NoteDetail) -> Unit
) {
    companion object {
        const val ORDER_REVIEW = 10
        const val ORDER_CONNECTIONS = 20
    }
}

data class NoteMenuEntry(val id: String, val render: @Composable (store: NotePageStore, dismiss: () -> Unit) -> Unit)

class TitleFocusHooks(val mayAutofocus: (String) -> Boolean = { true }, val onFocused: () -> Unit = {})

class NotePageSlots {
    var editor: (@Composable (NotePageStore) -> NoteMetadataModel)? = null
    val pageOverlays = mutableListOf<@Composable (NotePageStore) -> Unit>()
    var returnToBody: ((NotePageStore, takeKeys: (moved: Boolean) -> String) -> Unit)? = null
    var titleFocus = TitleFocusHooks()
    var title: (@Composable (store: NotePageStore, detail: NoteDetail) -> Unit)? = null
    var metadata: (
        @Composable (
            store: NotePageStore,
            metadata: NoteMetadata,
            onOpenTag: ((String) -> Unit)?
        ) -> Unit
    )? = null
    var textSlot: BlockTextSlot = BlockTextSlot.Default
    var belowBody: (@Composable (store: NotePageStore, detail: NoteDetail) -> Unit)? = null
    var rowDecorator: RowDecorator = RowDecorator.Default
    var layout: NoteBodyLayout = DefaultNoteBodyLayout
    var inlineTransform: (NoteBlockRow, AnnotatedString) -> AnnotatedString = BlockContext.IdentityInlineTransform
    val afterBody: MutableList<PageSection> = ArrayList()
    val menuEditing: MutableList<NoteMenuEntry> = ArrayList()
    val menuBacklinks: MutableList<NoteMenuEntry> = ArrayList()
    val menuReminder: MutableList<NoteMenuEntry> = ArrayList()
    val menuCover: MutableList<NoteMenuEntry> = ArrayList()
    val renderers: BlockRenderers = BlockRenderers().also(::registerDefaultBlockRenderers)

    fun sortedAfterBody(): List<PageSection> = afterBody.sortedBy { it.order }
}
