package com.memrynote.app.features.notes.page

import androidx.activity.compose.BackHandler
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.statusBars
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.material3.Scaffold
import androidx.compose.material3.SnackbarHost
import androidx.compose.material3.SnackbarHostState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.derivedStateOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.memrynote.app.R
import com.memrynote.app.app.rememberRestoredLazyListState
import com.memrynote.app.core.links.ExternalLinks
import com.memrynote.app.design.Tokens
import com.memrynote.app.design.rememberReduceMotion
import com.memrynote.app.features.folders.VaultOutline
import com.memrynote.app.features.notes.NoteRoute
import com.memrynote.app.features.notes.NotesTelemetry
import com.memrynote.app.features.notes.blocks.BlockContext
import com.memrynote.app.features.notes.blocks.NoteBlockList
import com.memrynote.app.features.notes.blocks.NoteBodyIndex
import com.memrynote.app.features.settings.EditorWidth
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.SharedFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.launch

private val TOP_BAR_FALLBACK_HEIGHT = 64.dp

@Suppress("LongParameterList", "LongMethod", "CyclomaticComplexMethod")
@Composable
fun NotePageScreen(
    store: NotePageStore,
    actions: NotePageActions,
    slots: NotePageSlots,
    searchFindRequests: SearchFindRequests,
    syncPasses: StateFlow<Int>,
    firstSyncLanded: StateFlow<Int>,
    bodyLanded: SharedFlow<Unit>?,
    attachmentLanded: SharedFlow<Unit>?,
    onBack: () -> Unit,
    onOpenNote: (NoteRoute) -> Unit,
    modifier: Modifier = Modifier,
    editorWidth: StateFlow<EditorWidth> = remember { MutableStateFlow(EditorWidth.NORMAL) },
    moveOutline: StateFlow<VaultOutline?> = remember { MutableStateFlow(null) },
    onEnsureMoveOutline: () -> Unit = {},
    telemetry: NotesTelemetry = NotesTelemetry(telemetry = null),
    onOpenTag: ((String) -> Unit)? = null,
    onOpenJournalDay: ((String) -> Unit)? = null
) {
    val context = LocalContext.current
    val density = LocalDensity.current
    val reduceMotion = rememberReduceMotion()
    val snackbarHostState = remember { SnackbarHostState() }

    val phase by store.phase.collectAsStateWithLifecycle()
    val fetch by store.fetch.collectAsStateWithLifecycle()
    val file by store.file.collectAsStateWithLifecycle()
    val fileFetch by store.fileFetch.collectAsStateWithLifecycle()
    val blocks by store.blocks.collectAsStateWithLifecycle()
    val blocksRead by store.blocksRead.collectAsStateWithLifecycle()
    val blocksWalked by store.blocksWalked.collectAsStateWithLifecycle()
    val tables by store.tables.collectAsStateWithLifecycle()
    val attachments by store.attachments.collectAsStateWithLifecycle()
    val attachmentFetches by store.attachmentFetches.collectAsStateWithLifecycle()
    val attachmentReloadGeneration by store.attachmentReloadGeneration.collectAsStateWithLifecycle()
    val metadata by store.metadata.collectAsStateWithLifecycle()
    val taskCards by store.taskCards.collectAsStateWithLifecycle()
    val tagColors by store.tagColors.collectAsStateWithLifecycle()
    val vaultNotes by store.vaultNotes.collectAsStateWithLifecycle()

    val isFavorite by actions.isFavorite.collectAsStateWithLifecycle()
    val fullWidthOverride by actions.fullWidth.collectAsStateWithLifecycle()
    val actionStatus by actions.status.collectAsStateWithLifecycle()
    val currentEditorWidth by editorWidth.collectAsStateWithLifecycle()
    val currentMoveOutline by moveOutline.collectAsStateWithLifecycle()
    val currentSyncPasses by syncPasses.collectAsStateWithLifecycle()
    val currentFirstSyncLanded by firstSyncLanded.collectAsStateWithLifecycle()
    val isFullWidth = currentEditorWidth.isFull(override = fullWidthOverride)

    val listState =
        if (store.route.heading != null) {
            rememberLazyListState()
        } else {
            rememberRestoredLazyListState(
                name = "note.${store.route.id}",
                ready = phase != NotePhase.Loading
            )
        }

    var flippedList by rememberSaveable(store.route.id) { mutableStateOf(emptyList<String>()) }
    val flippedSet = remember(flippedList) { flippedList.toSet() }
    var previousBlocks by remember(store.route.id) { mutableStateOf(blocks) }
    LaunchedEffect(blocks) {
        if (previousBlocks !== blocks) {
            flippedList = NoteBlockList.flipped(flippedSet, previousBlocks, blocks).toList()
            previousBlocks = blocks
        }
    }

    var finding by rememberSaveable(store.route.id) { mutableStateOf(false) }
    var findQuery by rememberSaveable(store.route.id) { mutableStateOf("") }
    var findMatchIndex by rememberSaveable(store.route.id) { mutableIntStateOf(0) }
    var renaming by rememberSaveable(store.route.id) { mutableStateOf(false) }
    var renameDraft by rememberSaveable(store.route.id) { mutableStateOf("") }
    var confirmingDelete by rememberSaveable(store.route.id) { mutableStateOf(false) }
    var moving by rememberSaveable(store.route.id) { mutableStateOf(false) }
    var choosingIcon by rememberSaveable(store.route.id) { mutableStateOf(false) }
    var brokenLinkTitle by rememberSaveable(store.route.id) { mutableStateOf<String?>(null) }

    val coverValue =
        remember(phase, metadata?.coverJson) {
            if (phase is NotePhase.Ready) NoteCoverValue.of(metadata?.coverJson) else null
        }
    var coverTone by remember(coverValue?.ref) { mutableStateOf<NoteCoverToneSample?>(null) }
    var coverHeightPx by remember { mutableIntStateOf(0) }
    var coverWidthPx by remember { mutableIntStateOf(0) }
    var topBarHeightPx by remember { mutableIntStateOf(with(density) { TOP_BAR_FALLBACK_HEIGHT.roundToPx() }) }
    val statusBarHeightPx = WindowInsets.statusBars.getTop(density)
    val topChromeHeight = with(density) { (topBarHeightPx + statusBarHeightPx).toDp() }

    val coverUnderBar by remember(coverValue != null, coverHeightPx, topBarHeightPx, statusBarHeightPx) {
        derivedStateOf {
            coverValue != null && listState.firstVisibleItemIndex == 0 &&
                listState.firstVisibleItemScrollOffset < (coverHeightPx - statusBarHeightPx).coerceAtLeast(1)
        }
    }
    val coverUnderStatusBar by remember(coverValue != null, coverHeightPx, statusBarHeightPx) {
        derivedStateOf {
            coverValue != null && listState.firstVisibleItemIndex == 0 &&
                listState.firstVisibleItemScrollOffset < coverHeightPx
        }
    }
    ApplyCoverStatusBarTone(
        toneSample = coverTone,
        underStatusBar = coverUnderStatusBar && !finding,
        listState = listState,
        stripPx = statusBarHeightPx.toFloat(),
        bandWidthPx = coverWidthPx.toFloat(),
        bandHeightPx = coverHeightPx.toFloat()
    )

    val rows = remember(blocks, flippedSet) { NoteBlockList.rows(blocks, flipped = flippedSet) }
    val bodyItems = remember(rows, slots.layout) { slots.layout.items(rows) }
    val bodyIndex = remember(bodyItems) { NoteBodyIndex(bodyItems) }
    val readyDetail = (phase as? NotePhase.Ready)?.detail
    val bodyStartOffset =
        remember(coverValue != null, metadata != null, file != null, bodyItems.isEmpty(), blocksWalked, readyDetail) {
            val preview = readyDetail?.body?.let(NoteBodyPreview::of)
            val showsEmpty = file == null && bodyItems.isEmpty() && preview != null && store.showsPreview(preview)
            computeBodyStartOffset(coverValue != null, metadata != null, file != null, showsEmpty)
        }
    val scrollerTopInsetPx = topBarHeightPx + statusBarHeightPx + with(density) { Tokens.Space.small.roundToPx() }
    val scroller = remember(listState, bodyStartOffset, bodyIndex, reduceMotion, scrollerTopInsetPx) {
        NotePageScroller(listState, bodyStartOffset, bodyIndex, reduceMotion, scrollerTopInsetPx)
    }
    var scrollRequest by remember(store.route.id) { mutableStateOf<Pair<Int, Int>?>(null) }
    val requestScrollToBlock: (Int) -> Unit = { idx -> scrollRequest = ((scrollRequest?.first ?: 0) + 1) to idx }
    LaunchedEffect(scrollRequest) { scrollRequest?.let { (_, idx) -> scroller.scrollToBlock(idx) } }

    val findMatches = remember(findQuery, blocks) { if (finding) NoteFind.matches(findQuery, blocks) else emptyList() }
    val clampedMatchIndex = if (findMatches.isEmpty()) 0 else findMatchIndex.coerceIn(0, findMatches.lastIndex)

    BackHandler(enabled = finding) {
        finding = false
        findQuery = ""
        findMatchIndex = 0
    }

    NotePageEffects(
        store = store,
        actions = actions,
        searchFindRequests = searchFindRequests,
        syncPasses = currentSyncPasses,
        firstSyncLanded = currentFirstSyncLanded,
        bodyLanded = bodyLanded,
        attachmentLanded = attachmentLanded,
        blocks = blocks,
        blocksRead = blocksRead,
        scroller = scroller,
        telemetry = telemetry,
        onOpenSearchFind = { query, blockIndex ->
            findQuery = query
            findMatchIndex = 0
            finding = true
            requestScrollToBlock(blockIndex)
        }
    )

    val untitledLabel = stringResource(R.string.notes_untitled)
    val exportFailedMsg = stringResource(R.string.notes_export_failed)
    val linkRefusedMsg = stringResource(R.string.notes_link_no_app)
    val pathCopiedMsg = stringResource(R.string.notes_path_copied)
    val duplicateSuffix = stringResource(R.string.notes_duplicate_suffix)

    val exportLauncher =
        rememberLauncherForActivityResult(ActivityResultContracts.CreateDocument("text/plain")) { uri ->
            if (uri != null) {
                writeExportedNote(
                    context,
                    uri,
                    store.export(untitledLabel).contents,
                    store,
                    snackbarHostState,
                    exportFailedMsg
                )
            }
        }

    val openUrl: (String) -> Unit = { url ->
        if (!ExternalLinks.open(context, url)) {
            store.scope.launch { snackbarHostState.showSnackbar(linkRefusedMsg) }
        }
    }
    val openWikiTarget: (String) -> Unit = { target ->
        store.launchAction {
            when (val dest = wikiDestination(target)) {
                is WikiDestination.Note -> onOpenNote(dest.route)
                is WikiDestination.JournalDay -> onOpenJournalDay?.invoke(dest.date)
                null -> brokenLinkTitle = target
            }
        }
    }

    val titleExistsFn = remember(vaultNotes) { store.titleExists }
    val blockContext =
        BlockContext(
            noteId = store.route.id,
            renderers = slots.renderers,
            layout = slots.layout,
            textSlot = slots.textSlot,
            rowDecorator = slots.rowDecorator,
            openWikiTarget = openWikiTarget,
            openTag = onOpenTag,
            openUrl = openUrl,
            titleExists = titleExistsFn,
            tagColors = tagColors,
            tables = tables,
            attachments = attachments,
            attachmentFetches = attachmentFetches,
            attachmentReloadGeneration = attachmentReloadGeneration,
            retryAttachments = { store.launchAction { fetchWaitingAttachments(tryAgain = true) } },
            vaultImagesDir = store.imagesDir,
            integrityCache = store.integrityCache,
            taskCards = taskCards,
            inlineTransform = slots.inlineTransform,
            linkSource = store.reader,
            linkFiller = store.filler,
            linkReachability = store.reachability,
            syncPasses = currentSyncPasses,
            highlightedBlockIndex = if (finding) findMatches.getOrNull(clampedMatchIndex)?.blockIndex else null,
            onToggleBlock = { row ->
                val key = NoteBlockList.toggleKey(row.block, row.index)
                flippedList = if (key in flippedSet) (flippedSet - key).toList() else (flippedSet + key).toList()
            }
        )

    val menuCallbacks =
        buildNotePageMenuCallbacks(
            context = context,
            store = store,
            actions = actions,
            isFullWidth = isFullWidth,
            untitledLabel = untitledLabel,
            duplicateSuffix = duplicateSuffix,
            pathCopiedMsg = pathCopiedMsg,
            snackbarHostState = snackbarHostState,
            onFind = { finding = true },
            onStartRename = {
                renameDraft = store.title
                renaming = true
            },
            onStartMove = { moving = true },
            onStartChangeIcon = { choosingIcon = true },
            onStartDelete = { confirmingDelete = true },
            onExport = { exportLauncher.launch(suggestedExportFilename(store.title)) },
            onOpenNote = onOpenNote
        )

    Scaffold(
        modifier = modifier.fillMaxSize().testTag("note.read"),
        containerColor = Tokens.Canvas.background.color,
        snackbarHost = { SnackbarHost(hostState = snackbarHostState) },
        contentWindowInsets = WindowInsets(0)
    ) { innerPadding ->
        Box(modifier = Modifier.fillMaxSize().padding(innerPadding)) {
            NotePageBodyList(
                store = store,
                phase = phase,
                metadata = metadata,
                file = file,
                fileFetch = fileFetch,
                bodyItems = bodyItems,
                fetch = fetch,
                coverValue = coverValue,
                isFullWidth = isFullWidth,
                syncPasses = currentSyncPasses,
                topChromeHeight = topChromeHeight,
                listState = listState,
                slots = slots,
                blockContext = blockContext,
                openUrl = openUrl,
                onOpenTag = onOpenTag,
                onCoverMeasured = { w, h ->
                    coverWidthPx = w
                    coverHeightPx = h
                },
                onCoverToneChanged = { coverTone = it }
            )

            NotePageTopOverlay(
                finding = finding,
                findQuery = findQuery,
                findMatches = findMatches,
                clampedMatchIndex = clampedMatchIndex,
                blocks = blocks,
                store = store,
                onScrollToBlock = requestScrollToBlock,
                slots = slots,
                isReady = phase is NotePhase.Ready,
                isFavorite = isFavorite,
                isFullWidth = isFullWidth,
                overCover = coverUnderBar,
                menuCallbacks = menuCallbacks,
                onBack = onBack,
                onHeightMeasured = { topBarHeightPx = it },
                onFindQueryChange = { findQuery = it },
                onFindIndexChange = { findMatchIndex = it },
                onCloseFind = {
                    finding = false
                    findQuery = ""
                    findMatchIndex = 0
                },
                modifier = Modifier.align(Alignment.TopCenter)
            )
        }
    }

    NotePageDialogs(
        renaming = renaming,
        renameDraft = renameDraft,
        onRenameDraftChange = { renameDraft = it },
        onDismissRename = { renaming = false },
        onConfirmRename = {
            val nextTitle = renameDraft
            renaming = false
            if (nextTitle != store.title) {
                actions.launch { if (rename(nextTitle)) store.reload(refreshVault = true) }
            }
        },
        confirmingDelete = confirmingDelete,
        onDismissDelete = { confirmingDelete = false },
        onConfirmDelete = {
            confirmingDelete = false
            actions.launch { if (delete()) onBack() }
        },
        moving = moving,
        currentFolderPath = store.folderPath,
        moveOutline = currentMoveOutline,
        onEnsureMoveOutline = onEnsureMoveOutline,
        onSelectMoveFolder = { destination ->
            moving = false
            actions.launch { if (move(destination)) store.reload(refreshVault = true) }
        },
        onDismissMove = { moving = false },
        choosingIcon = choosingIcon,
        currentIcon = metadata?.icon,
        currentIconColor = metadata?.iconColor,
        onSelectIcon = { icon, color ->
            choosingIcon = false
            actions.launch { if (setIcon(icon, color)) store.reload(refreshVault = true) }
        },
        onDismissIcon = { choosingIcon = false },
        actionFailure = (actionStatus as? NoteActionStatus.Failed)?.error,
        onDismissFailure = actions::dismissFailure,
        brokenLinkTitle = brokenLinkTitle,
        onDismissBrokenLink = { brokenLinkTitle = null }
    )
}
