package com.memrynote.app.features.reminders

import android.content.Context
import android.text.format.DateFormat
import com.memrynote.app.R
import java.time.DayOfWeek
import java.time.Duration
import java.time.Instant
import java.time.ZoneId
import java.time.ZoneOffset
import java.time.ZonedDateTime
import java.time.format.DateTimeFormatter
import java.time.format.DateTimeParseException
import java.util.Locale
import kotlin.math.ceil

data class ReminderTimeFormat(val locale: Locale, val is24Hour: Boolean)

data class ReminderPreset(val id: String, val label: String, val detail: String?, val instant: Instant)

sealed interface ReminderOrigin {
    data class Preset(val id: String) : ReminderOrigin

    data object Custom : ReminderOrigin
}

interface ReminderPresetStrings {
    val laterToday: String
    val tomorrow: String
    val tomorrowDetail: String
    val nextWeek: String
    val nextWeekDetail: String
    val inOneMonth: String
    val sameDayNextMonth: String
    val tomorrowMorning: String

    fun inHours(count: Int): String

    fun snoozeInMinutes(count: Int): String

    fun snoozeInHours(count: Int): String

    fun todayAt(time: String): String

    fun tomorrowAt(time: String): String

    fun dateAt(day: String, time: String): String
}

class AndroidReminderPresetStrings(private val context: Context) : ReminderPresetStrings {
    override val laterToday: String
        get() = context.getString(R.string.reminders_preset_later_today)

    override val tomorrow: String
        get() = context.getString(R.string.reminders_preset_tomorrow)

    override val tomorrowDetail: String
        get() = context.getString(R.string.reminders_preset_tomorrow_detail)

    override val nextWeek: String
        get() = context.getString(R.string.reminders_preset_next_week)

    override val nextWeekDetail: String
        get() = context.getString(R.string.reminders_preset_next_week_detail)

    override val inOneMonth: String
        get() = context.getString(R.string.reminders_preset_in_one_month)

    override val sameDayNextMonth: String
        get() = context.getString(R.string.reminders_preset_same_day_next_month)

    override val tomorrowMorning: String
        get() = context.getString(R.string.reminders_snooze_tomorrow_morning)

    override fun inHours(count: Int): String =
        context.resources.getQuantityString(R.plurals.reminders_preset_in_hours, count, count)

    override fun snoozeInMinutes(count: Int): String =
        context.resources.getQuantityString(R.plurals.reminders_snooze_in_minutes, count, count)

    override fun snoozeInHours(count: Int): String =
        context.resources.getQuantityString(R.plurals.reminders_snooze_in_hours, count, count)

    override fun todayAt(time: String): String = context.getString(R.string.reminders_today_at, time)

    override fun tomorrowAt(time: String): String = context.getString(R.string.reminders_tomorrow_at, time)

    override fun dateAt(day: String, time: String): String = context.getString(R.string.reminders_date_at, day, time)
}

object EnglishReminderPresetStrings : ReminderPresetStrings {
    override val laterToday: String = "Later Today"
    override val tomorrow: String = "Tomorrow"
    override val tomorrowDetail: String = "Tomorrow at 9 AM"
    override val nextWeek: String = "Next Week"
    override val nextWeekDetail: String = "Monday at 9 AM"
    override val inOneMonth: String = "In 1 Month"
    override val sameDayNextMonth: String = "Same day next month"
    override val tomorrowMorning: String = "Tomorrow Morning"

    override fun inHours(count: Int): String = if (count == 1) "In 1 hour" else "In $count hours"

    override fun snoozeInMinutes(count: Int): String = if (count == 1) "In 1 Minute" else "In $count Minutes"

    override fun snoozeInHours(count: Int): String = if (count == 1) "In 1 Hour" else "In $count Hours"

    override fun todayAt(time: String): String = "Today at $time"

    override fun tomorrowAt(time: String): String = "Tomorrow at $time"

    override fun dateAt(day: String, time: String): String = "$day at $time"
}

@Suppress("TooManyFunctions")
object ReminderPresets {
    private const val DEFAULT_MORNING_HOUR = 9
    private const val LATER_TODAY_OFFSET_HOURS = 4
    private const val EVENING_CUTOFF_HOUR = 17
    private const val NIGHT_CUTOFF_HOUR = 20
    private const val SNOOZE_15_MIN = 15L
    private const val SNOOZE_1_HOUR = 1L
    private const val SNOOZE_3_HOURS = 3L
    private const val DAYS_PER_WEEK = 7
    private const val SECONDS_PER_DAY = 86_400.0

    private val ISO_FORMATTER: DateTimeFormatter =
        DateTimeFormatter.ofPattern("yyyy-MM-dd'T'HH:mm:ss.SSS'Z'", Locale.ROOT)
            .withZone(ZoneOffset.UTC)

    fun standard(
        now: Instant,
        zone: ZoneId = ZoneId.systemDefault(),
        strings: ReminderPresetStrings = EnglishReminderPresetStrings
    ): List<ReminderPreset> {
        val localNow = now.atZone(zone)
        return listOf(
            ReminderPreset(
                id = "later-today",
                label = strings.laterToday,
                detail = strings.inHours(LATER_TODAY_OFFSET_HOURS),
                instant = laterToday(localNow).toInstant()
            ),
            ReminderPreset(
                id = "tomorrow",
                label = strings.tomorrow,
                detail = strings.tomorrowDetail,
                instant = inDays(1, DEFAULT_MORNING_HOUR, localNow).toInstant()
            ),
            ReminderPreset(
                id = "next-week",
                label = strings.nextWeek,
                detail = strings.nextWeekDetail,
                instant = nextMonday(DEFAULT_MORNING_HOUR, localNow).toInstant()
            ),
            ReminderPreset(
                id = "in-one-month",
                label = strings.inOneMonth,
                detail = strings.sameDayNextMonth,
                instant = inMonths(1, DEFAULT_MORNING_HOUR, localNow).toInstant()
            )
        )
    }

