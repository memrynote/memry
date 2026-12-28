package com.memrynote.app.features.tasks.store

import com.memrynote.app.R
import com.memrynote.app.core.UiText
import com.memrynote.core.ParsedDate
import com.memrynote.core.RepeatRule
import java.time.DayOfWeek
import java.util.Locale

data class TaskDateSuggestion(val kind: Kind, val date: String) {
    enum class Kind(val rawValue: String, val phrase: String, val label: UiText) {
        TODAY("today", "today", UiText.Resource(R.string.tasks_tab_today)),
        TOMORROW("tomorrow", "tomorrow", UiText.Resource(R.string.tasks_tab_tomorrow)),
        WEEKEND("weekend", "this weekend", UiText.Resource(R.string.tasks_date_this_weekend)),
        NEXT_WEEK("nextWeek", "next week", UiText.Resource(R.string.tasks_date_next_week))
    }
}

sealed interface TaskDateReading {
    data object Empty : TaskDateReading

    data class Resolved(val parsed: ParsedDate) : TaskDateReading

    data object Typing : TaskDateReading

    data object NotUnderstood : TaskDateReading
}

data class TaskWhenReading(val date: String?, val time: String?, val rule: RepeatRule?, val display: UiText)

fun TasksStore.parsedDate(input: String): ParsedDate? = parsing.parseDate(input = input, now = localNow())

fun TasksStore.dateReading(input: String): TaskDateReading = when {
    input.trim().isEmpty() -> TaskDateReading.Empty

    else ->
        parsedDate(input)?.let { TaskDateReading.Resolved(it) }
            ?: if (parsing.isTimeInProgress(query = input, now = localNow())) {
                TaskDateReading.Typing
            } else {
                TaskDateReading.NotUnderstood
            }
}

fun TasksStore.dateGhost(input: String): String? {
    val candidate = if (input.trim().isEmpty()) null else parsing.predictDate(query = input, now = localNow())
    val matches =
        candidate != null &&
            candidate.length > input.length &&
            candidate.lowercase(Locale.ROOT).startsWith(input.lowercase(Locale.ROOT))
    return if (matches) candidate.substring(input.length) else null
}

fun TasksStore.dateSuggestions(): List<TaskDateSuggestion> {
    val dow = clock().dayOfWeek
    val isWeekend = dow == DayOfWeek.SATURDAY || dow == DayOfWeek.SUNDAY
    return TaskDateSuggestion.Kind.entries.mapNotNull { kind ->
        if (kind == TaskDateSuggestion.Kind.WEEKEND && isWeekend) {
            null
        } else {
            parsedDate(kind.phrase)?.let { TaskDateSuggestion(kind = kind, date = it.date) }
        }
    }
}

@Suppress("ReturnCount")
suspend fun TasksStore.whenReading(
    input: String,
    is24Hour: Boolean = false,
    locale: Locale = Locale.getDefault()
): TaskWhenReading? {
    val trimmed = input.trim()
    if (trimmed.isEmpty()) return null
    parsedDate(trimmed)?.let { parsed ->
        return TaskWhenReading(
            date = parsed.date,
            time = parsed.time,
            rule = null,
            display = UiText.Literal(parsed.displayText)
        )
    }
    val parsed = parseQuickAdd(trimmed) ?: return null
    val rule = parsed.repeat ?: return null
    val rest = parsed.title.trim()
    val extra = if (rest.isEmpty()) null else parsedDate(rest)
    val extraTime = extra?.time ?: if (rest.isEmpty()) null else parsedDate("today $rest")?.time
    val date = parsed.dueDate ?: extra?.date
    val time = if (date == null) null else parsed.dueTime ?: extraTime
    val summary = TaskListRules.repeatSummary(frequency = rule.frequency, interval = rule.interval)
    val day = date?.let { TaskDates.shortWeekday(it, locale) }
    val clock = time?.let { TaskTimeText.prettyTime(it, is24Hour = is24Hour, locale = locale) }
    val whenPart = listOfNotNull(day, clock).joinToString(separator = " ")
    val display =
        if (whenPart.isEmpty()) {
            summary
        } else {
            UiText.Resource(R.string.tasks_date_with_time, summary, whenPart)
        }
    return TaskWhenReading(date = date, time = time, rule = rule, display = display)
}
