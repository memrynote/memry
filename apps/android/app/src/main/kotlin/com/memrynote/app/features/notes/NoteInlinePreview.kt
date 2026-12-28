package com.memrynote.app.features.notes

import androidx.annotation.StringRes
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextDecoration
import com.memrynote.app.R
import com.memrynote.app.design.AccentColor
import com.memrynote.app.design.Tokens
import com.memrynote.core.InlineRun
import com.memrynote.core.NoteListDetail
import java.time.Instant
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.time.format.FormatStyle
import java.util.Locale

enum class NoteRowStyle(val raw: String, @param:StringRes val labelRes: Int) {
    COMPACT("compact", R.string.notes_row_style_compact),
    DETAILED("detailed", R.string.notes_row_style_detailed);

    companion object {
        val DEFAULT: NoteRowStyle = COMPACT
        private val byRaw: Map<String, NoteRowStyle> = entries.associateBy { it.raw }

        fun fromRaw(raw: String?): NoteRowStyle = raw?.let { byRaw[it] } ?: DEFAULT
    }
}

data class NoteRowDetail(val tags: List<String>, val preview: AnnotatedString, val plainPreview: String) {
    companion object {
        private const val MAX_TAGS = 2
        private val TEXT_ONLY_MARKS = setOf("bold", "italic", "underline", "strike", "textColor", "backgroundColor")

        fun isPlainText(run: InlineRun): Boolean = run.marks.all { it in TEXT_ONLY_MARKS }

        @Suppress("LongParameterList")
        fun from(
            detail: NoteListDetail,
            dark: Boolean,
            accent: AccentColor.Palette,
            now: Instant = Instant.now(),
            zoneId: ZoneId = ZoneId.systemDefault(),
            locale: Locale = Locale.getDefault()
        ): NoteRowDetail {
            val tags = detail.tags.take(MAX_TAGS)
            val annotated =
                buildAnnotatedString {
                    for (run in detail.preview) {
                        appendRun(run, dark, accent, now, zoneId, locale)
                    }
                }
            return NoteRowDetail(tags = tags, preview = annotated, plainPreview = annotated.text)
        }

        fun formatDate(
            epochMs: Long?,
            now: Instant = Instant.now(),
            zoneId: ZoneId = ZoneId.systemDefault(),
            locale: Locale = Locale.getDefault()
        ): String {
            if (epochMs == null) return ""
            val zoned = Instant.ofEpochMilli(epochMs).atZone(zoneId)
            val nowZoned = now.atZone(zoneId)
            return when {
                zoned.toLocalDate() == nowZoned.toLocalDate() ->
                    zoned.format(DateTimeFormatter.ofLocalizedTime(FormatStyle.SHORT).withLocale(locale))

                zoned.year == nowZoned.year ->
                    zoned.format(DateTimeFormatter.ofPattern("d MMM", locale))

                else ->
                    zoned.format(DateTimeFormatter.ofPattern("d MMM yyyy", locale))
            }
        }

        @Suppress("LongParameterList")
        private fun AnnotatedString.Builder.appendRun(
            run: InlineRun,
            dark: Boolean,
            accent: AccentColor.Palette,
            now: Instant,
            zoneId: ZoneId,
            locale: Locale
        ) {
            val rawText = NoteInlineLabel.text(run, now, zoneId, locale)
            if (rawText.isEmpty()) return
            val baseStyle = buildRunSpanStyle(run, dark, accent)
            if (isPlainText(run) && (rawText.contains("[[") || rawText.contains('#'))) {
                appendPlainWithLiterals(rawText, baseStyle, dark, accent)
            } else {
                val start = length
                append(rawText)
                if (baseStyle != SpanStyle()) {
                    addStyle(baseStyle, start, length)
                }
            }
        }

        private fun AnnotatedString.Builder.appendPlainWithLiterals(
            text: String,
            baseStyle: SpanStyle,
            dark: Boolean,
            accent: AccentColor.Palette
        ) {
            val wikiMatches = WikiLiteralParser.literals(text)
            val startOfRun = length
            if (wikiMatches.isEmpty()) {
                append(text)
                if (baseStyle != SpanStyle()) addStyle(baseStyle, startOfRun, length)
                applyInlineHashTags(text, startOfRun, dark)
                return
            }
            var cursor = 0
            val wikiStyle =
                baseStyle.merge(
                    SpanStyle(
                        color = accent.ink.resolve(dark),
                        fontWeight = FontWeight.SemiBold
                    )
                )
            for (match in wikiMatches) {
                if (match.range.first > cursor) {
                    val segment = text.substring(cursor, match.range.first)
                    val segStart = length
                    append(segment)
                    if (baseStyle != SpanStyle()) addStyle(baseStyle, segStart, length)
                    applyInlineHashTags(segment, segStart, dark)
                }
                val linkStart = length
                append(match.label)
                addStyle(wikiStyle, linkStart, length)
                cursor = match.range.last + 1
            }
            if (cursor < text.length) {
                val tail = text.substring(cursor)
                val tailStart = length
                append(tail)
                if (baseStyle != SpanStyle()) addStyle(baseStyle, tailStart, length)
                applyInlineHashTags(tail, tailStart, dark)
            }
        }

        private fun AnnotatedString.Builder.applyInlineHashTags(segment: String, baseOffset: Int, dark: Boolean) {
            for (match in HashTagMatcher.matches(segment)) {
                val ink = Tokens.Palette.color(null, tag = match.tag)
                val labelColor = Tokens.Palette.label(on = ink, dark = dark)
                val bg = ink.copy(alpha = Tokens.Palette.chipFillAlpha)
                addStyle(
                    SpanStyle(color = labelColor, background = bg),
                    baseOffset + match.range.first,
                    baseOffset + match.range.last + 1
                )
            }
        }

        private class MutableRunStyle {
            var weight: FontWeight? = null
            var fontStyle: FontStyle? = null
            var family: FontFamily? = null
            var underline = false
            var strike = false
            var fg = Color.Unspecified
            var bg = Color.Unspecified

            fun toSpanStyle(): SpanStyle {
                val decoration =
                    when {
                        underline && strike ->
                            TextDecoration.combine(listOf(TextDecoration.Underline, TextDecoration.LineThrough))

                        underline -> TextDecoration.Underline

                        strike -> TextDecoration.LineThrough

                        else -> null
                    }
                return SpanStyle(
                    color = fg,
                    background = bg,
                    fontWeight = weight,
                    fontStyle = fontStyle,
                    fontFamily = family,
                    textDecoration = decoration
                )
            }
        }

        private fun buildRunSpanStyle(run: InlineRun, dark: Boolean, accent: AccentColor.Palette): SpanStyle {
            val state = MutableRunStyle()
            for (mark in run.marks) {
                applyRunMark(state, mark, run, dark, accent)
            }
            return state.toSpanStyle()
        }

        private fun applyRunMark(
            state: MutableRunStyle,
            mark: String,
            run: InlineRun,
            dark: Boolean,
            accent: AccentColor.Palette
        ) {
            when (mark) {
                "bold" -> state.weight = FontWeight.Bold
                "italic" -> state.fontStyle = FontStyle.Italic
                "code" -> state.family = FontFamily.Monospace
                "strike" -> state.strike = true
                "underline" -> state.underline = true
                "textColor", "backgroundColor" -> applyColorMark(state, mark, run, dark)
                else -> applySemanticMark(state, mark, run, dark, accent)
            }
        }

        private fun applyColorMark(state: MutableRunStyle, mark: String, run: InlineRun, dark: Boolean) {
            val name = run.markAttrs[mark] ?: return
            if (mark == "textColor") {
                Tokens.Content.ink(name)?.let { state.fg = it.resolve(dark) }
            } else {
                Tokens.Content.fill(name)?.let { state.bg = it.resolve(dark) }
            }
        }

        private fun applySemanticMark(
            state: MutableRunStyle,
            mark: String,
            run: InlineRun,
            dark: Boolean,
            accent: AccentColor.Palette
        ) {
            when (mark) {
                "wikiLink" -> {
                    state.fg = accent.ink.resolve(dark)
                    state.weight = FontWeight.SemiBold
                }

                "linkMention" -> {
                    state.fg = Tokens.Text.secondary.resolve(dark)
                    state.bg = Tokens.Canvas.surface.resolve(dark)
                }

                "link", "href" -> {
                    state.fg = accent.ink.resolve(dark)
                    state.underline = true
                }

                "hashTag" -> applyHashTagMark(state, run, dark)

                "dateMention" -> {
                    val ink =
                        if (NoteInlineLabel.isReminding(run)) {
                            Tokens.Content.ink("blue") ?: accent.ink
                        } else {
                            Tokens.Text.secondary
                        }
                    state.fg = ink.resolve(dark)
                }
            }
        }

        private fun applyHashTagMark(state: MutableRunStyle, run: InlineRun, dark: Boolean) {
            val name = NoteInlineLabel.tagName(run)
            val own = run.markAttrs["hashTag.color"]?.takeIf { it.isNotEmpty() }
            val ink = Tokens.Palette.color(own, tag = name)
            state.fg = Tokens.Palette.label(on = ink, dark = dark)
            state.bg = ink.copy(alpha = Tokens.Palette.chipFillAlpha)
        }
    }
}

