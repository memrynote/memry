package com.memrynote.app.features.tasks.filters

import androidx.compose.foundation.combinedClickable
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.CustomAccessibilityAction
import androidx.compose.ui.semantics.customActions
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.memrynote.app.R
import com.memrynote.app.design.ErrorNotice
import com.memrynote.app.design.MemryIcons
import com.memrynote.app.design.ReorderItem
import com.memrynote.app.design.Tokens
import com.memrynote.app.design.rememberReorderState
import com.memrynote.app.features.tasks.store.TasksData
import com.memrynote.app.features.tasks.store.TasksStore
import com.memrynote.app.features.tasks.store.deleteFilter
import com.memrynote.app.features.tasks.store.saveFilter
import com.memrynote.app.features.tasks.store.toggleSavedFilter
import com.memrynote.app.features.tasks.store.validFilterName
import com.memrynote.core.SavedFilterItem

@Composable
internal fun FilterNameDialog(store: TasksStore, filter: SavedFilterItem?, close: () -> Unit) {
    var name by rememberSaveable { mutableStateOf(filter?.name.orEmpty()) }
    var saving by remember { mutableStateOf(false) }
    val failure by store.failure.collectAsStateWithLifecycle()
    AlertDialog(
        onDismissRequest = close,
        title = {
            Text(stringResource(if (filter == null) R.string.tasks_filter_save else R.string.tasks_filter_rename))
        },
        text = {
            Column {
                OutlinedTextField(
                    name,
                    { name = it },
                    label = { Text(stringResource(R.string.tasks_filter_name)) },
                    singleLine = true,
                    modifier = Modifier.testTag("tasks.filter.saveName"),
                    supportingText = { Text(stringResource(R.string.tasks_filter_rule)) }
                )
                failure?.let { ErrorNotice(error = it) }
            }
        },
        confirmButton = {
            TextButton(
                modifier = Modifier.testTag("tasks.filter.saveConfirm"),
                enabled = validFilterName(name) && !saving,
                onClick = {
                    saving = true
                    store.launchAction {
                        if (saveFilter(name, filter?.id)) close()
                        saving = false
                    }
                }
            ) { Text(stringResource(R.string.tasks_filter_confirm)) }
        },
        dismissButton = { TextButton(onClick = close) { Text(stringResource(R.string.tasks_row_cancel)) } }
    )
}

@Composable
internal fun SavedFilters(store: TasksStore, data: TasksData, close: () -> Unit) {
    var rename by rememberSaveable { mutableStateOf<String?>(null) }
    var reordering by rememberSaveable { mutableStateOf(false) }
    val filters = data.savedFilters
    val list = rememberLazyListState()
    var rows by remember(filters) { mutableStateOf(filters) }
    val reorder = rememberReorderState(
        list,
        onMove = { from, to ->
            val source = rows.indexOfFirst { it.id == from }
            val target = rows.indexOfFirst { it.id == to }
            if (source >= 0 && target >= 0) {
                rows = rows.toMutableList().apply { add(target, removeAt(source)) }
            }
        },
        onDrop = {
            val ids = rows.map { it.id }
            store.launchAction {
                if (run { it.reorderSavedFilters(ids) } == null) rows = filters
            }
        }
    )
    if (filters.size > 1) {
        TextButton(onClick = { reordering = !reordering }) {
            Text(stringResource(if (reordering) R.string.tasks_detail_done else R.string.tasks_filter_reorder))
        }
    }
    LazyColumn(state = list) {
        items(rows, key = { it.id }) { filter ->
            ReorderItem(reorder, filter.id, enabled = reordering) {
                if (reordering) {
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        Icon(
                            MemryIcons.dragHandle,
                            stringResource(R.string.tasks_filter_reorder),
                            Modifier.reorderHandle().size(Tokens.Size.minimumHitArea)
                        )
                        Text(filter.name)
                    }
                } else {
                    SavedRow(store, filter, data.activeSavedFilterId == filter.id, { rename = filter.id }, close)
                }
            }
        }
    }
    filters.firstOrNull { it.id == rename }?.let { FilterNameDialog(store, it) { rename = null } }
}

@Composable
private fun SavedRow(
    store: TasksStore,
    filter: SavedFilterItem,
    active: Boolean,
    rename: () -> Unit,
    close: () -> Unit
) {
    var menu by remember { mutableStateOf(false) }
    val renameLabel = stringResource(R.string.tasks_filter_rename)
    val deleteLabel = stringResource(R.string.tasks_row_delete)
    val delete = { store.launchAction { deleteFilter(filter.id) } }
    Row(
        verticalAlignment = Alignment.CenterVertically,
        modifier = Modifier.fillMaxWidth().testTag("tasks.filter.saved.${filter.id}")
            .combinedClickable(
                onClick = {
                    store.launchAction { toggleSavedFilter(filter) }
                    close()
                },
                onLongClick = { menu = true }
            ).semantics {
                customActions = listOf(
                    CustomAccessibilityAction(renameLabel) {
                        rename()
                        true
                    },
                    CustomAccessibilityAction(deleteLabel) {
                        delete()
                        true
                    }
                )
            }
    ) {
        IconButton(onClick = { store.launchAction { run { it.setSavedFilterStarred(filter.id, !filter.starred) } } }) {
            Icon(
                if (filter.starred) MemryIcons.star else MemryIcons.starOutline,
                stringResource(
                    if (filter.starred) R.string.tasks_filter_unstar else R.string.tasks_filter_star,
                    filter.name
                )
            )
        }
        Text(filter.name, Modifier.weight(1f), fontWeight = if (active) FontWeight.SemiBold else FontWeight.Normal)
        if (active) Icon(MemryIcons.check, null)
        Box {
            IconButton(onClick = { menu = true }) { Icon(MemryIcons.moreVert, filter.name) }
            DropdownMenu(menu, { menu = false }) {
                DropdownMenuItem(text = { Text(renameLabel) }, onClick = {
                    menu = false
                    rename()
                })
                DropdownMenuItem(text = { Text(deleteLabel) }, onClick = {
                    menu = false
                    delete()
                })
            }
        }
    }
}