    fun snooze(
        now: Instant,
        zone: ZoneId = ZoneId.systemDefault(),
        strings: ReminderPresetStrings = EnglishReminderPresetStrings
    ): List<ReminderPreset> {
        val localNow = now.atZone(zone)
        return listOf(
            ReminderPreset(
                id = "in-15-min",
                label = strings.snoozeInMinutes(SNOOZE_15_MIN.toInt()),
                detail = null,
                instant = now.plus(Duration.ofMinutes(SNOOZE_15_MIN))
            ),
            ReminderPreset(
                id = "in-1-hour",
                label = strings.snoozeInHours(SNOOZE_1_HOUR.toInt()),
                detail = null,
                instant = now.plus(Duration.ofHours(SNOOZE_1_HOUR))
            ),
            ReminderPreset(
                id = "in-3-hours",
                label = strings.snoozeInHours(SNOOZE_3_HOURS.toInt()),
                detail = null,
                instant = now.plus(Duration.ofHours(SNOOZE_3_HOURS))
            ),
            ReminderPreset(
                id = "tomorrow-morning",
                label = strings.tomorrowMorning,
                detail = null,
                instant = inDays(1, DEFAULT_MORNING_HOUR, localNow).toInstant()
            )
        )
    }

    fun laterToday(now: ZonedDateTime): ZonedDateTime {
        val hour = now.hour
        return when {
            hour >= NIGHT_CUTOFF_HOUR -> inDays(1, DEFAULT_MORNING_HOUR, now)
            hour >= EVENING_CUTOFF_HOUR -> atHour(NIGHT_CUTOFF_HOUR, now)
            else -> atHour(hour + LATER_TODAY_OFFSET_HOURS, now)
        }
    }

    fun nextMonday(hour: Int, from: ZonedDateTime): ZonedDateTime {
        val days =
            when (from.dayOfWeek) {
                DayOfWeek.SUNDAY -> 1
                DayOfWeek.MONDAY -> DAYS_PER_WEEK
                else -> (DayOfWeek.MONDAY.value - from.dayOfWeek.value + DAYS_PER_WEEK) % DAYS_PER_WEEK
            }
        return inDays(days, hour, from)
    }

    fun inDays(days: Int, hour: Int, from: ZonedDateTime): ZonedDateTime = atHour(hour, from.plusDays(days.toLong()))

    fun inMonths(months: Int, hour: Int, from: ZonedDateTime): ZonedDateTime =
        atHour(hour, from.plusMonths(months.toLong()))

    @Suppress("LongParameterList")
    fun text(
        instant: Instant,
        now: Instant,
        zone: ZoneId = ZoneId.systemDefault(),
        format: ReminderTimeFormat = ReminderTimeFormat(Locale.getDefault(), is24Hour = false),
        strings: ReminderPresetStrings = EnglishReminderPresetStrings,
        patternResolver: (Locale, String) -> String = ::resolveBestPattern
    ): String {
        val target = instant.atZone(zone)
        val current = now.atZone(zone)
        val timePattern = patternResolver(format.locale, if (format.is24Hour) "Hm" else "hma")
        val time = DateTimeFormatter.ofPattern(timePattern, format.locale).format(target)
        val targetDate = target.toLocalDate()
        val currentDate = current.toLocalDate()
        return when (targetDate) {
            currentDate -> strings.todayAt(time)

            currentDate.plusDays(1) -> strings.tomorrowAt(time)

            else -> {
                val daysUntil = ceil(Duration.between(now, instant).toMillis() / 1000.0 / SECONDS_PER_DAY).toInt()
                val day =
                    when {
                        daysUntil < DAYS_PER_WEEK -> DateTimeFormatter.ofPattern("EEEE", format.locale).format(target)

                        target.year == current.year -> {
                            val monthDayPattern = patternResolver(format.locale, "MMMd")
                            DateTimeFormatter.ofPattern(monthDayPattern, format.locale).format(target)
                        }

                        else -> {
                            val fullPattern = patternResolver(format.locale, "yMMMd")
                            DateTimeFormatter.ofPattern(fullPattern, format.locale).format(target)
                        }
                    }
                strings.dateAt(day, time)
            }
        }
    }

    fun instant(iso: String): Instant? = try {
        Instant.parse(iso)
    } catch (_: DateTimeParseException) {
        null
    }

    fun iso(instant: Instant): String = ISO_FORMATTER.format(instant)

    private fun atHour(hour: Int, day: ZonedDateTime): ZonedDateTime =
        day.withHour(hour).withMinute(0).withSecond(0).withNano(0)

    private fun resolveBestPattern(locale: Locale, skeleton: String): String = try {
        DateFormat.getBestDateTimePattern(locale, skeleton)
    } catch (_: RuntimeException) {
        fallbackPattern(skeleton)
    }

    private fun fallbackPattern(skeleton: String): String = when (skeleton) {
        "Hm" -> "HH:mm"
        "hma" -> "h:mm a"
        "MMMd" -> "MMM d"
        "yMMMd" -> "MMM d, yyyy"
        else -> skeleton
    }
}
