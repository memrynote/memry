package com.memrynote.app.features.tasks.detail

import android.icu.text.RelativeDateTimeFormatter
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalLocale
import androidx.compose.ui.res.pluralStringResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextDecoration
import com.memrynote.app.R
import com.memrynote.app.core.resolve
import com.memrynote.app.design.MemrySheet
import com.memrynote.app.design.Tokens
import com.memrynote.app.features.tasks.filters.Choice
import com.memrynote.app.features.tasks.store.TaskDates
import com.memrynote.app.features.tasks.store.TaskListRules
import com.memrynote.app.features.tasks.store.TasksStore
import com.memrynote.core.ActivityItem
import com.memrynote.core.TaskItem
import java.time.Instant
import java.time.ZonedDateTime
import kotlin.math.abs
import kotlin.math.round
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.intOrNull
import kotlinx.serialization.json.longOrNull

private const val PAGE_SIZE = 50u
private const val RETENTION = 90
private const val SECOND = 1000.0
private const val MINUTE = 60
private const val HOUR = 3600
private const val DAY = 86400
private const val MAX_PRIORITY = 4L

private val actions = mapOf(
    "" to R.string.tasks_activity_all,
    "created" to R.string.tasks_activity_created,
    "updated" to R.string.tasks_activity_updated,
    "completed" to R.string.tasks_group_completed,
    "uncompleted" to R.string.tasks_activity_reopened,
    "moved" to R.string.tasks_activity_moved,
    "deleted" to R.string.tasks_activity_deleted,
    "superseded" to R.string.tasks_activity_replaced
)

private val fields = mapOf(
    "title" to R.string.tasks_sort_field_title,
    "description" to R.string.tasks_detail_description_label,
    "statusId" to R.string.tasks_sort_field_status,
    "priority" to R.string.tasks_sort_field_priority,
    "dueDate" to R.string.tasks_sort_field_due_date,
    "dueTime" to R.string.tasks_activity_time,
    "startDate" to R.string.tasks_detail_field_start_date,
    "projectId" to R.string.tasks_project_scope,
    "parentId" to R.string.tasks_detail_field_parent,
    "tags" to R.string.tasks_detail_field_tags,
    "linkedNoteIds" to R.string.tasks_activity_related,
    "completedAt" to R.string.tasks_activity_completion,
    "archivedAt" to R.string.tasks_row_archive,
    "repeatConfig" to R.string.tasks_filter_repeat,
    "sourceNoteId" to R.string.tasks_activity_source,
    "repeatFrom" to R.string.tasks_repeat_from
)

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun TaskActivitySheet(store: TasksStore, task: TaskItem, close: () -> Unit) {
    var filter by rememberSaveable { mutableStateOf("") }
    var rows by remember(filter) { mutableStateOf(emptyList<ActivityItem>()) }
    var offset by remember(filter) { mutableStateOf(0u) }
    var next by remember(filter) { mutableStateOf<UInt?>(null) }
    var loading by remember(filter) { mutableStateOf(true) }
    var failed by remember(filter) { mutableStateOf(false) }
    val now = store.clock()
    LaunchedEffect(filter, offset) {
        loading = true
        val selected = listOf(filter).filter { it.isNotEmpty() }
        val page = store.read { it.activity(task.id, selected, PAGE_SIZE, offset) }
        failed = page == null
        if (page != null) {
            rows = (rows + page.entries).distinctBy { it.id }
            next = if (page.hasMore) offset + page.entries.size.toUInt() else null
        }
        loading = false
    }
    MemrySheet(close, stringResource(R.string.tasks_activity_title), skipPartiallyExpanded = true) {
        Column(Modifier.padding(horizontal = Tokens.Space.screenInline)) {
            Text(task.title)
            Choice(
                stringResource(R.string.tasks_activity_filter),
                actions.mapValues { stringResource(it.value) },
                listOf(filter)
            ) { filter = it.single() }
            LazyColumn {
                val groups = rows.groupBy {
                    it.createdAtMs?.let { ms -> Instant.ofEpochMilli(ms).atZone(now.zone).toLocalDate() }
                }
                for ((day, entries) in groups) {
                    item {
                        val label = when (day) {
                            null -> stringResource(R.string.tasks_activity_undated)
                            now.toLocalDate() -> stringResource(R.string.tasks_tab_today)
                            now.toLocalDate().minusDays(1) -> stringResource(R.string.tasks_group_yesterday)
                            else -> TaskDates.longDateText(day.toString())
                        }
                        Text(label, style = Tokens.Typography.label.style)
                    }
                    items(entries, key = { it.id }) { ActivityRow(it, now) }
                }
                item {
                    when {
                        loading -> Text(stringResource(R.string.tasks_activity_loading))

                        failed -> Text(stringResource(R.string.tasks_activity_error))

                        rows.isEmpty() -> Text(stringResource(R.string.tasks_activity_empty))

                        next != null -> TextButton(onClick = { next?.let { offset = it } }) {
                            Text(stringResource(R.string.tasks_activity_more))
                        }
                    }
                    Text(pluralStringResource(R.plurals.tasks_activity_retention, RETENTION, RETENTION))
                }
            }
        }
    }
}

