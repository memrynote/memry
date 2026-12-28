package com.memrynote.app.features.tasks.list

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.pluralStringResource
import androidx.compose.ui.res.stringResource
import com.memrynote.app.R
import com.memrynote.app.core.resolve
import com.memrynote.app.design.EmptyState
import com.memrynote.app.design.MemryIcons
import com.memrynote.app.design.Tokens
import com.memrynote.app.features.tasks.store.TaskListEmptyNext
import com.memrynote.app.features.tasks.store.TaskListEmptyState
import com.memrynote.app.features.tasks.store.TaskListRules
import com.memrynote.app.features.tasks.store.TasksTab

@Suppress("LongParameterList", "LongMethod", "CyclomaticComplexMethod")
@Composable
fun TaskListEmptyView(
    state: TaskListEmptyState,
    next: TaskListEmptyNext?,
    onAddTask: () -> Unit,
    onClearFilters: () -> Unit,
    onOpenNextTab: (TasksTab) -> Unit,
    modifier: Modifier = Modifier
) {
    val icon =
        when (state) {
            TaskListEmptyState.All, is TaskListEmptyState.Project -> MemryIcons.tasks
            TaskListEmptyState.Today -> MemryIcons.star
            TaskListEmptyState.Tomorrow -> MemryIcons.calendar
            TaskListEmptyState.Next7 -> MemryIcons.eventUpcoming
            TaskListEmptyState.Archived -> MemryIcons.archive
            TaskListEmptyState.Filtered -> MemryIcons.tune
        }
    val title =
        when (state) {
            TaskListEmptyState.All -> stringResource(R.string.tasks_empty_all_title)
            TaskListEmptyState.Today -> stringResource(R.string.tasks_empty_today_title)
            TaskListEmptyState.Tomorrow -> stringResource(R.string.tasks_empty_tomorrow_title)
            TaskListEmptyState.Next7 -> stringResource(R.string.tasks_empty_next7_title)
            TaskListEmptyState.Archived -> stringResource(R.string.tasks_tab_archived)
            is TaskListEmptyState.Project -> stringResource(R.string.tasks_empty_project_title, state.name)
            TaskListEmptyState.Filtered -> stringResource(R.string.tasks_empty_filters_title)
        }
    val baseBody =
        when (state) {
            TaskListEmptyState.All -> stringResource(R.string.tasks_empty_all_description)
            TaskListEmptyState.Today -> stringResource(R.string.tasks_empty_today_description)
            TaskListEmptyState.Tomorrow -> ""
            TaskListEmptyState.Next7 -> stringResource(R.string.tasks_empty_next7_description)
            TaskListEmptyState.Archived -> ""
            is TaskListEmptyState.Project -> stringResource(R.string.tasks_empty_project_description)
            TaskListEmptyState.Filtered -> stringResource(R.string.tasks_empty_filters_help)
        }
    val nextHint =
        next?.let { target ->
            val tabName = TaskListRules.tabTitle(target.tab).resolve()
            pluralStringResource(R.plurals.tasks_empty_next_view_hint, target.count, target.count, tabName)
        }
    val body = listOfNotNull(baseBody.takeIf { it.isNotEmpty() }, nextHint).joinToString(separator = " ")

    val addLabel =
        when (state) {
            TaskListEmptyState.Today -> stringResource(R.string.tasks_empty_add_for_today)

            TaskListEmptyState.Tomorrow -> stringResource(R.string.tasks_empty_add_for_tomorrow)

            TaskListEmptyState.All,
            TaskListEmptyState.Next7,
            is TaskListEmptyState.Project -> stringResource(R.string.tasks_empty_add_task_button)

            TaskListEmptyState.Archived,
            TaskListEmptyState.Filtered -> null
        }

    EmptyState(
        icon = icon,
        title = title,
        body = body,
        modifier = modifier.testTag("tasks.empty")
    ) {
        Column(
            modifier = Modifier.fillMaxWidth(),
            horizontalAlignment = Alignment.CenterHorizontally,
            verticalArrangement = Arrangement.spacedBy(Tokens.Space.small)
        ) {
            if (state == TaskListEmptyState.Filtered) {
                Button(
                    onClick = onClearFilters,
                    colors =
                        ButtonDefaults.buttonColors(
                            containerColor = Tokens.Tint.base.color,
                            contentColor = Tokens.Tint.foreground.color
                        ),
                    modifier =
                        Modifier
                            .heightIn(min = Tokens.Size.minimumHitArea)
                            .testTag("tasks.empty.clearFilters")
                ) {
                    Text(stringResource(R.string.tasks_empty_clear_all_filters))
                }
            } else if (addLabel != null) {
                Button(
                    onClick = onAddTask,
                    colors =
                        ButtonDefaults.buttonColors(
                            containerColor = Tokens.Tint.base.color,
                            contentColor = Tokens.Tint.foreground.color
                        ),
                    modifier =
                        Modifier
                            .heightIn(min = Tokens.Size.minimumHitArea)
                            .testTag("tasks.empty.add")
                ) {
                    Text(addLabel)
                }
            }
            if (next != null) {
                val targetName = TaskListRules.tabTitle(next.tab).resolve()
                TextButton(
                    onClick = { onOpenNextTab(next.tab) },
                    modifier =
                        Modifier
                            .heightIn(min = Tokens.Size.minimumHitArea)
                            .testTag("tasks.empty.nextView")
                ) {
                    Text(
                        text = stringResource(R.string.tasks_empty_show_view, targetName),
                        color = Tokens.Text.tint.color
                    )
                }
            }
        }
    }
}
