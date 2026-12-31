package com.memrynote.app.features.notes.page

import androidx.compose.runtime.Composable
import androidx.compose.ui.text.AnnotatedString
import com.memrynote.app.features.notes.blocks.BlockContext
import com.memrynote.app.features.notes.blocks.BlockRenderers
import com.memrynote.app.features.notes.blocks.BlockTextSlot
import com.memrynote.app.features.notes.blocks.CodeStyler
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
        const val ORDER_BACKLINKS = 20
        const val ORDER_MENTIONS = 30
        const val ORDER_REMINDERS = 40
        const val ORDER_LINKED_TASKS = 50
    }
}

data class NoteMenuEntry(val id: String, val render: @Composable (store: NotePageStore, dismiss: () -> Unit) -> Unit)

class NotePageSlots {
    var title: (@Composable (store: NotePageStore, detail: NoteDetail) -> Unit)? = null
    var metadata: (@Composable (store: NotePageStore, metadata: NoteMetadata) -> Unit)? = null
    var textSlot: BlockTextSlot = BlockTextSlot.Default
    var codeStyler: CodeStyler = BlockContext.PlainCode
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
