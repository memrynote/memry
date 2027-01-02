package com.memrynote.app.features.tasks.list

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.focusable
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyListState
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.FloatingActionButton
import androidx.compose.material3.Icon
import androidx.compose.material3.Scaffold
import androidx.compose.material3.SnackbarHostState
import androidx.compose.material3.TopAppBar
import androidx.compose.material3.TopAppBarDefaults
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.derivedStateOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.input.key.onPreviewKeyEvent
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.memrynote.app.R
import com.memrynote.app.app.rememberRestoredLazyListState
import com.memrynote.app.app.shell.QuickCaptureToolbarButton
import com.memrynote.app.app.shell.SwitchVaultToolbarButton
import com.memrynote.app.design.MemryIcons
import com.memrynote.app.design.Tokens
import com.memrynote.app.design.UndoSnackbarHost
import com.memrynote.app.features.tasks.composer.TaskComposerRequest
import com.memrynote.app.features.tasks.composer.TaskComposerSheet
import com.memrynote.app.features.tasks.filters.TaskFilterButton
import com.memrynote.app.features.tasks.kanban.TaskBoard
import com.memrynote.app.features.tasks.store.TasksStore
import com.memrynote.app.features.tasks.store.emptyStateDue
import com.memrynote.app.features.tasks.store.listSections
import com.memrynote.app.features.tasks.store.showsBoard
import com.memrynote.app.features.tasks.subtasks.TasksPrompts
import com.memrynote.app.features.tasks.ui.TasksToastEffect
import com.memrynote.app.features.tasks.ui.isUndoKeyEvent

private val COLLAPSE_SCROLL_THRESHOLD = 48.dp

