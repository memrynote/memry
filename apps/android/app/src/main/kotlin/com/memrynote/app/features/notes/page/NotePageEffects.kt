package com.memrynote.app.features.notes.page

import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.memrynote.app.features.notes.NotesTelemetry
import com.memrynote.core.Block
import kotlinx.coroutines.flow.SharedFlow

@Suppress("LongParameterList")
@Composable
internal fun NotePageEffects(
    store: NotePageStore,
    actions: NotePageActions,
    searchFindRequests: SearchFindRequests,
    syncPasses: Int,
    firstSyncLanded: Int,
    bodyLanded: SharedFlow<Unit>?,
    attachmentLanded: SharedFlow<Unit>?,
    blocks: List<Block>,
    blocksRead: Boolean,
    scroller: NotePageScroller,
    telemetry: NotesTelemetry,
    onOpenSearchFind: (query: String, blockIndex: Int) -> Unit
) {
    NotePageSyncEffects(
        store = store,
        actions = actions,
        syncPasses = syncPasses,
        firstSyncLanded = firstSyncLanded,
        bodyLanded = bodyLanded,
        attachmentLanded = attachmentLanded,
        telemetry = telemetry
    )
    NotePageNavigationEffects(
        store = store,
        searchFindRequests = searchFindRequests,
        blocks = blocks,
        blocksRead = blocksRead,
        scroller = scroller,
        onOpenSearchFind = onOpenSearchFind
    )
}

@Suppress("LongParameterList")
@Composable
private fun NotePageSyncEffects(
    store: NotePageStore,
    actions: NotePageActions,
    syncPasses: Int,
    firstSyncLanded: Int,
    bodyLanded: SharedFlow<Unit>?,
    attachmentLanded: SharedFlow<Unit>?,
    telemetry: NotesTelemetry
) {
    var reportedOpen by rememberSaveable(store.route.id) { mutableStateOf(false) }

    fun markOpenedIfReady() {
        if (!reportedOpen && store.phase.value is NotePhase.Ready) {
            reportedOpen = true
            telemetry.noteOpened()
        }
    }

    LaunchedEffect(store.route.id) {
        store.open()
        markOpenedIfReady()
        store.fetchWaitingAttachments()
    }

    LaunchedEffect(store.route.id, actions) {
        actions.loadFavorite()
    }

    LaunchedEffect(store.route.id, syncPasses) {
        actions.loadFullWidth()
        val reloaded = store.refreshFromRemote()
        markOpenedIfReady()
        if (reloaded) store.fetchWaitingAttachments()
    }

    LaunchedEffect(firstSyncLanded) {
        if (firstSyncLanded > 0 && store.phase.value is NotePhase.Missing) {
            store.reload()
            store.refreshFromRemote()
        }
    }

    LaunchedEffect(bodyLanded, store.route.id) {
        bodyLanded?.collect {
            if (store.phase.value is NotePhase.Ready) store.reload()
        }
    }

    LaunchedEffect(attachmentLanded, store.route.id) {
        attachmentLanded?.collect {
            store.refreshAttachments()
        }
    }
}

@Suppress("LongParameterList")
@Composable
private fun NotePageNavigationEffects(
    store: NotePageStore,
    searchFindRequests: SearchFindRequests,
    blocks: List<Block>,
    blocksRead: Boolean,
    scroller: NotePageScroller,
    onOpenSearchFind: (query: String, blockIndex: Int) -> Unit
) {
    var scrolledToHeading by rememberSaveable(store.route.id) { mutableStateOf(false) }
    var pendingSearchQuery by remember(store.route.id) { mutableStateOf<String?>(null) }

    LaunchedEffect(blocks, store.route.heading) {
        val heading = store.route.heading
        if (!scrolledToHeading && heading != null && blocks.isNotEmpty()) {
            scrolledToHeading = true
            WikiTargets.headingIndex(heading, blocks)?.let { idx -> scroller.scrollToBlock(idx) }
        }
    }

    val pendingRequest by searchFindRequests.pending.collectAsStateWithLifecycle()
    LaunchedEffect(pendingRequest, store.route.id) {
        searchFindRequests.take(FindTarget.Note(store.route.id))?.let { q -> pendingSearchQuery = q }
    }
    LaunchedEffect(pendingSearchQuery, blocks, blocksRead) {
        val query = pendingSearchQuery ?: return@LaunchedEffect
        when (val outcome = SearchFindOpening.resolve(query, blocks, blocksRead)) {
            SearchFindOpening.Waiting -> Unit

            SearchFindOpening.Top -> pendingSearchQuery = null

            is SearchFindOpening.Find -> {
                pendingSearchQuery = null
                onOpenSearchFind(outcome.query, outcome.blockIndex)
            }
        }
    }
}
