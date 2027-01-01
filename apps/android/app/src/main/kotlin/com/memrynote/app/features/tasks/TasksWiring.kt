package com.memrynote.app.features.tasks

import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import com.memrynote.app.app.VaultGraph
import com.memrynote.app.app.shell.ShellDestination
import com.memrynote.app.app.shell.ShellNavigator
import com.memrynote.app.app.shell.ShellRoute
import com.memrynote.app.app.shell.VaultTab
import com.memrynote.app.core.UserFacingError
import com.memrynote.app.design.ErrorNotice
import com.memrynote.app.design.Tokens
import com.memrynote.app.features.settings.WeekStart
import com.memrynote.app.features.tasks.detail.TaskDetailScreen
import com.memrynote.app.features.tasks.list.TaskBranchScreen
import com.memrynote.app.features.tasks.projects.ProjectHubScreen
import com.memrynote.app.features.tasks.projects.ProjectsScreen
import com.memrynote.app.features.tasks.settings.TaskSettingsScreen
import com.memrynote.app.features.tasks.store.TasksStore
import com.memrynote.app.features.tasks.store.TasksSync
import com.memrynote.app.features.tasks.store.openProjectScopeLink
import com.memrynote.core.AppPhase
import kotlinx.coroutines.flow.SharedFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.drop
import kotlinx.coroutines.launch
import kotlinx.serialization.Serializable

@Serializable
data object ProjectsRoute : ShellRoute

@Serializable
data class ProjectRoute(val id: String) : ShellRoute

@Serializable
data object TaskSettingsRoute : ShellRoute

@Serializable
data class TaskDetailRoute(val id: String) : ShellRoute

@Serializable
data class TaskBranchRoute(val id: String) : ShellRoute

internal class VaultGraphTasksSync(private val graph: VaultGraph) : TasksSync {
    override val passes: StateFlow<Int>
        get() = graph.syncPasses

    override val isSyncing: StateFlow<Boolean>
        get() = graph.sync.isSyncing

    override val failures: SharedFlow<UserFacingError>
        get() = graph.sync.failures

    override fun request() {
        graph.requestSync()
    }

    override suspend fun syncNow() {
        if (!graph.isFirstSyncPending.value) {
            graph.sync.syncNow()
        }
    }
}

fun registerTasksFeature(graph: VaultGraph) {
    registerTasksRoot(graph)
    registerTasksEntries(graph)
    registerProjectsEntries(graph)
    registerTasksNewTask(graph)
}

private fun registerTasksRoot(graph: VaultGraph) {
    graph.shell.root(VaultTab.TASKS) {
        val nav = graph.navigator
        TasksRootScreen(
            store = graph.tasksStore,
            initFailure = graph.tasksInitFailure,
            navigator = nav,
            onOpenTask = { id -> nav.push(TaskDetailRoute(id)) },
            onOpenBranch = { id -> nav.push(TaskBranchRoute(id)) },
            onOpenPathTask = { parentId, taskId ->
                nav.push(TaskBranchRoute(parentId))
                nav.push(TaskDetailRoute(taskId))
            }
        )
    }
}

private fun registerProjectsEntries(graph: VaultGraph) {
    graph.shell.entries { navigator ->
        entry<ProjectsRoute> {
            val store = graph.tasksStore
            if (store == null) {
                TasksUnavailableNotice(graph.tasksInitFailure)
            } else {
                ProjectsScreen(store, { navigator.back() }, { id -> navigator.push(ProjectRoute(id)) })
            }
        }
        entry<ProjectRoute> { route ->
            val store = graph.tasksStore
            if (store == null) {
                TasksUnavailableNotice(graph.tasksInitFailure)
            } else {
                ProjectHubScreen(
                    store = store,
                    id = route.id,
                    events = graph.projectEventLinks,
                    back = { navigator.back() },
                    openNote = { navigator.openNote(it) },
                    openTask = { navigator.push(TaskDetailRoute(it)) },
                    openBranch = { navigator.push(TaskBranchRoute(it)) }
                )
            }
        }
    }
}

private fun registerTasksEntries(graph: VaultGraph) {
    graph.shell.entries { navigator ->
        entry<TaskSettingsRoute> {
            val store = graph.tasksStore
            if (store == null) {
                TasksUnavailableNotice(graph.tasksInitFailure)
            } else {
                TaskSettingsScreen(store) { navigator.back() }
            }
        }
        entry<TaskDetailRoute> { route ->
            val store = graph.tasksStore
            if (store == null) {
                TasksUnavailableNotice(graph.tasksInitFailure)
            } else {
                TaskDetailScreen(
                    taskId = route.id,
                    store = store,
                    onBack = { navigator.back() },
                    onOpenTask = { id -> navigator.push(TaskDetailRoute(id)) },
                    onOpenNote = { id -> navigator.openNote(id) },
                    onOpenJournalDay =
                        if (navigator.canOpen(ShellDestination.JOURNAL_DAY)) {
                            { date -> navigator.openJournalDay(date) }
                        } else {
                            null
                        }
                )
            }
        }
        entry<TaskBranchRoute> { route ->
            val store = graph.tasksStore
            if (store == null) {
                TasksUnavailableNotice(graph.tasksInitFailure)
            } else {
                TaskBranchScreen(
                    parentId = route.id,
                    store = store,
                    onBack = { navigator.back() },
                    onOpenTask = { id -> navigator.push(TaskDetailRoute(id)) },
                    onOpenBranch = { id -> navigator.push(TaskBranchRoute(id)) }
                )
            }
        }
    }
}

private fun registerTasksNewTask(graph: VaultGraph) {
    graph.shell.newTask = {
        graph.navigator.requestNewTask()
    }
}

fun registerTasksNavigatorDestinations(navigator: ShellNavigator, graph: VaultGraph) {
    navigator.register(ShellDestination.TASK) { id ->
        navigator.select(VaultTab.TASKS)
        navigator.reset(VaultTab.TASKS, listOf(TaskDetailRoute(id)))
    }
    navigator.register(ShellDestination.PROJECT) { projectId ->
        navigator.select(VaultTab.TASKS)
        navigator.reset(VaultTab.TASKS, emptyList())
        graph.tasksStore?.launchAction {
            loadIfNeeded()
            openProjectScopeLink(projectId)
        }
    }
}

fun observeTasksSignals(graph: VaultGraph, store: TasksStore) {
    store.weekStartsOn.value = graph.app.localSettings.weekStart.value.toIntIndex()
    graph.scope.launch {
        graph.firstSyncLanded.drop(1).collect {
            store.refresh()
        }
    }
    graph.scope.launch {
        graph.app.lifecycle.phase.drop(1).collect { nextPhase ->
            if (nextPhase == AppPhase.FOREGROUND && store.hasLoaded.value) {
                store.refreshIfDayOrZoneChanged()
            }
        }
    }
    graph.scope.launch {
        graph.app.localSettings.weekStart.drop(1).collect { nextWeekStart ->
            store.weekStartsOn.value = nextWeekStart.toIntIndex()
        }
    }
}

private fun WeekStart.toIntIndex(): Int = when (this) {
    WeekStart.SUNDAY -> 0
    WeekStart.MONDAY -> 1
}

@Composable
private fun TasksUnavailableNotice(failure: UserFacingError?) {
    Box(
        modifier = Modifier.fillMaxSize().padding(Tokens.Space.screenInline),
        contentAlignment = Alignment.Center
    ) {
        if (failure != null) {
            ErrorNotice(error = failure)
        }
    }
}
