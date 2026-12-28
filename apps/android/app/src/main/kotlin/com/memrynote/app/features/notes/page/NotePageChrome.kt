package com.memrynote.app.features.notes.page

import android.app.Activity
import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.content.ContextWrapper
import android.content.Intent
import android.net.Uri
import android.os.Build
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.sizeIn
import androidx.compose.foundation.lazy.LazyListState
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.FilledTonalIconButton
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButtonDefaults
import androidx.compose.material3.SnackbarHostState
import androidx.compose.material3.Text
import androidx.compose.material3.TopAppBar
import androidx.compose.material3.TopAppBarDefaults
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.derivedStateOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.layout.onSizeChanged
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.unit.dp
import androidx.core.view.WindowCompat
import com.memrynote.app.R
import com.memrynote.app.core.Log
import com.memrynote.app.core.UserFacingError
import com.memrynote.app.design.BackNavigationIcon
import com.memrynote.app.design.ErrorNotice
import com.memrynote.app.design.LocalMemryDark
import com.memrynote.app.design.MemryButton
import com.memrynote.app.design.MemryButtonKind
import com.memrynote.app.design.MemryIcons
import com.memrynote.app.design.Tokens
import com.memrynote.app.design.readingColumn
import com.memrynote.app.features.notes.NoteRoute
import java.io.IOException
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

private val LOADING_SPINNER_SIZE = 20.dp
private val LOADING_SPINNER_STROKE = 2.dp

@OptIn(ExperimentalMaterial3Api::class)
@Suppress("LongParameterList")
@Composable
internal fun NotePageTopBar(
    store: NotePageStore,
    slots: NotePageSlots,
    isReady: Boolean,
    isFavorite: Boolean,
    isFullWidth: Boolean,
    overCover: Boolean,
    menuCallbacks: NotePageMenuCallbacks,
    onBack: () -> Unit,
    onHeightMeasured: (Int) -> Unit,
    modifier: Modifier = Modifier
) {
    TopAppBar(
        title = {},
        navigationIcon = {
            if (overCover) {
                FilledTonalIconButton(
                    onClick = onBack,
                    modifier =
                        Modifier
                            .sizeIn(
                                minWidth = Tokens.Size.minimumHitArea,
                                minHeight = Tokens.Size.minimumHitArea
                            )
                            .testTag("nav.back"),
                    colors =
                        IconButtonDefaults.filledTonalIconButtonColors(
                            containerColor = Tokens.Canvas.surface.color.copy(alpha = COVER_BUTTON_ALPHA),
                            contentColor = Tokens.Text.primary.color
                        )
                ) {
                    Icon(
                        imageVector = MemryIcons.back,
                        contentDescription = stringResource(R.string.design_back)
                    )
                }
            } else {
                BackNavigationIcon(onClick = onBack)
            }
        },
        actions = {
            if (isReady) {
                NotePageMenuButton(
                    store = store,
                    slots = slots,
                    isFavorite = isFavorite,
                    isFullWidth = isFullWidth,
                    hasFolderPath = store.folderPath != null,
                    overCover = overCover,
                    callbacks = menuCallbacks
                )
            }
        },
        colors =
            TopAppBarDefaults.topAppBarColors(
                containerColor = if (overCover) Color.Transparent else Tokens.Canvas.background.color
            ),
        modifier = modifier.onSizeChanged { onHeightMeasured(it.height) }
    )
}

@Composable
internal fun NoteLoadingRow(modifier: Modifier = Modifier) {
    Row(
        modifier =
            modifier
                .fillMaxWidth()
                .padding(horizontal = Tokens.Space.screenInline)
                .readingColumn()
                .testTag("note.loading"),
        horizontalArrangement = Arrangement.spacedBy(Tokens.Space.small),
        verticalAlignment = Alignment.CenterVertically
    ) {
        CircularProgressIndicator(
            modifier = Modifier.size(LOADING_SPINNER_SIZE),
            strokeWidth = LOADING_SPINNER_STROKE,
            color = Tokens.Text.secondary.color
        )
        Text(
            text = stringResource(R.string.notes_reading_note),
            style = Tokens.Typography.supporting.style,
            color = Tokens.Text.secondary.color
        )
    }
}

