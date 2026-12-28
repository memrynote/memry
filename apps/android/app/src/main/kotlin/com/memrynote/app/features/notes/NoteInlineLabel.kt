package com.memrynote.app.features.notes

import com.memrynote.core.InlineRun
import java.net.IDN
import java.time.DayOfWeek
import java.time.Instant
import java.time.LocalDate
import java.time.OffsetDateTime
import java.time.ZoneId
import java.time.ZoneOffset
import java.time.format.DateTimeFormatter
import java.time.format.DateTimeParseException
import java.time.format.FormatStyle
import java.time.format.TextStyle
import java.time.temporal.ChronoUnit
import java.time.temporal.TemporalAdjusters
import java.util.Locale

data class WikiLiteralMatch(val range: IntRange, val target: String, val label: String)

object WikiLiteralParser {
    private val LITERAL_PATTERN = Regex("""\[\[([^\]|]+)(?:\|([^\]]+))?\]\]""")

    fun literals(text: String): List<WikiLiteralMatch> {
        if (!text.contains("[[")) return emptyList()
        return LITERAL_PATTERN.findAll(text).map { match ->
            var target = match.groupValues[1]
            val aliasGroup = match.groups[2]
            if (target.endsWith("\\") && aliasGroup != null) {
                target = target.dropLast(1)
            }
            val label = aliasGroup?.value ?: target
            WikiLiteralMatch(range = match.range, target = target, label = label)
        }.toList()
    }
}

data class HashTagMatch(val range: IntRange, val tag: String)

object HashTagMatcher {
    private val PATTERN =
        Regex("""(?<!\S)#([\p{L}\p{N}][\p{L}\p{M}\p{N}_-]*(?:/[\p{L}\p{N}][\p{L}\p{M}\p{N}_-]*)*)""")

    fun matches(text: String): List<HashTagMatch> {
        if (!text.contains('#')) return emptyList()
        return PATTERN.findAll(text).mapNotNull { match ->
            val tag = match.groupValues[1]
            val hasLetter = tag.codePoints().anyMatch { Character.isLetter(it) }
            if (hasLetter) HashTagMatch(range = match.range, tag = tag) else null
        }.toList()
    }
}

data class DateMentionStrings(
    val fallback: String = "Date",
    val today: String = "Today",
    val tomorrow: String = "Tomorrow",
    val yesterday: String = "Yesterday",
    val thisWeekday: (String) -> String = { "This $it" },
    val nextWeekday: (String) -> String = { "Next $it" },
    val lastWeekday: (String) -> String = { "Last $it" }
) {
    companion object {
        val Default: DateMentionStrings = DateMentionStrings()
    }
}

object NoteInlineLabel {
    private const val REMINDER_ALARM = "\u23F0\uFE0E"
    private const val CHECKBOX_CHECKED = "\u2611"
    private const val CHECKBOX_UNCHECKED = "\u2610"
    private const val ASCII_MAX = 0x7F
    private const val ISO_DATE_LENGTH = 10
    private val HOST_CHARS = Regex("""^[^\s/?#@:%\\\[\]]+$""")
    private val DATE_FULL_FORMAT = DateTimeFormatter.ofPattern("d MMM, yyyy", Locale.ROOT)

    fun text(
        run: InlineRun,
        now: Instant = Instant.now(),
        zoneId: ZoneId = ZoneId.systemDefault(),
        locale: Locale = Locale.getDefault(),
        dateStrings: DateMentionStrings = DateMentionStrings.Default
    ): String {
        if (run.text.isNotEmpty()) return run.text
        return when {
            "inlineCheckbox" in run.marks ->
                if (run.markAttrs["inlineCheckbox.checked"] == "true") CHECKBOX_CHECKED else CHECKBOX_UNCHECKED

            "wikiLink" in run.marks -> wikiLinkText(run)

            "linkMention" in run.marks -> linkMentionText(run)

            "dateMention" in run.marks -> {
                val base = dateMentionText(run, now, zoneId, locale, dateStrings)
                "@$base" + if (isReminding(run)) " $REMINDER_ALARM" else ""
            }

            "hashTag" in run.marks -> run.markAttrs["hashTag.tag"]?.takeIf { it.isNotEmpty() }?.let { "#$it" }
                ?: run.target?.takeIf { it.isNotEmpty() }?.let { "#$it" }.orEmpty()

            else -> ""
        }
    }

