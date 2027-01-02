package com.memrynote.app.features.tasks.detail

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.sizeIn
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.Scaffold
import androidx.compose.material3.SnackbarHostState
import androidx.compose.material3.TopAppBar
import androidx.compose.material3.TopAppBarDefaults
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.input.key.onPreviewKeyEvent
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.memrynote.app.R
import com.memrynote.app.app.rememberRestoredLazyListState
import com.memrynote.app.design.EmptyState
import com.memrynote.app.design.ErrorNotice
import com.memrynote.app.design.MemryIcons
import com.memrynote.app.design.Tokens
import com.memrynote.app.design.UndoSnackbarHost
import com.memrynote.app.design.rememberReorderState
import com.memrynote.app.features.tasks.dates.TaskDateSheet
import com.memrynote.app.features.tasks.dates.TaskWhenSheet
import com.memrynote.app.features.tasks.dates.TaskWhenTarget
import com.memrynote.app.features.tasks.store.TasksStore
import com.memrynote.app.features.tasks.store.canAddSubtask
import com.memrynote.app.features.tasks.store.detailSetStartDate
import com.memrynote.app.features.tasks.store.ensureTaskLoaded
import com.memrynote.app.features.tasks.store.reorderSubtasks
import com.memrynote.app.features.tasks.store.subtasks
import com.memrynote.app.features.tasks.subtasks.SUBTASK_KEY_PREFIX
import com.memrynote.app.features.tasks.subtasks.TasksPrompts
import com.memrynote.app.features.tasks.subtasks.subtasksSection
import com.memrynote.app.features.tasks.ui.TasksToastEffect
import com.memrynote.app.features.tasks.ui.isUndoKeyEvent
import com.memrynote.core.TaskItem

private val DETAIL_MAX_WIDTH = 640.dp

@OptIn(ExperimentalMaterial3Api::class)
@Suppress("LongParameterList", "LongMethod", "CyclomaticComplexMethod")
@Composable
fun TaskDetailScreen(
    taskId: String,
    store: TasksStore,
    onBack: () -> Unit,
    onOpenTask: (String) -> Unit,
    onOpenNote: (String) -> Unit,
    onOpenJournalDay: ((String) -> Unit)?
) {
    val data by store.data.collectAsStateWithLifecycle()
    val hasLoaded by store.hasLoaded.collectAsStateWithLifecycle()
    val failure by store.failure.collectAsStateWithLifecycle()
    var loadFinished by remember(taskId) { mutableStateOf(false) }

    LaunchedEffect(taskId) {
        store.ensureTaskLoaded(taskId)
        loadFinished = true
    }

    val task = data.items[taskId]
    var deleteRequested by rememberSaveable(taskId) { mutableStateOf(false) }
    var popped by rememberSaveable(taskId) { mutableStateOf(false) }
    LaunchedEffect(task == null, deleteRequested) {
        if (task == null && deleteRequested && !popped) {
            popped = true
            onBack()
        }
    }

    val snackbarHostState = remember { SnackbarHostState() }
    TasksToastEffect(store = store, hostState = snackbarHostState)

    var showStartDate by rememberSaveable(taskId) { mutableStateOf(false) }
    var showWhenSheet by rememberSaveable(taskId) { mutableStateOf(false) }
    var showActivity by rememberSaveable(taskId) { mutableStateOf(false) }
    var showTagsSheet by rememberSaveable(taskId) { mutableStateOf(false) }
    var showRelatedPicker by rememberSaveable(taskId) { mutableStateOf(false) }

    Scaffold(
        modifier =
            Modifier
                .fillMaxSize()
                .onPreviewKeyEvent { event ->
                    if (isUndoKeyEvent(event)) {
                        store.launchAction { undoFromToast(viaKeyboard = true) }
                        true
                    } else {
                        false
                    }
                }
                .testTag("tasks.detail.screen"),
        containerColor = Tokens.Canvas.background.color,
        snackbarHost = { UndoSnackbarHost(hostState = snackbarHostState, tag = "tasks.toast") },
        topBar = {
            TopAppBar(
                title = {},
                navigationIcon = {
                    IconButton(
                        onClick = onBack,
                        modifier =
                            Modifier.sizeIn(
                                minWidth = Tokens.Size.minimumHitArea,
                                minHeight = Tokens.Size.minimumHitArea
                            )
                    ) {
                        Icon(
                            imageVector = MemryIcons.back,
                            contentDescription = stringResource(R.string.design_back),
                            tint = Tokens.Text.primary.color
                        )
                    }
                },
                actions = {
                    if (task != null) {
                        TaskDetailMenu(
                            task = task,
                            store = store,
                            onActivity = { showActivity = true },
                            onDeleteRequested = { deleteRequested = it }
                        )
                    }
                },
                colors = TopAppBarDefaults.topAppBarColors(containerColor = Tokens.Canvas.background.color)
            )
        }
    ) { padding ->
        Box(
            modifier = Modifier.fillMaxSize().padding(padding),
            contentAlignment = Alignment.TopCenter
        ) {
            when {
                !loadFinished && !hasLoaded -> {
                    Box(modifier = Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
                        CircularProgressIndicator(color = Tokens.Tint.base.color)
                    }
                }

                task == null -> {
                    EmptyState(
                        icon = MemryIcons.tasks,
                        title = stringResource(R.string.tasks_detail_missing_title),
                        body = stringResource(R.string.tasks_detail_missing_detail),
                        modifier = Modifier.testTag("tasks.detail.missing")
                    )
                }

                else -> {
                    TaskDetailBody(
                        task = task,
                        dataVersion = data.version,
                        failure = failure,
                        hasLoaded = hasLoaded,
                        store = store,
                        onOpenTask = onOpenTask,
                        onOpenNote = onOpenNote,
                        onOpenJournalDay = onOpenJournalDay,
                        onOpenStartDate = { showStartDate = true },
                        onOpenWhenSheet = { showWhenSheet = true },
                        onOpenTagsSheet = { showTagsSheet = true },
                        onActivity = { showActivity = true },
                        onOpenRelatedPicker = { showRelatedPicker = true }
                    )
                }
            }
        }
    }

    if (task != null) {
        if (showActivity) TaskActivitySheet(store, task) { showActivity = false }
        if (showStartDate) {
            TaskDateSheet(
                title = stringResource(R.string.tasks_detail_field_start_date),
                date = task.startDate,
                time = null,
                allowsTime = false,
                store = store,
                onDismiss = { showStartDate = false },
                onCommit = { date, _ -> store.launchAction { detailSetStartDate(task, date) } }
            )
        }
        if (showWhenSheet) {
            TaskWhenSheet(
                store = store,
                target = TaskWhenTarget.Task(task),
                onDismiss = { showWhenSheet = false }
            )
        }
        if (showTagsSheet) {
            TaskTagsSheet(
                task = task,
                store = store,
                onDismiss = { showTagsSheet = false }
            )
        }
        if (showRelatedPicker) {
            TaskRelatedPickerSheet(
                task = task,
                store = store,
                onDismiss = { showRelatedPicker = false }
            )
        }
    }

    TasksPrompts(
        store = store,
        onDeleteParentConfirmed = { id ->
            if (id == taskId) {
                deleteRequested = true
            }
        }
    )
}