@Suppress("CyclomaticComplexMethod")
@Composable
private fun ActivityRow(entry: ActivityItem, now: ZonedDateTime) {
    val superseded = entry.action == "superseded"
    val actor = when {
        superseded -> R.string.tasks_activity_superseded
        entry.isThisDevice -> R.string.tasks_activity_you
        else -> R.string.tasks_activity_another
    }
    val label = entry.field?.let { fields[it] } ?: actions[entry.action]
    val locale = LocalLocale.current.platformLocale
    val formatter = remember(locale) { RelativeDateTimeFormatter.getInstance(locale) }
    val time = entry.createdAtMs?.let { relativeTime(formatter, (it - now.toInstant().toEpochMilli()) / SECOND) }
    Column(Modifier.semantics(mergeDescendants = true) {}.padding(vertical = Tokens.Space.small)) {
        Text(label?.let { stringResource(it) } ?: entry.field ?: entry.action)
        if (entry.field == "description") {
            val delta = descriptionDelta(entry.newValue)
            val change = pluralStringResource(R.plurals.tasks_activity_chars, abs(delta), delta)
            Text(
                when {
                    delta == 0 -> stringResource(R.string.tasks_activity_same)
                    delta > 0 -> "+$change"
                    else -> change
                }
            )
        } else {
            entry.oldValue?.let {
                Text(
                    activityValue(it, entry.field),
                    textDecoration = if (superseded) TextDecoration.LineThrough else null
                )
            }
            entry.newValue?.let { Text("→ " + activityValue(it, entry.field)) }
        }
        Text(listOfNotNull(stringResource(actor), time).joinToString(" · "), style = Tokens.Typography.caption.style)
    }
}

internal fun descriptionDelta(raw: String?): Int {
    val value = raw?.let { runCatching { Json.parseToJsonElement(it) }.getOrNull() }
    return ((value as? JsonObject)?.get("delta") as? JsonPrimitive)?.intOrNull ?: 0
}

@Composable
private fun activityValue(raw: String, field: String?): String {
    val value = runCatching { Json.parseToJsonElement(raw) }.getOrNull()
    val empty = stringResource(R.string.tasks_activity_blank)
    return when (value) {
        null, JsonNull -> empty

        is JsonArray -> value.joinToString { (it as? JsonPrimitive)?.content ?: it.toString() }.ifEmpty { empty }

        is JsonObject -> stringResource(R.string.tasks_activity_changed)

        is JsonPrimitive -> {
            val number = value.longOrNull
            when {
                field == "priority" && number != null && number in 0..MAX_PRIORITY ->
                    TaskListRules.priorityLabel(number).resolve()

                field in listOf("dueDate", "startDate", "completedAt", "archivedAt") ->
                    TaskDates.shortDate(value.content)

                else -> value.content.ifEmpty { empty }
            }
        }
    }
}

private fun relativeTime(formatter: RelativeDateTimeFormatter, seconds: Double): String {
    val (size, unit) = when {
        abs(seconds) < MINUTE -> 1 to RelativeDateTimeFormatter.RelativeDateTimeUnit.SECOND
        abs(seconds) < HOUR -> MINUTE to RelativeDateTimeFormatter.RelativeDateTimeUnit.MINUTE
        abs(seconds) < DAY -> HOUR to RelativeDateTimeFormatter.RelativeDateTimeUnit.HOUR
        else -> DAY to RelativeDateTimeFormatter.RelativeDateTimeUnit.DAY
    }
    return formatter.format(round(seconds / size), unit)
}
