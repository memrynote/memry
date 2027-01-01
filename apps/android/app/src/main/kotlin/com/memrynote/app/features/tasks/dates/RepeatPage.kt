package com.memrynote.app.features.tasks.dates

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Button
import androidx.compose.material3.FilterChip
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalLocale
import androidx.compose.ui.res.stringResource
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.memrynote.app.R
import com.memrynote.app.core.resolve
import com.memrynote.app.design.Tokens
import com.memrynote.app.features.tasks.filters.Choice
import com.memrynote.app.features.tasks.store.TaskDates
import com.memrynote.app.features.tasks.store.TaskListRules
import com.memrynote.app.features.tasks.store.TasksStore
import com.memrynote.core.RepeatRule
import com.memrynote.core.repeatPreview
import java.text.DateFormatSymbols
import java.time.LocalDate

private const val INTERVAL_MAX = 99L
private const val COUNT_MAX = 999L
private const val PREVIEW_SIZE = 5u
private const val FRIDAY = 5L
private const val MAX_DAY = 31

@Composable
private fun weekdays(): List<String> = DateFormatSymbols(LocalLocale.current.platformLocale).weekdays.drop(1)

@Composable
private fun ordinals(): List<String> = listOf(
    stringResource(R.string.tasks_repeat_first),
    stringResource(R.string.tasks_repeat_second),
    stringResource(R.string.tasks_repeat_third),
    stringResource(R.string.tasks_repeat_fourth),
    stringResource(R.string.tasks_repeat_last)
)

@Composable
internal fun repeatSummary(rule: RepeatRule): String {
    val base = TaskListRules.repeatSummary(rule.frequency, rule.interval).resolve()
    val days = weekdays()
    return when (rule.frequency) {
        "daily" -> if (rule.interval == 1L) stringResource(R.string.tasks_repeat_day) else base

        "weekly" -> {
            val selected = rule.daysOfWeek.orEmpty()
            if (rule.interval == 1L && selected == (1L..FRIDAY).toList()) {
                stringResource(R.string.tasks_repeat_weekdays)
            } else {
                listOf(base, selected.mapNotNull { days.getOrNull(it.toInt()) }.joinToString())
                    .filter { it.isNotEmpty() }.joinToString(" · ")
            }
        }

        "monthly" -> {
            val ordinal = rule.weekOfMonth?.toInt()?.let { ordinals().getOrNull(it - 1) }
            val day = rule.dayOfWeekForMonth?.toInt()?.let { days.getOrNull(it) }
            val value = rule.dayOfMonth?.toString() ?: listOfNotNull(ordinal, day).joinToString(" ")
            if (rule.interval == 1L) stringResource(R.string.tasks_repeat_month, value) else "$base · $value"
        }

        else -> base
    }
}

@Composable
internal fun RepeatPage(
    store: TasksStore,
    original: TaskWhenDraft,
    draft: TaskWhenDraft,
    change: (TaskWhenDraft) -> Unit
) {
    val anchor = TaskDates.parseDay(draft.date) ?: store.clock().toLocalDate()
    var custom by rememberSaveable { mutableStateOf(false) }
    if (custom) {
        RepeatEditor(store, anchor, draft.rule) {
            change(draft.copy(rule = it))
            custom = false
        }
        return
    }
    Column(Modifier.verticalScroll(rememberScrollState()).padding(horizontal = Tokens.Space.screenInline)) {
        original.rule?.let { rule ->
            Text(repeatSummary(rule))
            Text(stringResource(R.string.tasks_filter_completed) + ": " + rule.completedCount)
        }
        TextButton(onClick = { change(draft.copy(rule = null, repeatFrom = null)) }) {
            Text(stringResource(R.string.tasks_repeat_never))
        }
        for (preset in repeatPresets(anchor)) {
            val title = if (preset.frequency == "yearly") {
                stringResource(R.string.tasks_repeat_year, TaskDates.shortDate(anchor.toString()))
            } else {
                repeatSummary(preset)
            }
            FilterChip(
                selected = draft.rule?.matchesPreset(preset) == true,
                onClick = {
                    val rule = original.rule?.takeIf { it.matchesPreset(preset) } ?: preset
                    change(draft.copy(rule = rule))
                },
                label = { Text(title) }
            )
        }
        TextButton(onClick = { custom = true }) { Text(stringResource(R.string.tasks_repeat_custom)) }
        if (draft.rule != null) {
            Text(stringResource(R.string.tasks_repeat_from))
            FlowRow(horizontalArrangement = Arrangement.spacedBy(Tokens.Space.small)) {
                for (from in listOf("due", "completion")) {
                    val label = if (from ==
                        "due"
                    ) {
                        R.string.tasks_sort_field_due_date
                    } else {
                        R.string.tasks_repeat_completion
                    }
                    FilterChip(
                        selected = (draft.repeatFrom ?: "due") == from,
                        onClick = {
                            val value = from.takeUnless { it == "due" && original.repeatFrom == null }
                            change(draft.copy(repeatFrom = value))
                        },
                        label = { Text(stringResource(label)) }
                    )
                }
            }
        }
    }
}

