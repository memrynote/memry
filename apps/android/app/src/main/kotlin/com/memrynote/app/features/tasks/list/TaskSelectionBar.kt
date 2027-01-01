package com.memrynote.app.features.tasks.list

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.BottomAppBar
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.TopAppBar
import androidx.compose.material3.minimumInteractiveComponentSize
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.res.pluralStringResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.style.TextOverflow
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.memrynote.app.R
import com.memrynote.app.core.resolve
import com.memrynote.app.design.CascadingMenu
import com.memrynote.app.design.MemryIcons
import com.memrynote.app.design.Tokens
import com.memrynote.app.features.tasks.dates.TaskDateSheet
import com.memrynote.app.features.tasks.store.BulkAction
import com.memrynote.app.features.tasks.store.TaskListRules
import com.memrynote.app.features.tasks.store.TasksStore
import com.memrynote.app.features.tasks.store.TasksTab
import com.memrynote.app.features.tasks.store.rowMoveTargets
import com.memrynote.app.features.tasks.store.rowStatuses

private const val DISABLED_ALPHA = 0.55f

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun SelectionTopBar(selection: TaskSelection, visible: List<String>) {
    val all = visible.isNotEmpty() && selection.ids.containsAll(visible)
    TopAppBar(
        title = { Text(stringResource(R.string.tasks_selected, selection.ids.size)) },
        navigationIcon = {
            IconButton(onClick = selection::finish) {
                Icon(MemryIcons.close, stringResource(R.string.tasks_done_selecting))
            }
        },
        actions = {
            TextButton(onClick = { selection.toggleAll(visible) }, enabled = visible.isNotEmpty()) {
                Text(stringResource(if (all) R.string.tasks_deselect_all else R.string.tasks_select_all))
            }
        }
    )
}

@Composable
fun SelectionHeader(count: Int) {
    Column(Modifier.padding(Tokens.Space.screenInline)) {
        Text(stringResource(R.string.tasks_selected, count), style = Tokens.Typography.body.style)
        Text(
            when (count) {
                0 -> stringResource(R.string.tasks_tap_select)
                1 -> stringResource(R.string.tasks_drag_one)
                else -> pluralStringResource(R.plurals.tasks_drag_many, count, count)
            },
            style = Tokens.Typography.caption.style
        )
    }
}

@Composable
fun TaskSelectionBar(selection: TaskSelection, store: TasksStore) {
    var menu by rememberSaveable { mutableStateOf<Int?>(null) }
    var pick by rememberSaveable { mutableStateOf(false) }
    val count = selection.ids.size
    val enabled = count > 0 && !selection.writing
    val actions = listOf(
        R.string.tasks_row_complete to MemryIcons.checkCircle,
        R.string.tasks_row_date to MemryIcons.calendar,
        R.string.tasks_move to MemryIcons.folder,
        R.string.tasks_more to MemryIcons.moreVert
    )
    BottomAppBar {
        for ((id, icon) in actions) {
            Box(Modifier.weight(1f), contentAlignment = Alignment.Center) {
                Column(
                    Modifier.fillMaxWidth().alpha(if (enabled) 1f else DISABLED_ALPHA).clickable(enabled = enabled) {
                        if (id == R.string.tasks_row_complete) {
                            selection.write(store, BulkAction.Complete)
                        } else {
                            menu = id
                        }
                    }.minimumInteractiveComponentSize(),
                    horizontalAlignment = Alignment.CenterHorizontally
                ) {
                    Icon(icon, null)
                    Text(
                        stringResource(id),
                        style = Tokens.Typography.caption.style,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis
                    )
                }
                if (menu == id) {
                    SelectionMenu(id, selection, store, { menu = null }, { pick = true })
                }
            }
        }
    }
    val label = pluralStringResource(R.plurals.tasks_subtitle_tasks, count, count)
    if (pick) {
        TaskDateSheet(
            title = stringResource(R.string.tasks_set_due_for, label),
            date = null,
            time = null,
            allowsTime = true,
            store = store,
            onDismiss = { pick = false },
            onCommit = { date, time ->
                pick = false
                selection.write(store, BulkAction.Due(date, time))
            }
        )
    }
    if (selection.deleting) DeleteSelection(selection, store, label)
}

