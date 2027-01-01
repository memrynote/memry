package com.memrynote.app.features.tasks.filters

import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.material3.Checkbox
import androidx.compose.material3.DatePickerDialog
import androidx.compose.material3.DateRangePicker
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.rememberDateRangePickerState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.unit.dp
import com.memrynote.app.R
import com.memrynote.app.design.FilterField
import com.memrynote.app.design.MemryIcons
import com.memrynote.app.features.tasks.store.DueDateFilterSpec
import com.memrynote.app.features.tasks.store.TaskDates
import com.memrynote.app.features.tasks.store.TaskFilterSpec
import com.memrynote.app.features.tasks.store.TasksData
import com.memrynote.app.features.tasks.store.TasksStore
import com.memrynote.core.TaskLocationOption
import java.time.Instant
import java.time.ZoneOffset

private const val TAG_LIMIT = 20
private const val INDENT = 12

internal fun List<String>.toggled(value: String, ignoreCase: Boolean = false): List<String> =
    if (any { it.equals(value, ignoreCase) }) filterNot { it.equals(value, ignoreCase) } else this + value

@Suppress("LongParameterList")
@Composable
internal fun Choice(
    label: String,
    choices: Map<String, String>,
    values: List<String>,
    multiple: Boolean = false,
    tags: Boolean = false,
    search: (() -> Unit)? = null,
    change: (List<String>) -> Unit
) {
    var expanded by remember { mutableStateOf(false) }
    val any = stringResource(R.string.tasks_filter_any)
    val display = values.joinToString { choices[it] ?: it }.ifBlank { any }
    Box {
        TextButton(onClick = { expanded = true }) {
            Text(listOf(label, display).filter { it.isNotEmpty() }.joinToString(": "))
        }
        DropdownMenu(expanded, onDismissRequest = { expanded = false }) {
            val options = choices.keys + values.filterNot { v -> choices.keys.any { it.equals(v, tags) } }
            for (value in options) {
                val checked = values.any { it.equals(value, tags) }
                DropdownMenuItem(
                    text = { Text(choices[value] ?: value) },
                    leadingIcon = {
                        if (multiple) {
                            Checkbox(checked, null)
                        } else if (checked) {
                            Icon(MemryIcons.check, null)
                        }
                    },
                    onClick = {
                        if (!multiple) expanded = false
                        change(if (multiple) values.toggled(value, tags) else listOf(value))
                    }
                )
            }
            if (search != null) {
                DropdownMenuItem(
                    text = { Text(stringResource(R.string.tasks_filter_tags)) },
                    onClick = {
                        expanded = false
                        search()
                    }
                )
            }
        }
    }
}