@Suppress("LongMethod")
@Composable
private fun RepeatEditor(store: TasksStore, anchor: LocalDate, initial: RepeatRule?, save: (RepeatRule) -> Unit) {
    var draft by rememberSaveable(stateSaver = RepeatDraft.saver) { mutableStateOf(RepeatDraft.from(anchor, initial)) }
    val rule = draft.rule()
    var preview by remember(rule) { mutableStateOf(emptyList<String>()) }
    LaunchedEffect(rule, anchor) {
        preview = store.read { repeatPreview(rule, anchor.toString(), PREVIEW_SIZE) }.orEmpty()
    }
    Column(
        Modifier.verticalScroll(rememberScrollState()).padding(horizontal = Tokens.Space.screenInline),
        verticalArrangement = Arrangement.spacedBy(Tokens.Space.small)
    ) {
        Stepper(draft.interval, INTERVAL_MAX) { draft = draft.copy(interval = it) }
        Choice(
            stringResource(R.string.tasks_repeat_freq),
            listOf("daily", "weekly", "monthly", "yearly").associateWith {
                TaskListRules.repeatSummary(it, 1).resolve()
            },
            listOf(draft.frequency)
        ) { draft = draft.copy(frequency = it.first()) }
        if (draft.frequency == "weekly") {
            Text(stringResource(R.string.tasks_repeat_on_days))
            FlowRow {
                weekdays().forEachIndexed { index, label ->
                    val day = index.toLong()
                    FilterChip(day in draft.days, { draft = draft.toggle(day) }, { Text(label) })
                }
            }
        }
        if (draft.frequency == "monthly") Monthly(draft) { draft = it }
        Choice(
            stringResource(R.string.tasks_repeat_ends),
            mapOf(
                "never" to stringResource(R.string.tasks_repeat_never),
                "date" to stringResource(R.string.tasks_repeat_on),
                "count" to stringResource(R.string.tasks_repeat_after)
            ),
            listOf(draft.end)
        ) { draft = draft.copy(end = it.first(), endDate = draft.endDate ?: store.today()) }
        if (draft.end == "count") Stepper(draft.count, COUNT_MAX) { draft = draft.copy(count = it) }
        if (draft.end == "date") {
            val today = store.clock().toLocalDate()
            TaskMonthCalendar(
                selectedDate = TaskDates.parseDay(draft.endDate),
                today = today,
                weekStartsOn = store.weekStartsOn.collectAsStateWithLifecycle().value,
                onSelectDate = { if (it >= today) draft = draft.copy(endDate = it.toString()) },
                showTodayButton = true,
                tagPrefix = "tasks.repeat.end"
            )
        }
        Text(stringResource(R.string.tasks_repeat_preview))
        for (date in preview) Text(TaskDates.longDateText(date))
        Button(onClick = { save(rule) }) { Text(stringResource(R.string.tasks_filter_confirm)) }
    }
}

@Composable
private fun Monthly(draft: RepeatDraft, change: (RepeatDraft) -> Unit) {
    val labels = weekdays()
    val day = draft.day.toString()
    val ordinal = ordinals()
    Choice(
        stringResource(R.string.tasks_repeat_repeat_on),
        mapOf(
            "dayOfMonth" to day,
            "weekPattern" to listOfNotNull(
                ordinal.getOrNull(draft.ordinal.toInt() - 1),
                labels.getOrNull(draft.weekday.toInt())
            ).joinToString(" ")
        ),
        listOf(draft.monthly)
    ) { change(draft.copy(monthly = it.first())) }
    if (draft.monthly == "dayOfMonth") {
        Choice("", (1..MAX_DAY).associate { it.toString() to it.toString() }, listOf(day)) {
            change(draft.copy(day = it.first().toLong()))
        }
    } else {
        Choice("", ordinal.indices.associate { (it + 1).toString() to ordinal[it] }, listOf(draft.ordinal.toString())) {
            change(draft.copy(ordinal = it.first().toLong()))
        }
        Choice("", labels.indices.associate { it.toString() to labels[it] }, listOf(draft.weekday.toString())) {
            change(draft.copy(weekday = it.first().toLong()))
        }
    }
}

@Composable
private fun Stepper(value: Long, max: Long, change: (Long) -> Unit) {
    Row(verticalAlignment = Alignment.CenterVertically) {
        TextButton(enabled = value > 1, onClick = { change(value - 1) }) { Text("−") }
        Text(value.toString())
        TextButton(enabled = value < max, onClick = { change(value + 1) }) { Text("+") }
    }
}