    fun dateMentionText(
        run: InlineRun,
        now: Instant = Instant.now(),
        zoneId: ZoneId = ZoneId.systemDefault(),
        locale: Locale = Locale.getDefault(),
        strings: DateMentionStrings = DateMentionStrings.Default
    ): String {
        val iso =
            run.markAttrs["dateMention.dateISO"]?.takeIf { it.isNotEmpty() }
                ?: run.target?.takeIf { it.isNotEmpty() }
        val instant = iso?.let(::parseIsoInstant) ?: return strings.fallback
        val day = instant.atZone(zoneId).toLocalDate()
        val full = run.markAttrs["dateMention.dateFormat"] == "full"
        val base =
            if (full) {
                formatAbsoluteDate(day, locale)
            } else {
                formatRelativeDay(day, now.atZone(zoneId).toLocalDate(), locale, strings)
            }
        return if (run.markAttrs["dateMention.hasTime"] == "true") {
            val time =
                instant.atZone(zoneId).format(DateTimeFormatter.ofLocalizedTime(FormatStyle.SHORT).withLocale(locale))
            "$base $time"
        } else {
            base
        }
    }

    private fun formatAbsoluteDate(day: LocalDate, locale: Locale): String =
        day.format(DATE_FULL_FORMAT.withLocale(locale))

    private fun formatRelativeDay(
        day: LocalDate,
        today: LocalDate,
        locale: Locale,
        strings: DateMentionStrings
    ): String {
        val days = ChronoUnit.DAYS.between(today, day)
        val weekday = day.dayOfWeek.getDisplayName(TextStyle.FULL, locale)
        val dayWeekStart = day.with(TemporalAdjusters.previousOrSame(DayOfWeek.MONDAY))
        val thisWeekStart = today.with(TemporalAdjusters.previousOrSame(DayOfWeek.MONDAY))
        return when {
            days == 0L -> strings.today
            days == 1L -> strings.tomorrow
            days == -1L -> strings.yesterday
            dayWeekStart == thisWeekStart -> if (days >= 2L) strings.thisWeekday(weekday) else weekday
            dayWeekStart == thisWeekStart.plusWeeks(1) -> strings.nextWeekday(weekday)
            dayWeekStart == thisWeekStart.minusWeeks(1) -> strings.lastWeekday(weekday)
            else -> formatAbsoluteDate(day, locale)
        }
    }

    private fun wikiLinkText(run: InlineRun): String = (
        run.markAttrs["wikiLink.alias"]?.takeIf { it.isNotEmpty() }
            ?: run.markAttrs["wikiLink.target"]?.takeIf { it.isNotEmpty() }
            ?: run.target?.takeIf { it.isNotEmpty() }
        ).orEmpty()

    private fun linkMentionText(run: InlineRun): String = (
        run.markAttrs["linkMention.title"]?.takeIf { it.isNotEmpty() }
            ?: run.markAttrs["linkMention.siteName"]?.takeIf { it.isNotEmpty() }
            ?: run.markAttrs["linkMention.domain"]?.takeIf { it.isNotEmpty() }?.let(::displayHost)
            ?: run.markAttrs["linkMention.url"]?.takeIf { it.isNotEmpty() }
            ?: run.target?.takeIf { it.isNotEmpty() }
        ).orEmpty()

    fun isReminding(run: InlineRun): Boolean {
        val remind = run.markAttrs["dateMention.remind"] ?: "none"
        return remind !in setOf("none", "", "false")
    }

    fun tagName(run: InlineRun): String {
        val text = text(run)
        return if (text.startsWith('#')) text.drop(1) else text
    }

    fun displayHost(domain: String): String {
        val visible =
            buildString(domain.length) {
                var i = 0
                while (i < domain.length) {
                    val cp = domain.codePointAt(i)
                    val type = Character.getType(cp)
                    if (type != Character.FORMAT.toInt() && type != Character.CONTROL.toInt()) {
                        appendCodePoint(cp)
                    }
                    i += Character.charCount(cp)
                }
            }
        return when {
            visible.all { it.code <= ASCII_MAX } -> visible
            HOST_CHARS.matches(visible) -> toAsciiHost(visible) ?: visible.filter { it.code <= ASCII_MAX }
            else -> visible.filter { it.code <= ASCII_MAX }
        }
    }

    private fun toAsciiHost(visible: String): String? = try {
        IDN.toASCII(visible).takeIf { ascii -> ascii.all { it.code <= ASCII_MAX } }
    } catch (_: IllegalArgumentException) {
        null
    }

    internal fun parseIsoInstant(raw: String): Instant? {
        val offsetInstant =
            try {
                OffsetDateTime.parse(raw).toInstant()
            } catch (_: DateTimeParseException) {
                null
            }
        return offsetInstant
            ?: if (raw.length == ISO_DATE_LENGTH) {
                try {
                    LocalDate.parse(raw).atStartOfDay(ZoneOffset.UTC).toInstant()
                } catch (_: DateTimeParseException) {
                    null
                }
            } else {
                null
            }
    }
}