class NoteRowDetailCache(private val maxEntries: Int = DEFAULT_LIMIT) {
    private data class CacheEntry(
        val source: NoteListDetail,
        val dark: Boolean,
        val accent: AccentColor.Palette,
        val rendered: NoteRowDetail
    ) {
        fun matches(source: NoteListDetail, dark: Boolean, accent: AccentColor.Palette): Boolean =
            this.source == source && this.dark == dark && this.accent == accent
    }

    private val lock = Any()
    private var rawById: Map<String, NoteListDetail> = emptyMap()
    private val cache = LinkedHashMap<String, CacheEntry>(maxEntries, 0.75f, true)

    fun replace(rows: List<NoteListDetail>): Boolean {
        val next = LinkedHashMap<String, NoteListDetail>(rows.size)
        for (row in rows) {
            next.putIfAbsent(row.noteId, row)
        }
        synchronized(lock) {
            if (next == rawById) return false
            for (oldId in rawById.keys) {
                if (!next.containsKey(oldId)) {
                    cache.remove(oldId)
                }
            }
            rawById = next
            return true
        }
    }

    @Suppress("LongParameterList")
    fun detail(
        noteId: String,
        dark: Boolean,
        accent: AccentColor.Palette,
        now: Instant = Instant.now(),
        zoneId: ZoneId = ZoneId.systemDefault(),
        locale: Locale = Locale.getDefault()
    ): NoteRowDetail? {
        val lookup =
            synchronized(lock) {
                val found = rawById[noteId]
                if (found == null) {
                    cache.remove(noteId)
                    null
                } else {
                    val hit = cache[noteId]?.takeIf { it.matches(found, dark, accent) }
                    found to hit?.rendered
                }
            } ?: return null
        val (raw, cached) = lookup
        return cached ?: NoteRowDetail.from(raw, dark, accent, now, zoneId, locale).also { rendered ->
            storeRendered(noteId, raw, dark, accent, rendered)
        }
    }

    private fun storeRendered(
        noteId: String,
        raw: NoteListDetail,
        dark: Boolean,
        accent: AccentColor.Palette,
        rendered: NoteRowDetail
    ) {
        synchronized(lock) {
            if (rawById[noteId] == raw) {
                if (cache.size >= maxEntries && !cache.containsKey(noteId)) {
                    cache.keys.firstOrNull()?.let(cache::remove)
                }
                cache[noteId] = CacheEntry(source = raw, dark = dark, accent = accent, rendered = rendered)
            }
        }
    }

    fun clear() {
        synchronized(lock) {
            rawById = emptyMap()
            cache.clear()
        }
    }

    companion object {
        const val DEFAULT_LIMIT = 256
    }
}
