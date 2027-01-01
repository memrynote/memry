package com.memrynote.app.features.tasks

import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.memrynote.app.app.links.TasksTabName
import com.memrynote.app.app.shell.ShellNavigator
import com.memrynote.app.app.shell.VaultTab
import com.memrynote.app.core.UserFacingError
import com.memrynote.app.design.ErrorNotice
import com.memrynote.app.design.Tokens
import com.memrynote.app.features.tasks.composer.TaskComposerRequest
import com.memrynote.app.features.tasks.list.TaskListScreen
import com.memrynote.app.features.tasks.store.TasksStore
import com.memrynote.app.features.tasks.store.TasksTab
import com.memrynote.app.features.tasks.store.openSavedFilterLink
import com.memrynote.app.features.tasks.store.openTabLink

@Suppress("LongParameterList")
@Composable
fun TasksRootScreen(
    store: TasksStore?,
    initFailure: UserFacingError?,
    navigator: ShellNavigator,
    onOpenTask: (String) -> Unit,
    onOpenBranch: (String) -> Unit,
    onOpenPathTask: (parentId: String, taskId: String) -> Unit
) {
    if (store == null) {
        Box(
            modifier = Modifier.fillMaxSize().padding(Tokens.Space.screenInline),
            contentAlignment = Alignment.Center
        ) {
            if (initFailure != null) {
                ErrorNotice(error = initFailure)
            }
        }
        return
    }

    val selectedTab by navigator.selected.collectAsStateWithLifecycle()
    val requestedTab by navigator.requestedTasksTab.collectAsStateWithLifecycle()
    val requestedFilter by navigator.requestedTasksFilterId.collectAsStateWithLifecycle()
    val composerFlag by navigator.taskComposerRequested.collectAsStateWithLifecycle()
    var pendingComposer by remember { mutableStateOf<TaskComposerRequest?>(null) }

    LaunchedEffect(store) {
        store.loadIfNeeded()
    }

    LaunchedEffect(selectedTab) {
        if (selectedTab == VaultTab.TASKS && store.hasLoaded.value) {
            store.refresh()
        }
    }

    LaunchedEffect(requestedTab) {
        if (requestedTab != null) {
            val target = navigator.takeTasksTabRequest()
            if (target != null) {
                store.loadIfNeeded()
                store.openTabLink(target.toTasksTab())
            }
        }
    }

    LaunchedEffect(requestedFilter) {
        if (requestedFilter != null) {
            store.loadIfNeeded()
            requestedFilter?.let { filterId ->
                store.openSavedFilterLink(filterId)
                if (navigator.requestedTasksFilterId.value == filterId) navigator.takeTasksFilterRequest()
            }
        }
    }

    LaunchedEffect(composerFlag) {
        if (composerFlag && navigator.takeTaskComposerRequest()) {
            store.loadIfNeeded()
            pendingComposer = TaskComposerRequest()
        }
    }

    TaskListScreen(
        store = store,
        externalComposerRequest = pendingComposer,
        onExternalComposerConsumed = { pendingComposer = null },
        onOpenTask = onOpenTask,
        onOpenBranch = onOpenBranch,
        onOpenProjects = { navigator.push(ProjectsRoute) },
        onOpenSettings = { navigator.push(TaskSettingsRoute) },
        onOpenPathTask = onOpenPathTask
    )
}

internal fun TasksTabName.toTasksTab(): TasksTab = when (this) {
    TasksTabName.ALL -> TasksTab.ALL
    TasksTabName.TODAY -> TasksTab.TODAY
    TasksTabName.TOMORROW -> TasksTab.TOMORROW
    TasksTabName.NEXT7 -> TasksTab.NEXT7
}