@Suppress("LongMethod")
@Composable
private fun SelectionMenu(id: Int, selection: TaskSelection, store: TasksStore, dismiss: () -> Unit, pick: () -> Unit) {
    val data by store.data.collectAsStateWithLifecycle()
    val tasks = selection.ids.mapNotNull(data.items::get)
    val project = tasks.map { it.projectId }.distinct().singleOrNull()
    val statuses = if (project != null) store.rowStatuses(tasks.first()) else emptyList()
    val view by store.view.collectAsStateWithLifecycle()
    val restore = view.tab == TasksTab.ARCHIVED
    val archive = stringResource(if (restore) R.string.tasks_row_unarchive else R.string.tasks_row_archive)
    val delete = stringResource(R.string.tasks_row_delete)
    val priority = stringResource(R.string.tasks_detail_field_priority)
    val status = stringResource(R.string.tasks_detail_field_status)
    val levels = (4L downTo 1L).associateWith { TaskListRules.priorityLabel(it).resolve() } +
        (0L to stringResource(R.string.tasks_remove_priority))
    val dates = listOf(
        stringResource(R.string.tasks_tab_today) to "today",
        stringResource(R.string.tasks_tab_tomorrow) to "tomorrow",
        stringResource(R.string.tasks_row_next_week) to "in 7 days",
        stringResource(R.string.tasks_calendar_next_month) to "in 30 days"
    )
    val choose = stringResource(R.string.tasks_pick_date)
    val remove = stringResource(R.string.tasks_remove_due)
    val inbox = MemryIcons.inbox
    fun write(action: BulkAction) = selection.write(store, action)
    CascadingMenu(expanded = true, onDismiss = dismiss) {
        page("root") {
            when (id) {
                R.string.tasks_row_date -> {
                    for ((label, phrase) in dates) item(label) { write(BulkAction.Preset(phrase)) }
                    item(choose, onClick = pick)
                    item(remove) { write(BulkAction.Due(null, null)) }
                }

                R.string.tasks_move -> for (target in store.rowMoveTargets()) {
                    item(target.name, icon = if (target.isInbox) inbox else null) {
                        write(BulkAction.Move(target.id, target.name))
                    }
                }

                else -> {
                    item(priority, opens = "priority")
                    if (statuses.isNotEmpty()) item(status, opens = "status")
                    item(archive) { write(BulkAction.Archive(restore)) }
                    item(delete, destructive = true) { selection.deleting = true }
                }
            }
        }
        page("priority", priority) {
            for ((level, label) in levels) item(label) { write(BulkAction.Priority(level)) }
        }
        page("status", status) {
            if (project != null) {
                for (target in statuses) {
                    item(target.name) { write(BulkAction.Status(target.id, target.name, project)) }
                }
            }
        }
    }
}

private const val TITLE_LIMIT = 5

@Composable
private fun DeleteSelection(selection: TaskSelection, store: TasksStore, label: String) {
    val data by store.data.collectAsStateWithLifecycle()
    val titles = selection.ids.mapNotNull { data.items[it]?.title }
    val more = titles.size - TITLE_LIMIT
    AlertDialog(
        onDismissRequest = { selection.deleting = false },
        title = { Text(stringResource(R.string.tasks_delete_title, label)) },
        text = {
            Column(Modifier.verticalScroll(rememberScrollState())) {
                for (title in titles.take(TITLE_LIMIT)) Text("• $title")
                if (more == 1) Text(stringResource(R.string.tasks_one_more))
                if (more > 1) Text(pluralStringResource(R.plurals.tasks_more_tasks, more, more))
                Text(stringResource(R.string.tasks_undo_hint))
            }
        },
        confirmButton = {
            TextButton(onClick = {
                selection.deleting = false
                selection.write(store, BulkAction.Delete)
            }) {
                Text(stringResource(R.string.tasks_delete_confirm, label), color = Tokens.Interaction.destructive.color)
            }
        },
        dismissButton = {
            TextButton(onClick = { selection.deleting = false }) { Text(stringResource(R.string.tasks_row_cancel)) }
        }
    )
}
