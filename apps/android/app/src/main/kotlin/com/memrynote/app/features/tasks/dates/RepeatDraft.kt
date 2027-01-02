package com.memrynote.app.features.tasks.dates

import androidx.compose.runtime.saveable.Saver
import com.memrynote.app.features.tasks.composer.SavedRepeatRule
import com.memrynote.app.features.tasks.store.DraftReminder
import com.memrynote.core.RepeatRule
import java.time.LocalDate
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json

private const val WEEK = 7
private const val LAST = 5L
private const val DEFAULT_COUNT = 10L

@Serializable
internal data class RepeatDraft(
    val frequency: String,
    val interval: Long,
    val days: List<Long>,
    val monthly: String,
    val day: Long,
    val ordinal: Long,
    val weekday: Long,
    val end: String,
    val endDate: String?,
    val count: Long,
    val completed: Long,
    val created: String?
) {
    fun toggle(value: Long): RepeatDraft = when {
        value !in days -> copy(days = days + value)
        days.size > 1 -> copy(days = days - value)
        else -> this
    }

    fun rule(): RepeatRule {
        val month = monthly.takeIf { frequency == "monthly" }
        return RepeatRule(
            frequency = frequency,
            interval = interval,
            daysOfWeek = days.sorted().takeIf { frequency == "weekly" },
            monthlyType = month,
            dayOfMonth = day.takeIf { month == "dayOfMonth" },
            weekOfMonth = ordinal.takeIf { month == "weekPattern" },
            dayOfWeekForMonth = weekday.takeIf { month == "weekPattern" },
            endType = end,
            endDate = endDate.takeIf { end == "date" },
            endCount = count.takeIf { end == "count" },
            completedCount = completed,
            createdAt = created
        )
    }

    companion object {
        val saver = Saver<RepeatDraft, String>(
            save = { Json.encodeToString(it) },
            restore = { Json.decodeFromString(it) }
        )

        fun from(anchor: LocalDate, rule: RepeatRule? = null): RepeatDraft {
            val weekday = (anchor.dayOfWeek.value % WEEK).toLong()
            val day = anchor.dayOfMonth.toLong()
            return RepeatDraft(
                frequency = rule?.frequency ?: "weekly",
                interval = rule?.interval ?: 1,
                days = rule?.daysOfWeek.orEmpty().ifEmpty { listOf(weekday) },
                monthly = rule?.monthlyType ?: "dayOfMonth",
                day = rule?.dayOfMonth ?: day,
                ordinal = rule?.weekOfMonth ?: if (day + WEEK > anchor.lengthOfMonth()) LAST else (day - 1) / WEEK + 1,
                weekday = rule?.dayOfWeekForMonth ?: weekday,
                end = rule?.endType ?: "never",
                endDate = rule?.endDate,
                count = rule?.endCount ?: DEFAULT_COUNT,
                completed = rule?.completedCount ?: 0,
                created = rule?.createdAt
            )
        }
    }
}

internal fun repeatPresets(anchor: LocalDate): List<RepeatRule> {
    val base = RepeatDraft.from(anchor)
    return listOf(
        base.copy(frequency = "daily"),
        base.copy(days = (1L..5L).toList()),
        base,
        base.copy(interval = 2),
        base.copy(frequency = "monthly"),
        base.copy(frequency = "monthly", monthly = "weekPattern"),
        base.copy(frequency = "yearly")
    ).map { it.rule() }
}

internal fun RepeatRule.matchesPreset(other: RepeatRule): Boolean = copy(createdAt = null, completedCount = 0) == other

@Serializable
private data class SavedWhen(
    val date: String?,
    val time: String?,
    val rule: SavedRepeatRule?,
    val from: String?,
    val start: String?,
    val reminder: DraftReminder? = null
)

internal val whenSaver = Saver<TaskWhenDraft, String>(
    save = {
        val rule = it.rule?.let(SavedRepeatRule::from)
        Json.encodeToString(SavedWhen(it.date, it.time, rule, it.repeatFrom, it.startDate, it.reminder))
    },
    restore = {
        val saved = Json.decodeFromString<SavedWhen>(it)
        TaskWhenDraft(saved.date, saved.time, saved.rule?.toCore(), saved.from, saved.start, saved.reminder)
    }
)
