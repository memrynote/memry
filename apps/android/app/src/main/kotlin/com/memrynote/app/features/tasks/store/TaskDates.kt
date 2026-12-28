package com.memrynote.app.features.tasks.store

import android.content.Context
import android.text.format.DateFormat
import android.text.format.DateUtils
import com.memrynote.app.R
import com.memrynote.app.core.UiText
import com.memrynote.core.TaskDayBounds
import java.time.Instant
import java.time.LocalDate
import java.time.LocalTime
import java.time.OffsetDateTime
import java.time.ZoneId
import java.time.ZonedDateTime
import java.time.format.DateTimeFormatter
import java.time.format.DateTimeParseException
import java.time.temporal.ChronoUnit
import java.util.Locale

private const val DAY_KEY_LENGTH = 10
private const val UPCOMING_MAX_DAYS = 6L
private const val MAX_HOUR = 23
private const val MAX_MINUTE = 59

@Suppress("TooManyFunctions")
object TaskDates {
    private val localInstantFormatter: DateTimeFormatter =
        DateTimeFormatter.ofPattern("yyyy-MM-dd'T'HH:mm:ss", Locale.ROOT)

    fun localInstant(now: ZonedDateTime): String = localInstantFormatter.format(now)

    fun key(now: ZonedDateTime): String = DateTimeFormatter.ISO_LOCAL_DATE.format(now.toLocalDate())

    fun key(date: LocalDate): String = DateTimeFormatter.ISO_LOCAL_DATE.format(date)

    @Suppress("SwallowedException")
    fun parseDay(raw: String?): LocalDate? {
        if (raw.isNullOrBlank() || raw.length < DAY_KEY_LENGTH) return null
        return try {
            LocalDate.parse(raw.substring(0, DAY_KEY_LENGTH), DateTimeFormatter.ISO_LOCAL_DATE)
        } catch (_: DateTimeParseException) {
            null
        }
    }

    @Suppress("SwallowedException")
    fun parseInstant(stamp: String?, zone: ZoneId = ZoneId.systemDefault()): Instant? {
        if (stamp.isNullOrBlank()) return null
        return try {
            Instant.parse(stamp)
        } catch (_: DateTimeParseException) {
            try {
                OffsetDateTime.parse(stamp).toInstant()
            } catch (_: DateTimeParseException) {
                parseDay(stamp)?.atStartOfDay(zone)?.toInstant()
            }
        }
    }

    fun dayBounds(now: ZonedDateTime): TaskDayBounds {
        val day = now.toLocalDate()
        val zone = now.zone
        val start = day.atStartOfDay(zone).toInstant().toEpochMilli()
        val end = day.plusDays(1).atStartOfDay(zone).toInstant().toEpochMilli()
        return TaskDayBounds(startMs = start, endMs = end)
    }

    fun shortDate(dayKey: String, locale: Locale = Locale.getDefault()): String {
        val date = parseDay(dayKey) ?: return dayKey
        return formatLocalized(date, "MMMd", "MMM d", locale)
    }

    fun weekdayDate(dayKey: String, locale: Locale = Locale.getDefault()): String {
        val date = parseDay(dayKey) ?: return dayKey
        return formatLocalized(date, "EEEMMMd", "EEE, MMM d", locale)
    }

    fun shortWeekday(dayKey: String, locale: Locale = Locale.getDefault()): String {
        val date = parseDay(dayKey) ?: return dayKey
        return DateTimeFormatter.ofPattern("EEE", locale).format(date)
    }

    fun subtitleDay(date: LocalDate, locale: Locale = Locale.getDefault()): String =
        formatLocalized(date, "EEEEMMMd", "EEEE, MMM d", locale)

    fun createdDate(
        stamp: String?,
        zone: ZoneId = ZoneId.systemDefault(),
        locale: Locale = Locale.getDefault()
    ): String? {
        val instant = parseInstant(stamp, zone) ?: return null
        val local = instant.atZone(zone).toLocalDate()
        return formatLocalized(local, "yMMMd", "MMM d, yyyy", locale)
    }

    fun longDateText(dayKey: String, locale: Locale = Locale.getDefault()): String {
        val date = parseDay(dayKey) ?: return dayKey
        return formatLocalized(date, "EEEEyMMMMd", "EEEE, MMMM d, yyyy", locale)
    }

    fun relativeEdited(stamp: String?, now: ZonedDateTime): String? {
        val instant = parseInstant(stamp, now.zone) ?: return null
        return DateUtils.getRelativeTimeSpanString(
            instant.toEpochMilli(),
            now.toInstant().toEpochMilli(),
            DateUtils.MINUTE_IN_MILLIS,
            DateUtils.FORMAT_ABBREV_RELATIVE
        ).toString()
    }