@Composable
private fun SelectionNavigation(selection: TaskSelection, hideBar: (Any, Boolean) -> Unit) {
    DisposableEffect(selection, selection.selecting) {
        if (selection.selecting) hideBar(selection, true)
        onDispose { hideBar(selection, false) }
    }
    BackHandler(selection.selecting) { selection.finish() }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun LazyListState.ListToolbar(
    store: TasksStore,
    scope: () -> Unit,
    projects: () -> Unit,
    settings: () -> Unit,
    select: () -> Unit
) {
    val view by store.view.collectAsStateWithLifecycle()
    val density = LocalDensity.current
    val collapseThresholdPx = with(density) { COLLAPSE_SCROLL_THRESHOLD.roundToPx() }
    val collapsed by remember(this, collapseThresholdPx) {
        derivedStateOf {
            firstVisibleItemIndex > 0 || firstVisibleItemScrollOffset > collapseThresholdPx
        }
    }
    TopAppBar(
        title = {
            if (collapsed && !view.showsBoard) {
                TaskListCollapsedTitle(store = store, onOpenProjects = projects, onOpenScopeSheet = scope)
            }
        },
        navigationIcon = { SwitchVaultToolbarButton() },
        actions = {
            QuickCaptureToolbarButton()
            TaskFilterButton(store)
            TaskListMoreMenu(store, select, settings)
        },
        colors = TopAppBarDefaults.topAppBarColors(containerColor = Tokens.Canvas.background.color)
    )
}

@OptIn(ExperimentalMaterial3Api::class)
@Suppress("LongParameterList", "LongMethod")
@Composable
fun TaskListScreen(
    store: TasksStore,
    externalComposerRequest: TaskComposerRequest?,
    onExternalComposerConsumed: () -> Unit,
    onOpenTask: (String) -> Unit,
    onOpenBranch: (String) -> Unit,
    onOpenPathTask: (parentId: String, taskId: String) -> Unit,
    onOpenProjects: () -> Unit = {},
    onOpenSettings: () -> Unit = {},
    hideBar: (Any, Boolean) -> Unit = { _, _ -> }
) {
    val hasLoaded by store.hasLoaded.collectAsStateWithLifecycle()
    val listState = rememberRestoredLazyListState(name = "tasks.list", ready = hasLoaded)

    var composerRequest by rememberSaveable(stateSaver = TaskComposerRequest.NullableSaver) {
        mutableStateOf(null)
    }
    var composerDraftText by rememberSaveable { mutableStateOf("") }
    var showScopeSheet by rememberSaveable { mutableStateOf(false) }

    val view by store.view.collectAsStateWithLifecycle()
    val data by store.data.collectAsStateWithLifecycle()
    val scope = view.copy(collapsedGroups = emptySet())
    val selection = rememberSaveable(store.vaultId, scope, saver = TaskSelection.saver(store.vaultId)) {
        TaskSelection(store.vaultId)
    }
    val visible = data.result?.taskIds.orEmpty()
    LaunchedEffect(data.version, hasLoaded) {
        if (hasLoaded) selection.retain(data.items.keys)
    }
    val focus = remember { FocusRequester() }
    LaunchedEffect(selection.selecting) {
        if (selection.selecting) composerRequest = null
        focus.requestFocus()
    }
    SelectionNavigation(selection, hideBar)
    LaunchedEffect(externalComposerRequest) {
        if (externalComposerRequest != null) {
            selection.finish()
            composerRequest = externalComposerRequest
            onExternalComposerConsumed()
        }
    }

    val snackbarHostState = remember { SnackbarHostState() }
    TasksToastEffect(store = store, hostState = snackbarHostState)

    Scaffold(
        modifier =
            Modifier
                .fillMaxSize()
                .then(if (view.showsBoard) Modifier else Modifier.taskSelectionKeys(selection, store, visible))
                .focusRequester(focus)
                .focusable()
                .onPreviewKeyEvent { event ->
                    if (isUndoKeyEvent(event)) {
                        store.launchAction { undoFromToast(viaKeyboard = true) }
                        true
                    } else {
                        false
                    }
                }
                .testTag("tasks.screen"),
        containerColor = Tokens.Canvas.background.color,
        snackbarHost = { UndoSnackbarHost(hostState = snackbarHostState, tag = "tasks.toast") },
        topBar = {
            if (selection.selecting) {
                SelectionTopBar(selection, visible)
            } else {
                listState.ListToolbar(store, { showScopeSheet = true }, onOpenProjects, onOpenSettings) {
                    selection.begin()
                }
            }
        },
        bottomBar = {
            if (selection.selecting) TaskSelectionBar(selection, store)
        },
        floatingActionButton = {
            if (!selection.selecting) {
                FloatingActionButton(
                    onClick = { composerRequest = TaskComposerRequest() },
                    containerColor = Tokens.Tint.base.color,
                    contentColor = Tokens.Tint.foreground.color,
                    modifier = Modifier.testTag("tasks.addButton")
                ) {
                    Icon(
                        imageVector = MemryIcons.add,
                        contentDescription = stringResource(R.string.tasks_add_task)
                    )
                }
            }
        }
    ) { padding ->
        if (view.showsBoard) {
            TaskBoard(store, { showScopeSheet = true }, onOpenProjects, onOpenTask, Modifier.padding(padding))
        } else {
            TaskListBody(
                store = store,
                listState = listState,
                selection = selection,
                onOpenProjects = onOpenProjects,
                onOpenScopeSheet = { showScopeSheet = true },
                onOpenTask = onOpenTask,
                onOpenBranch = onOpenBranch,
                onOpenPathTask = onOpenPathTask,
                onAddTaskFromEmpty = {
                    composerRequest = TaskComposerRequest(dueDate = store.emptyStateDue())
                },
                modifier = Modifier.padding(padding)
            )
        }
    }

    val activeComposer = composerRequest
    if (activeComposer != null) {
        TaskComposerSheet(
            store = store,
            request = activeComposer,
            initialText = composerDraftText,
            onTextChanged = { composerDraftText = it },
            onDismiss = { composerRequest = null }
        )
    }

    if (showScopeSheet) {
        TaskListScopeSheet(
            store = store,
            onDismiss = { showScopeSheet = false }
        )
    }

    TasksPrompts(store = store)
}