@Composable
internal fun NoteUnreadableRow(error: UserFacingError, onRetry: () -> Unit, modifier: Modifier = Modifier) {
    Column(
        modifier =
            modifier
                .fillMaxWidth()
                .padding(horizontal = Tokens.Space.screenInline)
                .readingColumn()
                .testTag("note.unreadable"),
        verticalArrangement = Arrangement.spacedBy(Tokens.Space.medium)
    ) {
        ErrorNotice(error = error, code = null)
        MemryButton(
            kind = MemryButtonKind.SECONDARY,
            onClick = onRetry,
            modifier = Modifier.testTag("note.retry")
        ) {
            Text(text = stringResource(R.string.notes_try_again))
        }
    }
}

@Suppress("LongParameterList")
@Composable
internal fun ApplyCoverStatusBarTone(
    toneSample: NoteCoverToneSample?,
    underStatusBar: Boolean,
    listState: LazyListState,
    stripPx: Float,
    bandWidthPx: Float,
    bandHeightPx: Float
) {
    val view = LocalView.current
    val darkTheme = LocalMemryDark.current
    val lightIcons by remember(toneSample, underStatusBar, listState, stripPx, bandWidthPx, bandHeightPx) {
        derivedStateOf {
            val scrolledPx =
                if (listState.firstVisibleItemIndex == 0) {
                    listState.firstVisibleItemScrollOffset.toFloat()
                } else {
                    0f
                }
            val luminance =
                toneSample?.let { sample ->
                    if (bandWidthPx > 0f && bandHeightPx > 0f) {
                        sample.tone.luminance(stripPx, scrolledPx, bandWidthPx, bandHeightPx, sample.focus)
                    } else {
                        null
                    }
                }
            NoteCoverTone.prefersLightStatusBarAppearance(luminance, underStatusBar)
        }
    }

    DisposableEffect(view, darkTheme, lightIcons) {
        val window = view.context.findActivity()?.window
        val controller = window?.let { WindowCompat.getInsetsController(it, view) }
        val targetLight = lightIcons ?: !darkTheme
        controller?.isAppearanceLightStatusBars = targetLight
        onDispose {
            controller?.isAppearanceLightStatusBars = !darkTheme
        }
    }
}

internal fun suggestedExportFilename(title: String): String {
    val sanitized = title.trim().replace('/', '-').replace(':', '-')
    return if (sanitized.isEmpty()) "Untitled.txt" else "$sanitized.txt"
}

internal fun shareNoteText(context: Context, title: String, contents: String) {
    val intent =
        Intent(Intent.ACTION_SEND).apply {
            type = "text/plain"
            putExtra(Intent.EXTRA_SUBJECT, title)
            putExtra(Intent.EXTRA_TEXT, contents)
        }
    context.startActivity(Intent.createChooser(intent, null))
}

internal fun copyNoteFolderPath(
    context: Context,
    folderPath: String?,
    store: NotePageStore,
    snackbarHostState: SnackbarHostState,
    copiedMessage: String
) {
    if (folderPath == null) return
    val clipboard = context.getSystemService(ClipboardManager::class.java)
    clipboard?.setPrimaryClip(ClipData.newPlainText(folderPath, folderPath))
    if (Build.VERSION.SDK_INT <= Build.VERSION_CODES.S_V2) {
        store.scope.launch { snackbarHostState.showSnackbar(copiedMessage) }
    }
}

@Suppress("LongParameterList")
internal fun writeExportedNote(
    context: Context,
    uri: Uri,
    contents: String,
    store: NotePageStore,
    snackbarHostState: SnackbarHostState,
    failedMessage: String,
    ioDispatcher: CoroutineDispatcher = Dispatchers.IO
) {
    store.scope.launch {
        val ok =
            withContext(ioDispatcher) {
                try {
                    context.contentResolver.openOutputStream(uri)?.use { stream ->
                        stream.write(contents.toByteArray(Charsets.UTF_8))
                    } != null
                } catch (_: IOException) {
                    false
                } catch (_: SecurityException) {
                    false
                }
            }
        if (!ok) {
            Log.storage.error("a note could not be exported")
            snackbarHostState.showSnackbar(failedMessage)
        }
    }
}

