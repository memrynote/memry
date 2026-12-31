package com.memrynote.app.features.notes.page

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyListScope
import androidx.compose.foundation.lazy.LazyListState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.Modifier
import androidx.compose.ui.layout.onSizeChanged
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import com.memrynote.app.design.LocalFullWidthReading
import com.memrynote.app.design.ReadingPane
import com.memrynote.app.design.Tokens
import com.memrynote.app.design.readingColumn
import com.memrynote.app.features.notes.blocks.BlockContext
import com.memrynote.app.features.notes.blocks.NoteBodyIndex
import com.memrynote.app.features.notes.blocks.NoteBodyItem
import com.memrynote.app.features.notes.blocks.NoteFileView
import com.memrynote.app.features.notes.blocks.noteBlocks
import com.memrynote.core.NoteDetail
import com.memrynote.core.NoteFile
import com.memrynote.core.NoteMetadata

data class NotePageContentState(
    val detail: NoteDetail,
    val metadata: NoteMetadata?,
    val file: NoteFile?,
    val fileFetch: BodyFetch,
    val bodyItems: List<NoteBodyItem>,
    val fetch: BodyFetch,
    val showsPreview: Boolean,
    val canFetchBody: Boolean
)

class NotePageScroller(
    private val listState: LazyListState,
    private val bodyStartOffset: Int,
    private val bodyIndex: NoteBodyIndex,
    private val reduceMotion: Boolean,
    private val topInsetPx: Int = 0
) {
    suspend fun scrollToBlock(blockIndex: Int) {
        val itemOffset = bodyIndex.itemIndexForBlock(blockIndex) ?: return
        val target = bodyStartOffset + itemOffset
        val scrollOffset = -topInsetPx.coerceAtLeast(0)
        if (reduceMotion) {
            listState.scrollToItem(target, scrollOffset)
        } else {
            listState.animateScrollToItem(target, scrollOffset)
        }
    }
}

@Suppress("LongParameterList")
fun LazyListScope.notePageContent(
    store: NotePageStore,
    state: NotePageContentState,
    slots: NotePageSlots,
    blockContext: BlockContext,
    onOpenTag: ((String) -> Unit)?,
    onDownloadBody: (() -> Unit)?,
    onRetryFile: () -> Unit
) {
    readingItem(key = "__note_header__", contentType = "note_header", bottomSpacing = Tokens.Space.small) {
        val customTitle = slots.title
        if (customTitle != null) customTitle(store, state.detail) else NoteHeader(summary = state.detail.summary)
    }

    state.metadata?.let { metadata ->
        readingItem(key = "__note_meta__", contentType = "note_meta", bottomSpacing = Tokens.Space.small) {
            val customMeta = slots.metadata
            if (customMeta != null) {
                customMeta(store, metadata, onOpenTag)
            } else {
                NoteMetaView(metadata = metadata, onOpenTag = onOpenTag)
            }
        }
    }

    notePageBodyItems(state, blockContext, onDownloadBody, onRetryFile)
    notePageAfterBodyItems(store, state.detail, slots)
    item(key = "__note_bottom_spacer__", contentType = "note_spacer") {
        Spacer(modifier = Modifier.height(Tokens.Space.screenBlock))
    }
}

private fun LazyListScope.readingItem(
    key: String,
    contentType: String,
    bottomSpacing: Dp = 0.dp,
    content: @Composable () -> Unit
) {
    item(key = key, contentType = contentType) {
        Box(
            modifier =
                Modifier
                    .fillMaxWidth()
                    .padding(horizontal = Tokens.Space.screenInline)
                    .padding(bottom = bottomSpacing)
                    .readingColumn()
        ) {
            content()
        }
    }
}

private fun LazyListScope.notePageBodyItems(
    state: NotePageContentState,
    blockContext: BlockContext,
    onDownloadBody: (() -> Unit)?,
    onRetryFile: () -> Unit
) {
    val file = state.file
    val preview = NoteBodyPreview.of(state.detail.body)
    if (file != null) {
        readingItem(key = "__note_file__", contentType = "note_file") {
            NoteFileView(file = file, fetch = state.fileFetch, ctx = blockContext, onRetry = onRetryFile)
        }
    } else if (state.bodyItems.isEmpty() && state.showsPreview) {
        readingItem(key = "__note_empty_body__", contentType = "note_empty_body") {
            NoteBodyView(
                preview = preview,
                fetch = state.fetch,
                onDownload = if (state.canFetchBody) onDownloadBody else null
            )
        }
    }
    if (state.bodyItems.isNotEmpty()) {
        noteBlocks(items = state.bodyItems, ctx = blockContext)
    }
}

private fun LazyListScope.notePageAfterBodyItems(store: NotePageStore, detail: NoteDetail, slots: NotePageSlots) {
    slots.belowBody?.let { belowBody ->
        readingItem(key = "__note_below_body__", contentType = "note_below_body") {
            belowBody(store, detail)
        }
    }
    for (section in slots.sortedAfterBody()) {
        readingItem(key = "__note_section_${section.id}", contentType = "note_section") {
            section.render(store, detail)
        }
    }
}

