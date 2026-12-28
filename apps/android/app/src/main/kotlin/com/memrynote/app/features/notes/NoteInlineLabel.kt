package com.memrynote.app.features.notes

import com.memrynote.core.InlineRun
import java.net.IDN
import java.time.Instant
import java.time.LocalDate
import java.time.OffsetDateTime
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.time.format.DateTimeParseException
import java.time.format.FormatStyle
import java.time.temporal.ChronoUnit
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

object NoteInlineLabel {
    private const val REMINDER_ALARM = "\u23F0\uFE0E"
    private const val CHECKBOX_CHECKED = "\u2611"
    private const val CHECKBOX_UNCHECKED = "\u2610"
    private const val ASCII_MAX = 0x7F
    private const val ISO_DATE_PREFIX_LEN = 10
    private val HOST_CHARS = Regex("""^[^\s/?#@:%\\\[\]]+$""")
    private val DATE_FULL_FORMAT = DateTimeFormatter.ofPattern("d MMM, yyyy", Locale.ROOT)

    fun text(
        run: InlineRun,
        now: Instant = Instant.now(),
        zoneId: ZoneId = ZoneId.systemDefault(),
        locale: Locale = Locale.getDefault()
    ): String {
        if (run.text.isNotEmpty()) return run.text
        return when {
            "inlineCheckbox" in run.marks ->
                if (run.markAttrs["inlineCheckbox.checked"] == "true") CHECKBOX_CHECKED else CHECKBOX_UNCHECKED

            "wikiLink" in run.marks -> wikiLinkText(run)

            "linkMention" in run.marks -> linkMentionText(run)

            "dateMention" in run.marks -> {
                val base = dateMentionText(run, now, zoneId, locale)
                "@$base" + if (isReminding(run)) " $REMINDER_ALARM" else ""
            }

            "hashTag" in run.marks -> nonEmpty(run.markAttrs["hashTag.tag"])?.let { "#$it" }
                ?: nonEmpty(run.target)?.let { "#$it" }.orEmpty()

            else -> ""
        }
    }

    private fun wikiLinkText(run: InlineRun): String = (
        nonEmpty(run.markAttrs["wikiLink.alias"])
            ?: nonEmpty(run.markAttrs["wikiLink.target"])
            ?: nonEmpty(run.target)
        ).orEmpty()

    private fun linkMentionText(run: InlineRun): String = (
        nonEmpty(run.markAttrs["linkMention.title"])
            ?: nonEmpty(run.markAttrs["linkMention.siteName"])
            ?: nonEmpty(run.markAttrs["linkMention.domain"])?.let(::displayHost)
            ?: nonEmpty(run.markAttrs["linkMention.url"])
            ?: nonEmpty(run.target)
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

    private fun dateMentionText(run: InlineRun, now: Instant, zoneId: ZoneId, locale: Locale): String {
        val iso = nonEmpty(run.markAttrs["dateMention.dateISO"]) ?: nonEmpty(run.target)
        val parsed = iso?.let { parseDateOrInstant(it, zoneId) } ?: return "Date"
        val day = parsed.first
        val full = run.markAttrs["dateMention.dateFormat"] == "full"
        val base =
            if (full) {
                day.format(DATE_FULL_FORMAT.withLocale(locale))
            } else {
                val today = now.atZone(zoneId).toLocalDate()
                when (ChronoUnit.DAYS.between(today, day)) {
                    0L -> "Today"
                    1L -> "Tomorrow"
                    -1L -> "Yesterday"
                    else -> day.format(DATE_FULL_FORMAT.withLocale(locale))
                }
            }
        val instant = parsed.second
        return if (run.markAttrs["dateMention.hasTime"] == "true" && instant != null) {
            val time =
                instant.atZone(zoneId).format(DateTimeFormatter.ofLocalizedTime(FormatStyle.SHORT).withLocale(locale))
            "$base $time"
        } else {
            base
        }
    }

    private fun parseDateOrInstant(raw: String, zoneId: ZoneId): Pair<LocalDate, Instant?>? {
        try {
            val odt = OffsetDateTime.parse(raw)
            val inst = odt.toInstant()
            return inst.atZone(zoneId).toLocalDate() to inst
        } catch (_: DateTimeParseException) {
            // Try local date below.
        }
        return try {
            LocalDate.parse(raw.take(ISO_DATE_PREFIX_LEN)) to null
        } catch (_: DateTimeParseException) {
            null
        }
    }

    private fun nonEmpty(value: String?): String? = value?.takeIf { it.isNotEmpty() }
}