@Suppress("LongParameterList")
@Composable
internal fun NotePageTopOverlay(
    finding: Boolean,
    findQuery: String,
    findMatches: List<NoteMatch>,
    clampedMatchIndex: Int,
    blocks: List<com.memrynote.core.Block>,
    store: NotePageStore,
    onScrollToBlock: (Int) -> Unit,
    slots: NotePageSlots,
    isReady: Boolean,
    isFavorite: Boolean,
    isFullWidth: Boolean,
    overCover: Boolean,
    menuCallbacks: NotePageMenuCallbacks,
    onBack: () -> Unit,
    onHeightMeasured: (Int) -> Unit,
    onFindQueryChange: (String) -> Unit,
    onFindIndexChange: (Int) -> Unit,
    onCloseFind: () -> Unit,
    modifier: Modifier = Modifier
) {
    if (finding) {
        FindBar(
            query = findQuery,
            matchCount = findMatches.size,
            currentMatch = clampedMatchIndex,
            onQueryChange = { next ->
                onFindQueryChange(next)
                onFindIndexChange(0)
                NoteFind.matches(next, blocks).firstOrNull()?.let { match -> onScrollToBlock(match.blockIndex) }
            },
            onPrevious = {
                if (findMatches.isNotEmpty()) {
                    val prev = if (clampedMatchIndex == 0) findMatches.lastIndex else clampedMatchIndex - 1
                    onFindIndexChange(prev)
                    onScrollToBlock(findMatches[prev].blockIndex)
                }
            },
            onNext = {
                if (findMatches.isNotEmpty()) {
                    val next = (clampedMatchIndex + 1) % findMatches.size
                    onFindIndexChange(next)
                    onScrollToBlock(findMatches[next].blockIndex)
                }
            },
            onClose = onCloseFind,
            modifier = modifier
        )
    } else {
        NotePageTopBar(
            store = store,
            slots = slots,
            isReady = isReady,
            isFavorite = isFavorite,
            isFullWidth = isFullWidth,
            overCover = overCover,
            menuCallbacks = menuCallbacks,
            onBack = onBack,
            onHeightMeasured = onHeightMeasured,
            modifier = modifier
        )
    }
}

@Suppress("LongParameterList")
internal fun buildNotePageMenuCallbacks(
    context: Context,
    store: NotePageStore,
    actions: NotePageActions,
    isFullWidth: Boolean,
    untitledLabel: String,
    duplicateSuffix: String,
    pathCopiedMsg: String,
    snackbarHostState: SnackbarHostState,
    onFind: () -> Unit,
    onStartRename: () -> Unit,
    onStartMove: () -> Unit,
    onStartChangeIcon: () -> Unit,
    onStartDelete: () -> Unit,
    onExport: () -> Unit,
    onOpenNote: (NoteRoute) -> Unit
): NotePageMenuCallbacks = NotePageMenuCallbacks(
    onFind = onFind,
    onToggleFavorite = if (actions.canWrite) ({ actions.launch { toggleFavorite() } }) else null,
    onRename = if (actions.canWrite) onStartRename else null,
    onDuplicate =
        if (actions.canWrite) {
            {
                val base = store.title.ifEmpty { untitledLabel }
                actions.launch {
                    duplicate("$base $duplicateSuffix")?.let { copyId -> onOpenNote(NoteRoute(copyId)) }
                }
            }
        } else {
            null
        },
    onMove = if (actions.canWrite) onStartMove else null,
    onChangeIcon = if (actions.canWrite) onStartChangeIcon else null,
    onToggleFullWidth =
        if (actions.canWrite) {
            { actions.launch { if (toggleFullWidth(isFullWidth)) store.reload() } }
        } else {
            null
        },
    onShare = {
        val exported = store.export(untitledLabel)
        shareNoteText(context, exported.title, exported.contents)
    },
    onExport = onExport,
    onCopyPath = { copyNoteFolderPath(context, store.folderPath, store, snackbarHostState, pathCopiedMsg) },
    onDelete = if (actions.canWrite) onStartDelete else null
)

private tailrec fun Context.findActivity(): Activity? = when (this) {
    is Activity -> this
    is ContextWrapper -> baseContext.findActivity()
    else -> null
}
