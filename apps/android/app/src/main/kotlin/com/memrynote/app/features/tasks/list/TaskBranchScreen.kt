package com.memrynote.app.features.tasks.list

import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.sizeIn
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.Scaffold
import androidx.compose.material3.SnackbarHostState
import androidx.compose.material3.Text
import androidx.compose.material3.TopAppBar
import androidx.compose.material3.TopAppBarDefaults
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.style.TextOverflow
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.memrynote.app.R
import com.memrynote.app.app.rememberRestoredLazyListState
import com.memrynote.app.design.EmptyState
import com.memrynote.app.design.MemryIcons
import com.memrynote.app.design.Tokens
import com.memrynote.app.design.UndoSnackbarHost
import com.memrynote.app.features.tasks.store.TasksStore
import com.memrynote.app.features.tasks.store.canAddSubtask
import com.memrynote.app.features.tasks.store.ensureTaskLoaded
import com.memrynote.app.features.tasks.store.rowSubtaskCounts
import com.memrynote.app.features.tasks.store.treeChildren
import com.memrynote.app.features.tasks.store.treeRows
import com.memrynote.app.features.tasks.subtasks.SubtaskAddField
import com.memrynote.app.features.tasks.subtasks.TasksPrompts
import com.memrynote.app.features.tasks.ui.TasksToastEffect

@OptIn(ExperimentalMaterial3Api::class)
@Suppress("LongMethod")
@Composable
fun TaskBranchScreen(
    parentId: String,
    store: TasksStore,
    onBack: () -> Unit,
    onOpenTask: (String) -> Unit,
    onOpenBranch: (String) -> Unit
) {
    val data by store.data.collectAsStateWithLifecycle()
    val hasLoaded by store.hasLoaded.collectAsStateWithLifecycle()
    var loadFinished by remember(parentId) { mutableStateOf(false) }

    LaunchedEffect(parentId) {
        store.ensureTaskLoaded(parentId)
        loadFinished = true
    }

    val parent = data.items[parentId]
    val listState = rememberRestoredLazyListState(name = "tasks.branch.$parentId", ready = hasLoaded)
    val snackbarHostState = remember { SnackbarHostState() }
    TasksToastEffect(store = store, hostState = snackbarHostState)

    Scaffold(
        modifier = Modifier.fillMaxSize().testTag("tasks.branch.screen"),
        containerColor = Tokens.Canvas.background.color,
        snackbarHost = { UndoSnackbarHost(hostState = snackbarHostState, tag = "tasks.toast") },
        topBar = {
            TopAppBar(
                title = {
                    Text(
                        text = parent?.title.orEmpty(),
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis
                    )
                },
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
                colors = TopAppBarDefaults.topAppBarColors(containerColor = Tokens.Canvas.background.color)
            )
        }
    ) { padding ->
        when {
            !loadFinished && !hasLoaded -> {
                Box(modifier = Modifier.fillMaxSize().padding(padding), contentAlignment = Alignment.Center) {
                    CircularProgressIndicator(color = Tokens.Tint.base.color)
                }
            }

            parent == null -> {
                EmptyState(
                    icon = MemryIcons.tasks,
                    title = stringResource(R.string.tasks_detail_missing_title),
                    body = stringResource(R.string.tasks_detail_missing_detail),
                    modifier = Modifier.padding(padding).testTag("tasks.branch.missing")
                )
            }

            else -> {
                val (done, total) = remember(data.version, parent.id) { store.rowSubtaskCounts(parent) }
                val rows =
                    remember(data.version, parent.id) {
                        store.treeChildren(parent.id).flatMap { child -> store.treeRows(child.id, depth = 0) }
                    }
                LazyColumn(
                    state = listState,
                    modifier = Modifier.fillMaxSize().padding(padding).testTag("tasks.branch.list"),
                    contentPadding = PaddingValues(vertical = Tokens.Space.small)
                ) {
                    if (total > 0) {
                        item(key = "branch.progress") {
                            Text(
                                text = stringResource(R.string.tasks_subtask_count_label, done, total),
                                style = Tokens.Typography.supporting.style,
                                color = Tokens.Text.secondary.color,
                                modifier =
                                    Modifier
                                        .padding(horizontal = Tokens.Space.screenInline, vertical = Tokens.Space.small)
                                        .testTag("tasks.branch.progress")
                            )
                        }
                    }
                    items(rows, key = { "branch:${it.id}" }) { row ->
                        val item = data.items[row.id] ?: return@items
                        TaskRow(
                            task = item,
                            depth = row.depth,
                            store = store,
                            showsProject = false,
                            omitsDueDay = false,
                            onOpenTask = onOpenTask,
                            onOpenBranch = onOpenBranch,
                            onOpenPathTask = { _, id -> onOpenTask(id) }
                        )
                        HorizontalDivider(
                            color = Tokens.Line.border.color,
                            modifier = Modifier.padding(start = Tokens.Space.screenInline)
                        )
                    }
                    if (store.canAddSubtask(parent.id)) {
                        item(key = "branch.add") {
                            SubtaskAddField(
                                parent = parent,
                                store = store,
                                modifier = Modifier.padding(
                                    horizontal = Tokens.Space.small,
                                    vertical = Tokens.Space.small
                                )
                            )
                        }
                    }
                }
            }
        }
    }

    TasksPrompts(store = store)
}
