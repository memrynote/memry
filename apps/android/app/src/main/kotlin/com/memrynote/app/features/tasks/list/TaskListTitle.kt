package com.memrynote.app.features.tasks.list

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.size
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.platform.LocalLocale
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.memrynote.app.R
import com.memrynote.app.core.resolve
import com.memrynote.app.design.MemryIcons
import com.memrynote.app.design.TitleMenuAppBarTitle
import com.memrynote.app.design.TitleMenuHeader
import com.memrynote.app.design.Tokens
import com.memrynote.app.features.tasks.store.TaskListRules
import com.memrynote.app.features.tasks.store.TasksStore
import com.memrynote.app.features.tasks.store.TasksTab
import com.memrynote.app.features.tasks.store.activeSavedFilter
import com.memrynote.app.features.tasks.store.listSubtitleParts
import com.memrynote.app.features.tasks.store.listTitle
import com.memrynote.app.features.tasks.store.selectTab
import com.memrynote.app.features.tasks.store.tabCount
import com.memrynote.app.features.tasks.store.toggleSavedFilter
import com.memrynote.app.features.tasks.ui.TaskProjectDot

private val MENU_ICON_SIZE = 18.dp

@Composable
fun TaskListTitleHeader(
    store: TasksStore,
    onOpenScopeSheet: () -> Unit,
    onOpenProjects: () -> Unit,
    modifier: Modifier = Modifier
) {
    val data by store.data.collectAsStateWithLifecycle()
    val view by store.view.collectAsStateWithLifecycle()
    val locale = LocalLocale.current.platformLocale
    val title = remember(data.version, view, data.activeSavedFilterId) { store.listTitle() }.resolve()
    val subtitleParts = remember(data.version, view, locale, data.activeSavedFilterId) {
        store.listSubtitleParts(locale)
    }
    val subtitle = subtitleParts.map { it.resolve() }.joinToString(separator = " · ")
    val project =
        if (view.tab == TasksTab.ALL && store.activeSavedFilter() == null) {
            data.projectsById[view.projectId]
        } else {
            null
        }

    TitleMenuHeader(
        title = title,
        subtitle = subtitle,
        menuClickLabel = stringResource(R.string.tasks_title_menu_hint),
        tag = "tasks",
        modifier = modifier,
        leading = project?.let { { TaskProjectDot(color = it.color) } },
        menu = { dismiss ->
            TaskTitleMenuContent(
                store = store,
                dismiss = dismiss,
                onOpenProjects = onOpenProjects,
                onSelectTab = { tab ->
                    dismiss()
                    store.launchAction { selectTab(tab) }
                },
                onOpenScopeSheet = {
                    dismiss()
                    onOpenScopeSheet()
                }
            )
        }
    )
}

@Composable
fun TaskListCollapsedTitle(
    store: TasksStore,
    onOpenScopeSheet: () -> Unit,
    onOpenProjects: () -> Unit,
    modifier: Modifier = Modifier
) {
    val data by store.data.collectAsStateWithLifecycle()
    val view by store.view.collectAsStateWithLifecycle()
    val title = remember(data.version, view, data.activeSavedFilterId) { store.listTitle() }.resolve()
    val project =
        if (view.tab == TasksTab.ALL && store.activeSavedFilter() == null) {
            data.projectsById[view.projectId]
        } else {
            null
        }

    TitleMenuAppBarTitle(
        title = title,
        menuClickLabel = stringResource(R.string.tasks_title_menu_hint),
        tag = "tasks.collapsed",
        modifier = modifier,
        leading = project?.let { { TaskProjectDot(color = it.color) } },
        menu = { dismiss ->
            TaskTitleMenuContent(
                store = store,
                dismiss = dismiss,
                onOpenProjects = onOpenProjects,
                onSelectTab = { tab ->
                    dismiss()
                    store.launchAction { selectTab(tab) }
                },
                onOpenScopeSheet = {
                    dismiss()
                    onOpenScopeSheet()
                }
            )
        }
    )
}

