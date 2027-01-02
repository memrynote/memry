package com.memrynote.app.features.tasks.list

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyListState
import androidx.compose.foundation.lazy.items
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.pulltorefresh.PullToRefreshBox
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.pluralStringResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.memrynote.app.R
import com.memrynote.app.core.resolve
import com.memrynote.app.design.ErrorNotice
import com.memrynote.app.design.MemryIcons
import com.memrynote.app.design.ReorderItem
import com.memrynote.app.design.Tokens
import com.memrynote.app.features.tasks.store.TaskListSection
import com.memrynote.app.features.tasks.store.TasksStore
import com.memrynote.app.features.tasks.store.clearListFilters
import com.memrynote.app.features.tasks.store.listEmptyNext
import com.memrynote.app.features.tasks.store.listEmptyState
import com.memrynote.app.features.tasks.store.listSections
import com.memrynote.app.features.tasks.store.sectionNamesDay
import com.memrynote.app.features.tasks.store.selectTab
import com.memrynote.app.features.tasks.store.toggleGroup
import com.memrynote.app.features.tasks.ui.TaskProjectDot

private val GROUP_CHEVRON_SIZE = 18.dp
private val LIST_BOTTOM_CLEARANCE = 88.dp

@OptIn(ExperimentalMaterial3Api::class)
@Suppress("LongParameterList", "LongMethod")
@Composable
fun TaskListBody(
    store: TasksStore,
    listState: LazyListState,
    onOpenProjects: () -> Unit,
    selection: TaskSelection,
    onOpenScopeSheet: () -> Unit,
    onOpenTask: (String) -> Unit,
    onOpenBranch: (String) -> Unit,
    onOpenPathTask: (parentId: String, taskId: String) -> Unit,
    onAddTaskFromEmpty: () -> Unit,
    modifier: Modifier = Modifier
) {
    val data by store.data.collectAsStateWithLifecycle()
    val view by store.view.collectAsStateWithLifecycle()
    val hasLoaded by store.hasLoaded.collectAsStateWithLifecycle()
    val failure by store.failure.collectAsStateWithLifecycle()
    var refreshing by remember { mutableStateOf(false) }

    val orders by store.orders.collectAsStateWithLifecycle()
    val sections = remember(data.version, view, orders) { store.listSections() }
    val drag = remember(sections) { TaskListDrag(sections) }
    val reorder = drag.state(listState, store, selection)
    val emptyState = remember(data.version, view, hasLoaded) { if (hasLoaded) store.listEmptyState() else null }
    val emptyNext = remember(data.version, view, emptyState) { if (emptyState != null) store.listEmptyNext() else null }
    val showsProject = view.projectId == null

    PullToRefreshBox(
        isRefreshing = refreshing,
        onRefresh = {
            refreshing = true
            store.launchAction {
                sync()
                refreshing = false
            }
        },
        modifier = modifier.fillMaxSize()
    ) {
        if (!hasLoaded && failure == null) {
            Box(modifier = Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
                CircularProgressIndicator(color = Tokens.Tint.base.color)
            }
        } else {
            LazyColumn(
                state = listState,
                modifier = Modifier.fillMaxSize().testTag("tasks.list"),
                contentPadding = PaddingValues(bottom = LIST_BOTTOM_CLEARANCE)
            ) {
                item(key = "header.title") {
                    if (selection.selecting) {
                        SelectionHeader(selection.ids.size)
                    } else {
                        TaskListTitleHeader(
                            store = store,
                            onOpenProjects = onOpenProjects,
                            onOpenScopeSheet = onOpenScopeSheet,
                            modifier =
                                Modifier.padding(
                                    horizontal = Tokens.Space.screenInline,
                                    vertical = Tokens.Space.small
                                )
                        )
                    }
                }

                val activeFailure = failure
                if (activeFailure != null) {
                    item(key = "header.error") {
                        Box(
                            modifier = Modifier.padding(
                                horizontal = Tokens.Space.screenInline,
                                vertical = Tokens.Space.small
                            )
                        ) {
                            ErrorNotice(error = activeFailure)
                            TextButton(
                                onClick = { store.clearFailure() },
                                modifier = Modifier.align(Alignment.TopEnd)
                            ) {
                                Text(stringResource(R.string.tasks_dismiss_error))
                            }
                        }
                    }
                }

                if (emptyState != null && sections.isEmpty() && !selection.selecting) {
                    item(key = "empty") {
                        TaskListEmptyView(
                            state = emptyState,
                            next = emptyNext,
                            onAddTask = onAddTaskFromEmpty,
                            onClearFilters = { store.launchAction { clearListFilters() } },
                            onOpenNextTab = { nextTab -> store.launchAction { selectTab(nextTab) } }
                        )
                    }
                } else {
                    items(drag.items, key = { it.key }) { item ->
                        val section = item.section
                        val row = item.row
                        if (row == null) {
                            TaskGroupHeader(
                                section = section,
                                title = section.title?.resolve().orEmpty(),
                                onToggle = { store.toggleGroup(section.id) }
                            )
                        } else {
                            val task = data.items[row.id] ?: return@items
                            ReorderItem(reorder, item.key, enabled = row.depth == 0) {
                                TaskRow(
                                    task = task,
                                    depth = row.depth,
                                    store = store,
                                    showsProject = showsProject,
                                    omitsDueDay = store.sectionNamesDay(section),
                                    onOpenTask = onOpenTask,
                                    onOpenBranch = onOpenBranch,
                                    onOpenPathTask = onOpenPathTask,
                                    selection = selection,
                                    drag = if (row.depth == 0) this else null,
                                    moves = drag.moveActions(item, store, selection)
                                )
                                HorizontalDivider(
                                    color = Tokens.Line.border.color,
                                    modifier = Modifier.padding(start = Tokens.Space.screenInline)
                                )
                            }
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun TaskGroupHeader(section: TaskListSection, title: String, onToggle: () -> Unit) {
    val a11y =
        if (section.isCollapsed) {
            pluralStringResource(R.plurals.tasks_group_a11y_collapsed, section.count, title, section.count)
        } else {
            pluralStringResource(R.plurals.tasks_group_a11y_expanded, section.count, title, section.count)
        }
    val tint =
        when (section.kind) {
            TaskListSection.Kind.OVERDUE -> Tokens.Task.dueOverdue.color

            TaskListSection.Kind.FLAT,
            TaskListSection.Kind.GROUP,
            TaskListSection.Kind.DONE -> Tokens.Text.secondary.color
        }

    Row(
        modifier =
            Modifier
                .fillMaxWidth()
                .heightIn(min = Tokens.Size.minimumHitArea)
                .clickable(role = Role.Button, onClick = onToggle)
                .padding(horizontal = Tokens.Space.screenInline, vertical = Tokens.Space.small)
                .semantics(mergeDescendants = true) {
                    heading()
                    contentDescription = a11y
                }
                .testTag("tasks.group.${section.id}"),
        horizontalArrangement = Arrangement.spacedBy(Tokens.Space.small),
        verticalAlignment = Alignment.CenterVertically
    ) {
        Icon(
            imageVector = if (section.isCollapsed) MemryIcons.chevronForward else MemryIcons.arrowDown,
            contentDescription = null,
            tint = Tokens.Text.tertiary.color,
            modifier = Modifier.size(GROUP_CHEVRON_SIZE)
        )
        if (section.color != null) {
            TaskProjectDot(color = section.color)
        }
        Text(
            text = title,
            style = Tokens.Typography.label.style,
            color = tint,
            modifier = Modifier.weight(1f)
        )
        Text(
            text = section.count.toString(),
            style = Tokens.Typography.caption.style.copy(fontFeatureSettings = "tnum"),
            color = Tokens.Text.tertiary.color
        )
    }
}