@Suppress("LongMethod")
@Composable
internal fun Dimensions(
    spec: TaskFilterSpec,
    labels: FilterLabels,
    searchTags: () -> Unit,
    change: (TaskFilterSpec) -> Unit
) {
    var range by rememberSaveable { mutableStateOf(false) }
    val fields = labels.fields
    val choices = labels.choices
    Choice(fields.getValue("project"), choices.getValue("project"), spec.projectIds, multiple = true) {
        change(spec.copy(projectIds = it))
    }
    Choice(fields.getValue("priority"), choices.getValue("priority"), spec.priorities, multiple = true) {
        change(spec.copy(priorities = it))
    }
    Choice(
        fields.getValue("tags"),
        choices.getValue("tags").entries.take(TAG_LIMIT).associate { it.toPair() },
        spec.tags,
        multiple = true,
        tags = true,
        search = searchTags
    ) { change(spec.copy(tags = it)) }
    Choice(fields.getValue("status"), choices.getValue("status"), spec.statusIds, multiple = true) {
        change(spec.copy(statusIds = it))
    }
    val due = spec.dueDate
    Choice(fields.getValue("due"), choices.getValue("due"), listOf(due.type)) {
        if (it.first() == "custom") range = true else change(spec.copy(dueDate = DueDateFilterSpec(it.first())))
    }
    if (due.type == "custom") {
        Text("${TaskDates.parseDay(due.customStart)} – ${TaskDates.parseDay(due.customEnd)}")
    }
    if (range) {
        DueRange(due.customStart, due.customEnd, { range = false }) { start, end ->
            change(spec.copy(dueDate = DueDateFilterSpec("custom", start, end)))
        }
    }
    Choice(fields.getValue("repeat"), choices.getValue("repeat"), listOf(spec.repeatType)) {
        change(spec.copy(repeatType = it.first()))
    }
    Choice(fields.getValue("hasTime"), choices.getValue("hasTime"), listOf(spec.hasTime)) {
        change(spec.copy(hasTime = it.first()))
    }
    Choice(fields.getValue("completion"), choices.getValue("completion"), listOf(spec.completion)) {
        change(spec.copy(completion = it.first()))
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun DueRange(start: String?, end: String?, close: () -> Unit, apply: (String, String) -> Unit) {
    fun millis(value: String?) = TaskDates.parseDay(value)?.atStartOfDay(ZoneOffset.UTC)?.toInstant()?.toEpochMilli()
    fun day(value: Long) = Instant.ofEpochMilli(value).atZone(ZoneOffset.UTC).toLocalDate().toString()
    val first = millis(start)
    val last = millis(end)?.takeIf { first != null && it >= first }
    val picker = rememberDateRangePickerState(first, last)
    DatePickerDialog(
        onDismissRequest = close,
        confirmButton = {
            val from = picker.selectedStartDateMillis
            val to = picker.selectedEndDateMillis
            TextButton(
                enabled = from != null && to != null,
                onClick = {
                    if (from != null && to != null) apply(day(from), day(to))
                    close()
                }
            ) { Text(stringResource(R.string.tasks_detail_done)) }
        },
        dismissButton = { TextButton(onClick = close) { Text(stringResource(R.string.tasks_row_cancel)) } }
    ) { DateRangePicker(picker, title = null, headline = null) }
}

@Composable
internal fun TagPage(data: TasksData, tags: List<String>, change: (List<String>) -> Unit) {
    var query by rememberSaveable { mutableStateOf("") }
    val counts = remember(data.ordered) { data.ordered.flatMap { it.tags }.groupingBy { it }.eachCount() }
    FilterField(query, { query = it }, stringResource(R.string.tasks_filter_tags))
    TextButton(onClick = { change(emptyList()) }) { Text(stringResource(R.string.notes_metadata_clear)) }
    LazyColumn {
        items((counts.keys + tags).sorted().filter { it.contains(query, true) }) { tag ->
            TextButton(onClick = { change(tags.toggled(tag, true)) }) {
                Checkbox(tags.any { it.equals(tag, true) }, null)
                Text("#$tag · ${counts[tag] ?: 0}")
            }
        }
    }
}

@Composable
internal fun Locations(
    store: TasksStore,
    folders: List<String>,
    notes: List<String>,
    change: (List<String>, List<String>) -> Unit
) {
    var query by rememberSaveable { mutableStateOf("") }
    var options by remember { mutableStateOf<List<TaskLocationOption>?>(null) }
    LaunchedEffect(folders, notes, query) {
        options = store.read { it.locationOptions(folders, notes, query) }
    }
    FilterField(query, { query = it }, stringResource(R.string.tasks_filter_locations))
    if (options?.isEmpty() == true) Text(stringResource(R.string.tasks_filter_empty_location))
    LazyColumn {
        items(options.orEmpty()) { option ->
            val folder = option.kind == "folder"
            val value = option.value
            TextButton(
                modifier = Modifier.padding(start = (INDENT * option.depth.toInt()).dp),
                onClick = {
                    if (folder) change(folders.toggled(value), notes) else change(folders, notes.toggled(value))
                }
            ) {
                Checkbox(value in (if (folder) folders else notes), null)
                Icon(if (folder) MemryIcons.folder else MemryIcons.notes, null)
                Text("${option.label} · ${option.count}")
            }
        }
    }
}