@Suppress("LongMethod")
@Composable
private fun ColumnScope.TaskTitleMenuContent(
    store: TasksStore,
    dismiss: () -> Unit,
    onOpenProjects: () -> Unit,
    onSelectTab: (TasksTab) -> Unit,
    onOpenScopeSheet: () -> Unit
) {
    val data by store.data.collectAsStateWithLifecycle()
    val view by store.view.collectAsStateWithLifecycle()
    val currentTab = view.tab
    val hasSavedFilter = store.activeSavedFilter() != null
    val currentProject = data.projectsById[view.projectId]

    for (tab in TasksTab.entries) {
        val label = TaskListRules.tabTitle(tab).resolve()
        val count = store.tabCount(tab)
        val selected = !hasSavedFilter && currentTab == tab
        val a11y = stringResource(R.string.tasks_tab_accessibility, label, count)
        DropdownMenuItem(
            text = {
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.spacedBy(Tokens.Space.small),
                    verticalAlignment = Alignment.CenterVertically
                ) {
                    Text(
                        text = label,
                        style = Tokens.Typography.body.style,
                        color = Tokens.Text.primary.color,
                        modifier = Modifier.weight(1f)
                    )
                    if (count > 0) {
                        Text(
                            text = count.toString(),
                            style = Tokens.Typography.caption.style.copy(fontFeatureSettings = "tnum"),
                            color = Tokens.Text.tertiary.color
                        )
                    }
                }
            },
            leadingIcon = {
                Icon(
                    imageVector = tabIcon(tab),
                    contentDescription = null,
                    tint = Tokens.Text.secondary.color,
                    modifier = Modifier.size(MENU_ICON_SIZE)
                )
            },
            trailingIcon =
                if (selected) {
                    { Icon(MemryIcons.check, contentDescription = null, tint = Tokens.Text.primary.color) }
                } else {
                    null
                },
            onClick = { onSelectTab(tab) },
            modifier =
                Modifier
                    .semantics { contentDescription = a11y }
                    .testTag("tasks.tab.${tab.rawValue}")
        )
    }

    HorizontalDivider(color = Tokens.Line.border.color)

    for (filter in data.savedFilters.filter { it.starred }) {
        DropdownMenuItem(
            text = { Text(filter.name) },
            leadingIcon = {
                Icon(
                    if (data.activeSavedFilterId == filter.id) MemryIcons.check else MemryIcons.star,
                    contentDescription = null
                )
            },
            onClick = {
                dismiss()
                store.launchAction { toggleSavedFilter(filter) }
            },
            modifier = Modifier.testTag("tasks.filter.${filter.id}")
        )
    }

    DropdownMenuItem(
        text = { Text(stringResource(R.string.tasks_project_projects_title)) },
        leadingIcon = { Icon(MemryIcons.folder, null) },
        onClick = {
            dismiss()
            onOpenProjects()
        },
        modifier = Modifier.testTag("tasks.projects")
    )
    val projectValue = currentProject?.name ?: stringResource(R.string.tasks_all_projects)
    DropdownMenuItem(
        text = {
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.spacedBy(Tokens.Space.small),
                verticalAlignment = Alignment.CenterVertically
            ) {
                Text(
                    text = stringResource(R.string.tasks_project_scope),
                    style = Tokens.Typography.body.style,
                    color = Tokens.Text.primary.color,
                    modifier = Modifier.weight(1f)
                )
                Text(
                    text = projectValue,
                    style = Tokens.Typography.caption.style,
                    color = Tokens.Text.tertiary.color
                )
            }
        },
        leadingIcon = {
            if (currentProject != null) {
                TaskProjectDot(color = currentProject.color)
            } else {
                Icon(
                    imageVector = MemryIcons.folder,
                    contentDescription = null,
                    tint = Tokens.Text.secondary.color,
                    modifier = Modifier.size(MENU_ICON_SIZE)
                )
            }
        },
        trailingIcon = {
            Icon(MemryIcons.chevronForward, contentDescription = null, tint = Tokens.Text.tertiary.color)
        },
        onClick = onOpenScopeSheet,
        modifier = Modifier.testTag("tasks.scope.open")
    )
}

@Composable
private fun tabIcon(tab: TasksTab): ImageVector = when (tab) {
    TasksTab.ALL -> MemryIcons.tasks
    TasksTab.TODAY -> MemryIcons.star
    TasksTab.TOMORROW -> MemryIcons.calendar
    TasksTab.NEXT7 -> MemryIcons.eventUpcoming
    TasksTab.ARCHIVED -> MemryIcons.archive
}
