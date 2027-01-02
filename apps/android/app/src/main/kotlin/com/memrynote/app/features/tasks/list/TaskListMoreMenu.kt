package com.memrynote.app.features.tasks.list

import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.sizeIn
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.memrynote.app.R
import com.memrynote.app.core.resolve
import com.memrynote.app.design.CascadingMenu
import com.memrynote.app.design.MemryIcons
import com.memrynote.app.design.Tokens
import com.memrynote.app.features.tasks.store.TaskFilterOptions
import com.memrynote.app.features.tasks.store.TaskListRules
import com.memrynote.app.features.tasks.store.TasksStore
import com.memrynote.app.features.tasks.store.boardModes
import com.memrynote.app.features.tasks.store.setShowsCompleted
import com.memrynote.app.features.tasks.store.setSortDirection
import com.memrynote.app.features.tasks.store.setSortField
import com.memrynote.app.features.tasks.store.showBoard
import com.memrynote.app.features.tasks.store.showsBoard

@Suppress("LongMethod")
@Composable
fun TaskListMoreMenu(
    store: TasksStore,
    onSelect: () -> Unit,
    onOpenSettings: () -> Unit,
    modifier: Modifier = Modifier
) {
    val view by store.view.collectAsStateWithLifecycle()
    var expanded by remember { mutableStateOf(false) }

    val settings = stringResource(R.string.tasks_settings_title)
    val listLabel = stringResource(R.string.tasks_board_list)
    val boardLabel = stringResource(R.string.tasks_board_board)
    val columnsLabel = stringResource(R.string.tasks_board_columns)
    val mode = view.kanbanColumns.takeIf { it in boardModes } ?: "status"
    val groupByLabel = stringResource(R.string.tasks_more_group_by)
    val sortLabel = stringResource(R.string.tasks_more_sort)
    val showCompletedLabel = stringResource(R.string.tasks_more_show_completed)
    val currentGroupLabel = TaskListRules.sortFieldLabel(view.sort.field).resolve()
    val ascLabel = stringResource(R.string.tasks_sort_ascending)
    val descLabel = stringResource(R.string.tasks_sort_descending)
    val currentDirectionLabel = if (view.sort.direction == "desc") descLabel else ascLabel
    val groupLabels = TaskFilterOptions.groupFields.associateWith { TaskListRules.sortFieldLabel(it).resolve() }
    val select = stringResource(R.string.tasks_date_natural_select)
    val groupIcon = MemryIcons.list
    val sortIcon = MemryIcons.sort

    Box(modifier = modifier) {
        IconButton(
            onClick = { expanded = true },
            modifier =
                Modifier
                    .sizeIn(minWidth = Tokens.Size.minimumHitArea, minHeight = Tokens.Size.minimumHitArea)
                    .testTag("tasks.more")
        ) {
            Icon(
                imageVector = MemryIcons.moreVert,
                contentDescription = stringResource(R.string.tasks_more_menu_label),
                tint = Tokens.Text.primary.color
            )
        }
        CascadingMenu(
            expanded = expanded,
            onDismiss = { expanded = false }
        ) {
            page("root") {
                if (!view.showsBoard) item(label = select, testTag = "tasks.select", onClick = onSelect)
                divider()
                item(
                    label = listLabel,
                    selected = !view.showsBoard,
                    testTag = "tasks.more.list",
                    onClick = { store.launchAction { showBoard(false) } }
                )
                item(
                    label = boardLabel,
                    selected = view.showsBoard,
                    testTag = "tasks.more.board",
                    onClick = { store.launchAction { showBoard(true) } }
                )
                divider()
                if (view.showsBoard) {
                    item(
                        label = columnsLabel,
                        value = groupLabels[mode],
                        opens = "columns",
                        testTag = "tasks.kanban.columnMode"
                    )
                } else {
                    item(
                        label = groupByLabel,
                        value = currentGroupLabel,
                        icon = groupIcon,
                        opens = "group",
                        testTag = "tasks.more.group"
                    )
                    item(
                        label = sortLabel,
                        value = currentDirectionLabel,
                        icon = sortIcon,
                        opens = "sort",
                        testTag = "tasks.more.sort"
                    )
                    divider()
                    toggle(
                        label = showCompletedLabel,
                        checked = view.showsCompleted,
                        testTag = "tasks.more.showCompleted",
                        onCheckedChange = { checked -> store.setShowsCompleted(checked) }
                    )
                }
                divider()
                item(label = settings, testTag = "tasks.more.settings", onClick = onOpenSettings)
            }
            page("columns", title = columnsLabel) {
                for (field in boardModes) {
                    item(
                        label = groupLabels.getValue(field),
                        selected = mode == field,
                        testTag = "tasks.columns.$field",
                        onClick = { store.updateLocal { it.copy(kanbanColumns = field) } }
                    )
                }
            }
            page("group", title = groupByLabel) {
                for (field in TaskFilterOptions.groupFields) {
                    item(
                        label = groupLabels.getValue(field),
                        selected = view.sort.field == field,
                        testTag = "tasks.group.$field",
                        onClick = { store.launchAction { setSortField(field) } }
                    )
                }
            }
            page("sort", title = sortLabel) {
                item(
                    label = ascLabel,
                    selected = view.sort.direction != "desc",
                    testTag = "tasks.sort.asc",
                    onClick = { store.launchAction { setSortDirection("asc") } }
                )
                item(
                    label = descLabel,
                    selected = view.sort.direction == "desc",
                    testTag = "tasks.sort.desc",
                    onClick = { store.launchAction { setSortDirection("desc") } }
                )
            }
        }
    }
}
