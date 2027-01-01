package com.memrynote.app.features.notes.page

import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.memrynote.app.design.LocalMemryDark
import com.memrynote.app.features.notes.NoteRoute
import com.memrynote.app.features.notes.blocks.BlockContext
import com.memrynote.app.features.notes.blocks.NoteBlockRow
import com.memrynote.app.features.notes.blocks.rememberDateMentionStrings
import com.memrynote.app.features.notes.review.ReviewMarks
import com.memrynote.app.features.sync.AttachmentFetchState
import com.memrynote.core.BlockAttachment
import com.memrynote.core.TableContent
import com.memrynote.core.TaskCard

@Suppress("LongParameterList", "LongMethod")
@Composable
internal fun rememberNoteBlockContext(
    store: NotePageStore,
    slots: NotePageSlots,
    linkIndex: VaultLinkIndex,
    tables: Map<String, TableContent>,
    attachments: Map<String, BlockAttachment>,
    attachmentFetches: Map<String, AttachmentFetchState>,
    attachmentReloadGeneration: Int,
    taskCards: Map<String, TaskCard>,
    syncPasses: Int,
    highlightedBlockIndex: Int?,
    openUrl: (String) -> Unit,
    onOpenNote: (NoteRoute) -> Unit,
    onOpenTag: ((String) -> Unit)?,
    onOpenJournalDay: ((String) -> Unit)?,
    onBrokenLink: (String) -> Unit,
    onToggleBlock: (NoteBlockRow) -> Unit
): BlockContext {
    val dateStrings = rememberDateMentionStrings()
    val currentOnOpenNote by rememberUpdatedState(onOpenNote)
    val currentOnOpenJournalDay by rememberUpdatedState(onOpenJournalDay)
    val currentOnOpenTag by rememberUpdatedState(onOpenTag)
    val currentOnBrokenLink by rememberUpdatedState(onBrokenLink)
    val hasOpenTag = onOpenTag != null
    val openTagCallback =
        remember(hasOpenTag) {
            if (hasOpenTag) {
                { tag: String -> currentOnOpenTag?.invoke(tag) ?: Unit }
            } else {
                null
            }
        }
    val openWikiTarget =
        remember(store) {
            { target: String ->
                store.launchAction {
                    when (val dest = wikiDestination(target)) {
                        is WikiDestination.Note -> currentOnOpenNote(dest.route)
                        is WikiDestination.JournalDay -> currentOnOpenJournalDay?.invoke(dest.date)
                        null -> currentOnBrokenLink(target)
                    }
                }
                Unit
            }
        }
    val retryAttachments =
        remember(store) {
            {
                store.launchAction { fetchWaitingAttachments(tryAgain = true) }
                Unit
            }
        }
    val renderers = slots.renderers
    val layout = slots.layout
    val textSlot = slots.textSlot
    val codeStyler = slots.codeStyler
    val rowDecorator = slots.rowDecorator
    val comments by store.comments.collectAsStateWithLifecycle()
    val phase by store.phase.collectAsStateWithLifecycle()
    val text = (phase as? NotePhase.Ready)?.detail?.body?.text.orEmpty()
    val dark = LocalMemryDark.current
    val inlineTransform = remember(comments, text, dark, slots.inlineTransform) {
        val marks = ReviewMarks.unambiguous(ReviewMarks.resolved(comments, text), text)
        val transform = slots.inlineTransform
        if (marks.isEmpty()) transform else { row, raw -> ReviewMarks.apply(marks, transform(row, raw), dark) }
    }
    return remember(
        store,
        renderers,
        layout,
        textSlot,
        codeStyler,
        rowDecorator,
        inlineTransform,
        openWikiTarget,
        openTagCallback,
        openUrl,
        linkIndex,
        tables,
        attachments,
        attachmentFetches,
        attachmentReloadGeneration,
        retryAttachments,
        taskCards,
        syncPasses,
        highlightedBlockIndex,
        onToggleBlock,
        dateStrings
    ) {
        BlockContext(
            noteId = store.route.id,
            renderers = renderers,
            layout = layout,
            textSlot = textSlot,
            codeStyler = codeStyler,
            rowDecorator = rowDecorator,
            openNote = { currentOnOpenNote(it) },
            openWikiTarget = openWikiTarget,
            openTag = openTagCallback,
            openUrl = openUrl,
            titleExists = linkIndex.titleExists,
            tagColors = linkIndex.tagColors,
            tables = tables,
            attachments = attachments,
            attachmentFetches = attachmentFetches,
            attachmentReloadGeneration = attachmentReloadGeneration,
            retryAttachments = retryAttachments,
            vaultImagesDir = store.imagesDir,
            integrityCache = store.integrityCache,
            taskCards = taskCards,
            inlineTransform = inlineTransform,
            linkSource = store.reader,
            linkFiller = store.filler,
            linkReachability = store.reachability,
            syncPasses = syncPasses,
            highlightedBlockIndex = highlightedBlockIndex,
            onToggleBlock = onToggleBlock,
            dateStrings = dateStrings
        )
    }
}