@Suppress("LongParameterList", "LongMethod")
@Composable
private fun TaskDetailBody(
    task: TaskItem,
    dataVersion: Long,
    failure: com.memrynote.app.core.UserFacingError?,
    hasLoaded: Boolean,
    store: TasksStore,
    onOpenTask: (String) -> Unit,
    onOpenNote: (String) -> Unit,
    onOpenJournalDay: ((String) -> Unit)?,
    onOpenStartDate: () -> Unit,
    onOpenWhenSheet: () -> Unit,
    onOpenTagsSheet: () -> Unit,
    onActivity: () -> Unit,
    onOpenRelatedPicker: () -> Unit
) {
    val listState = rememberRestoredLazyListState(name = "tasks.detail.${task.id}", ready = hasLoaded)
    val storeSubtasks = remember(dataVersion, task.id) { store.subtasks(task.id) }
    var orderedSubtasks by remember(task.id) { mutableStateOf(storeSubtasks) }
    LaunchedEffect(storeSubtasks) {
        orderedSubtasks = storeSubtasks
    }
    val reorderState =
        rememberReorderState(
            listState = listState,
            onMove = { fromKey, toKey ->
                val fromId = (fromKey as? String)?.removePrefix(SUBTASK_KEY_PREFIX) ?: return@rememberReorderState
                val toId = (toKey as? String)?.removePrefix(SUBTASK_KEY_PREFIX) ?: return@rememberReorderState
                val current = orderedSubtasks.toMutableList()
                val fromIdx = current.indexOfFirst { it.id == fromId }
                val toIdx = current.indexOfFirst { it.id == toId }
                if (fromIdx >= 0 && toIdx >= 0 && fromIdx != toIdx) {
                    current.add(toIdx, current.removeAt(fromIdx))
                    orderedSubtasks = current
                }
            },
            onDrop = {
                val ids = orderedSubtasks.map { it.id }
                store.launchAction { reorderSubtasks(ids) }
            }
        )

    LazyColumn(
        state = listState,
        modifier = Modifier.widthIn(max = DETAIL_MAX_WIDTH).fillMaxSize(),
        contentPadding =
            PaddingValues(
                horizontal = Tokens.Space.screenInline,
                vertical = Tokens.Space.small
            ),
        verticalArrangement = Arrangement.spacedBy(Tokens.Space.small)
    ) {
        if (failure != null) {
            item(key = "detail.error") {
                ErrorNotice(error = failure)
            }
        }
        item(key = "detail.header") {
            TaskDetailHeader(task = task, store = store)
        }
        item(key = "detail.properties") {
            TaskDetailProperties(
                task = task,
                store = store,
                onOpenStartDate = onOpenStartDate,
                onOpenWhenSheet = onOpenWhenSheet,
                onOpenTagsSheet = onOpenTagsSheet,
                onOpenRelatedPicker = onOpenRelatedPicker,
                onOpenParent = onOpenTask
            )
        }
        item(key = "detail.divider.desc") {
            HorizontalDivider(color = Tokens.Line.border.color)
        }
        item(key = "detail.description") {
            TaskDescriptionSection(task = task, store = store)
        }
        subtasksSection(
            parent = task,
            subtasks = orderedSubtasks,
            canAddSubtask = store.canAddSubtask(task.id),
            reorderState = reorderState,
            store = store,
            onOpenSubtask = onOpenTask
        )
        item(key = "detail.related") {
            TaskRelatedSection(
                task = task,
                dataVersion = dataVersion,
                store = store,
                onOpenNote = onOpenNote,
                onOpenJournalDay = onOpenJournalDay
            )
        }
        item(key = "detail.footer") {
            HorizontalDivider(
                color = Tokens.Line.border.color,
                modifier = Modifier.fillMaxWidth().padding(top = Tokens.Space.medium)
            )
            TaskDetailFooter(task = task, store = store, onActivity = onActivity)
        }
    }
}