    internal fun formatLocalized(date: LocalDate, skeleton: String, fallbackPattern: String, locale: Locale): String {
        val pattern = bestPatternOrNull(locale, skeleton) ?: fallbackPattern
        return try {
            DateTimeFormatter.ofPattern(pattern, locale).format(date)
        } catch (_: IllegalArgumentException) {
            DateTimeFormatter.ofPattern(fallbackPattern, locale).format(date)
        }
    }

    @Suppress("TooGenericExceptionCaught", "SwallowedException")
    private fun bestPatternOrNull(locale: Locale, skeleton: String): String? = try {
        DateFormat.getBestDateTimePattern(locale, skeleton)?.takeIf { it.isNotBlank() }
    } catch (_: Throwable) {
        null
    }
}

object TaskTimeText {
    const val DEFAULT_TIME: String = "09:00"

    fun parseHourMinute(time: String): Pair<Int, Int>? {
        val parts = time.split(":")
        val hour = parts.getOrNull(0)?.toIntOrNull()?.takeIf { it in 0..MAX_HOUR }
        val minute = parts.getOrNull(1)?.toIntOrNull()?.takeIf { it in 0..MAX_MINUTE }
        return if (hour != null && minute != null) hour to minute else null
    }

    fun formatHourMinute(hour: Int, minute: Int): String =
        String.format(Locale.ROOT, "%02d:%02d", hour.coerceIn(0, MAX_HOUR), minute.coerceIn(0, MAX_MINUTE))

    fun prettyTime(time: String, is24Hour: Boolean, locale: Locale = Locale.getDefault()): String? {
        val (hour, minute) = parseHourMinute(time) ?: return null
        val localTime = LocalTime.of(hour, minute)
        val pattern = if (is24Hour) "HH:mm" else "h:mm a"
        return DateTimeFormatter.ofPattern(pattern, locale).format(localTime)
    }

    fun prettyTime(time: String, context: Context): String? = prettyTime(
        time = time,
        is24Hour = DateFormat.is24HourFormat(context),
        locale = Locale.getDefault()
    )
}

data class TaskDueLabel(val day: UiText, val time: String?, val tone: Tone) {
    enum class Tone {
        OVERDUE,
        TODAY,
        TOMORROW,
        UPCOMING,
        LATER,
        DONE
    }

    fun formatText(resolveDay: (UiText) -> String, omittingDay: Boolean = false): String? {
        if (omittingDay) return time
        val dayStr = resolveDay(day)
        return if (time != null) "$dayStr $time" else dayStr
    }

    companion object {
        @Suppress("LongParameterList", "ReturnCount")
        fun make(
            date: String,
            time: String?,
            today: String,
            isDone: Boolean,
            is24Hour: Boolean = false,
            locale: Locale = Locale.getDefault()
        ): TaskDueLabel? {
            val due = TaskDates.parseDay(date) ?: return null
            val now = TaskDates.parseDay(today) ?: return null
            val days = ChronoUnit.DAYS.between(now, due)
            val (dayText, rawTone) =
                when {
                    days < -1L ->
                        UiText.Literal(TaskDates.formatLocalized(due, "MMMd", "MMM d", locale)) to Tone.OVERDUE

                    days == -1L ->
                        UiText.Resource(R.string.tasks_group_yesterday) to Tone.OVERDUE

                    days == 0L ->
                        UiText.Resource(R.string.tasks_tab_today) to Tone.TODAY

                    days == 1L ->
                        UiText.Resource(R.string.tasks_tab_tomorrow) to Tone.TOMORROW

                    days in 2L..UPCOMING_MAX_DAYS ->
                        UiText.Literal(DateTimeFormatter.ofPattern("EEEE", locale).format(due)) to Tone.UPCOMING

                    else -> {
                        val sameYear = due.year == now.year
                        val formatted =
                            if (sameYear) {
                                TaskDates.formatLocalized(due, "MMMd", "MMM d", locale)
                            } else {
                                TaskDates.formatLocalized(due, "yMMMd", "MMM d, yyyy", locale)
                            }
                        UiText.Literal(formatted) to Tone.LATER
                    }
                }
            val pretty = time?.let { TaskTimeText.prettyTime(it, is24Hour = is24Hour, locale = locale) }
            return TaskDueLabel(
                day = dayText,
                time = pretty,
                tone = if (isDone) Tone.DONE else rawTone
            )
        }
    }
}