internal fun computeBodyStartOffset(
    hasCover: Boolean,
    hasMetadata: Boolean,
    hasFile: Boolean,
    hasEmptyBodyRow: Boolean
): Int {
    var offset = 1 // header
    if (hasCover) offset += 1
    if (hasMetadata) offset += 1
    if (hasFile || hasEmptyBodyRow) offset += 1
    return offset
}

@Suppress("LongParameterList")
@Composable
internal fun NotePageBodyList(
    store: NotePageStore,
    phase: NotePhase,
    metadata: NoteMetadata?,
    file: NoteFile?,
    fileFetch: BodyFetch,
    bodyItems: List<NoteBodyItem>,
    fetch: BodyFetch,
    coverValue: NoteCoverValue?,
    isFullWidth: Boolean,
    syncPasses: Int,
    topChromeHeight: Dp,
    listState: LazyListState,
    slots: NotePageSlots,
    blockContext: BlockContext,
    openUrl: (String) -> Unit,
    onOpenTag: ((String) -> Unit)?,
    onCoverMeasured: (widthPx: Int, heightPx: Int) -> Unit,
    onCoverToneChanged: (NoteCoverToneSample?) -> Unit,
    modifier: Modifier = Modifier
) {
    CompositionLocalProvider(LocalFullWidthReading provides isFullWidth) {
        ReadingPane(modifier = modifier.fillMaxSize()) {
            val topContentPadding = if (coverValue != null) 0.dp else topChromeHeight + Tokens.Space.small
            LazyColumn(
                state = listState,
                modifier = Modifier.fillMaxSize().testTag("note.list"),
                contentPadding = PaddingValues(top = topContentPadding, bottom = Tokens.Space.screenBlock),
                verticalArrangement = Arrangement.spacedBy(Tokens.Space.medium)
            ) {
                if (coverValue != null) {
                    noteCoverItem(
                        store = store,
                        coverValue = coverValue,
                        syncPasses = syncPasses,
                        topChromeHeight = topChromeHeight,
                        openUrl = openUrl,
                        onCoverMeasured = onCoverMeasured,
                        onCoverToneChanged = onCoverToneChanged
                    )
                }
                notePhaseItems(
                    store = store,
                    phase = phase,
                    metadata = metadata,
                    file = file,
                    fileFetch = fileFetch,
                    bodyItems = bodyItems,
                    fetch = fetch,
                    slots = slots,
                    blockContext = blockContext,
                    onOpenTag = onOpenTag
                )
            }
        }
    }
}

@Suppress("LongParameterList")
private fun LazyListScope.noteCoverItem(
    store: NotePageStore,
    coverValue: NoteCoverValue,
    syncPasses: Int,
    topChromeHeight: Dp,
    openUrl: (String) -> Unit,
    onCoverMeasured: (widthPx: Int, heightPx: Int) -> Unit,
    onCoverToneChanged: (NoteCoverToneSample?) -> Unit
) {
    item(key = "__note_cover__", contentType = "note_cover") {
        NoteCoverBand(
            cover = coverValue,
            noteId = store.route.id,
            reader = store.reader,
            filler = store.filler,
            reachability = store.reachability,
            imagesDir = store.imagesDir,
            syncPasses = syncPasses,
            topBleed = topChromeHeight,
            integrityCache = store.integrityCache,
            mapping = store.mapping(),
            openUrl = openUrl,
            onToneChanged = onCoverToneChanged,
            modifier = Modifier.onSizeChanged { size -> onCoverMeasured(size.width, size.height) }
        )
    }
}

@Suppress("LongParameterList")
private fun LazyListScope.notePhaseItems(
    store: NotePageStore,
    phase: NotePhase,
    metadata: NoteMetadata?,
    file: NoteFile?,
    fileFetch: BodyFetch,
    bodyItems: List<NoteBodyItem>,
    fetch: BodyFetch,
    slots: NotePageSlots,
    blockContext: BlockContext,
    onOpenTag: ((String) -> Unit)?
) {
    when (phase) {
        NotePhase.Loading -> item(key = "__note_loading__") { NoteLoadingRow() }

        NotePhase.Missing -> readingItem(key = "__note_missing__", contentType = "note_missing") { NoteMissingNotice() }

        is NotePhase.Unreadable -> item(key = "__note_unreadable__") {
            NoteUnreadableRow(error = phase.error, onRetry = { store.launchAction { reload() } })
        }

        is NotePhase.Ready -> {
            val preview = NoteBodyPreview.of(phase.detail.body)
            notePageContent(
                store = store,
                state =
                    NotePageContentState(
                        detail = phase.detail,
                        metadata = metadata,
                        file = file,
                        fileFetch = fileFetch,
                        bodyItems = bodyItems,
                        fetch = fetch,
                        showsPreview = store.showsPreview(preview),
                        canFetchBody = store.canFetchBody
                    ),
                slots = slots,
                blockContext = blockContext,
                onOpenTag = onOpenTag,
                onDownloadBody = { store.launchAction { fetchBody() } },
                onRetryFile = { store.launchAction { fetchFile() } }
            )
        }
    }
}
