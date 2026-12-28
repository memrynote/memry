package com.memrynote.app.features.notes.blocks

import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.LinkAnnotation
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextDecoration
import com.memrynote.app.design.AccentColor
import com.memrynote.app.design.Tokens
import com.memrynote.app.features.notes.DateMentionStrings
import com.memrynote.app.features.notes.HashTagMatcher
import com.memrynote.app.features.notes.NoteInlineLabel
import com.memrynote.core.InlineRun
import java.time.Instant
import java.time.ZoneId
import java.util.Locale

data class InlineStyleCallbacks(
    val openWikiTarget: ((String) -> Unit)? = null,
    val openTag: ((String) -> Unit)? = null,
    val openUrl: ((String) -> Unit)? = null,
    val toggleCheckbox: ((Int) -> Unit)? = null,
    val titleExists: ((String) -> Boolean)? = null,
    val tagColors: Map<String, String> = emptyMap()
)

object NoteInline {
    const val DASH_ANNOTATION_TAG = "memry.dash"
    const val WIKI_TAG_PREFIX = "wiki:"
    const val TAG_TAG_PREFIX = "tag:"
    const val URL_TAG_PREFIX = "url:"
    const val CHECKBOX_TAG_PREFIX = "check:"

    private const val CHECKBOX_CHECKED = "\u2611"
    private const val CHECKBOX_UNCHECKED = "\u2610"
    private val TEXT_ONLY_MARKS = setOf("bold", "italic", "underline", "strike", "textColor", "backgroundColor")

    fun isPlainText(run: InlineRun): Boolean = run.marks.all { it in TEXT_ONLY_MARKS }

    fun tagColor(run: InlineRun, tagColors: Map<String, String> = emptyMap()): Color {
        val name = NoteInlineLabel.tagName(run)
        val own = run.markAttrs["hashTag.color"]?.takeIf { it.isNotEmpty() }
        return Tokens.Palette.color(own ?: tagColors[name.lowercase(Locale.ROOT)], tag = name)
    }

    @Suppress("LongParameterList")
    fun annotated(
        runs: List<InlineRun>,
        dark: Boolean,
        accent: AccentColor.Palette,
        callbacks: InlineStyleCallbacks = InlineStyleCallbacks(),
        checkboxBase: Int? = null,
        now: Instant = Instant.now(),
        zoneId: ZoneId = ZoneId.systemDefault(),
        locale: Locale = Locale.getDefault(),
        dateStrings: DateMentionStrings = DateMentionStrings.Default
    ): AnnotatedString = buildAnnotatedString {
        var ordinal = checkboxBase
        for (run in runs) {
            val isCheckbox = "inlineCheckbox" in run.marks
            appendRun(
                run = run,
                dark = dark,
                accent = accent,
                callbacks = callbacks,
                checkboxOrdinal = if (isCheckbox) ordinal else null,
                now = now,
                zoneId = zoneId,
                locale = locale,
                dateStrings = dateStrings
            )
            if (isCheckbox && ordinal != null) {
                ordinal += 1
            }
        }
    }

    @Suppress("LongParameterList")
    fun annotatedRun(
        run: InlineRun,
        dark: Boolean,
        accent: AccentColor.Palette,
        callbacks: InlineStyleCallbacks = InlineStyleCallbacks(),
        checkboxOrdinal: Int? = null,
        now: Instant = Instant.now(),
        zoneId: ZoneId = ZoneId.systemDefault(),
        locale: Locale = Locale.getDefault(),
        dateStrings: DateMentionStrings = DateMentionStrings.Default
    ): AnnotatedString = buildAnnotatedString {
        appendRun(
            run = run,
            dark = dark,
            accent = accent,
            callbacks = callbacks,
            checkboxOrdinal = checkboxOrdinal,
            now = now,
            zoneId = zoneId,
            locale = locale,
            dateStrings = dateStrings
        )
    }

    @Suppress("LongParameterList")
    private fun AnnotatedString.Builder.appendRun(
        run: InlineRun,
        dark: Boolean,
        accent: AccentColor.Palette,
        callbacks: InlineStyleCallbacks,
        checkboxOrdinal: Int?,
        now: Instant,
        zoneId: ZoneId,
        locale: Locale,
        dateStrings: DateMentionStrings
    ) {
        val hasCheckbox = "inlineCheckbox" in run.marks
        val label =
            if (hasCheckbox && run.text.isEmpty()) {
                if (run.markAttrs["inlineCheckbox.checked"] == "true") CHECKBOX_CHECKED else CHECKBOX_UNCHECKED
            } else {
                NoteInlineLabel.text(run, now, zoneId, locale, dateStrings)
            }
        val state = MutableInlineState()
        for (mark in run.marks) {
            if (!state.applyTextMark(mark, run, dark)) {
                state.applyNodeMark(mark, run, dark, accent, callbacks, checkboxOrdinal)
            }
        }
        val start = length
        append(label)
        val end = length
        val span = state.toSpanStyle()
        if (end > start && span != SpanStyle()) {
            addStyle(span, start, end)
        }
        if (end > start && state.dashedUnderline) {
            addStringAnnotation(DASH_ANNOTATION_TAG, "true", start, end)
        }
        val link = state.link
        if (end > start && link != null) {
            addLink(link, start, end)
        }
        if (end > start && isPlainText(run)) {
            applyPlainHashTags(label, start, dark, callbacks)
        }
    }

    private fun AnnotatedString.Builder.applyPlainHashTags(
        text: String,
        baseOffset: Int,
        dark: Boolean,
        callbacks: InlineStyleCallbacks
    ) {
        for (match in HashTagMatcher.matches(text)) {
            val tag = match.tag
            val ink = Tokens.Palette.color(callbacks.tagColors[tag.lowercase(Locale.ROOT)], tag = tag)
            val fg = Tokens.Palette.label(on = ink, dark = dark)
            val bg = ink.copy(alpha = Tokens.Palette.chipFillAlpha)
            val rangeStart = baseOffset + match.range.first
            val rangeEnd = baseOffset + match.range.last + 1
            addStyle(SpanStyle(color = fg, background = bg), rangeStart, rangeEnd)
            val openTag = callbacks.openTag
            if (openTag != null) {
                addLink(
                    LinkAnnotation.Clickable(tag = "$TAG_TAG_PREFIX$tag") { openTag(tag) },
                    rangeStart,
                    rangeEnd
                )
            }
        }
    }

    private class MutableInlineState {
        var weight: FontWeight? = null
        var fontStyle: FontStyle? = null
        var family: FontFamily? = null
        var underline = false
        var strike = false
        var dashedUnderline = false
        var fg = Color.Unspecified
        var bg = Color.Unspecified
        var link: LinkAnnotation.Clickable? = null

        fun applyTextMark(mark: String, run: InlineRun, dark: Boolean): Boolean {
            when (mark) {
                "bold" -> weight = FontWeight.Bold
                "italic" -> fontStyle = FontStyle.Italic
                "code" -> family = FontFamily.Monospace
                "strike" -> strike = true
                "underline" -> underline = true
                "textColor" -> run.markAttrs[mark]?.let(Tokens.Content::ink)?.let { fg = it.resolve(dark) }
                "backgroundColor" -> run.markAttrs[mark]?.let(Tokens.Content::fill)?.let { bg = it.resolve(dark) }
                else -> return false
            }
            return true
        }

        @Suppress("LongParameterList")
        fun applyNodeMark(
            mark: String,
            run: InlineRun,
            dark: Boolean,
            accent: AccentColor.Palette,
            callbacks: InlineStyleCallbacks,
            checkboxOrdinal: Int?
        ) {
            when (mark) {
                "inlineCheckbox" -> {
                    val toggle = callbacks.toggleCheckbox
                    if (checkboxOrdinal != null && toggle != null) {
                        link =
                            LinkAnnotation.Clickable("$CHECKBOX_TAG_PREFIX$checkboxOrdinal") { toggle(checkboxOrdinal) }
                    }
                }

                "wikiLink" -> applyWikiLink(run, dark, accent, callbacks)

                "linkMention" -> applyLinkMention(run, dark, callbacks)

                "link", "href" -> applyWebLink(run, dark, accent, callbacks)

                "hashTag" -> applyHashTag(run, dark, callbacks)

                "dateMention" -> {
                    val ink =
                        if (NoteInlineLabel.isReminding(run)) {
                            Tokens.Content.ink("blue") ?: accent.ink
                        } else {
                            Tokens.Text.secondary
                        }
                    fg = ink.resolve(dark)
                }

                else -> Unit
            }
        }

        private fun applyLinkMention(run: InlineRun, dark: Boolean, callbacks: InlineStyleCallbacks) {
            fg = Tokens.Text.secondary.resolve(dark)
            bg = Tokens.Canvas.surface.resolve(dark)
            val targetUrl = (run.markAttrs["linkMention.url"] ?: run.target)?.trim()?.takeIf { it.isNotEmpty() }
            val openUrl = callbacks.openUrl
            if (targetUrl != null && openUrl != null) {
                link = LinkAnnotation.Clickable("$URL_TAG_PREFIX$targetUrl") { openUrl(targetUrl) }
            }
        }

        private fun applyWebLink(
            run: InlineRun,
            dark: Boolean,
            accent: AccentColor.Palette,
            callbacks: InlineStyleCallbacks
        ) {
            fg = accent.ink.resolve(dark)
            underline = true
            val targetUrl = run.target?.trim()?.takeIf { it.isNotEmpty() }
            val openUrl = callbacks.openUrl
            if (targetUrl != null && openUrl != null) {
                link = LinkAnnotation.Clickable("$URL_TAG_PREFIX$targetUrl") { openUrl(targetUrl) }
            }
        }

        private fun applyHashTag(run: InlineRun, dark: Boolean, callbacks: InlineStyleCallbacks) {
            val ink = tagColor(run, callbacks.tagColors)
            fg = Tokens.Palette.label(on = ink, dark = dark)
            bg = ink.copy(alpha = Tokens.Palette.chipFillAlpha)
            val tag = NoteInlineLabel.tagName(run).trim()
            val openTag = callbacks.openTag
            if (tag.isNotEmpty() && openTag != null) {
                link = LinkAnnotation.Clickable("$TAG_TAG_PREFIX$tag") { openTag(tag) }
            }
        }

        private fun applyWikiLink(
            run: InlineRun,
            dark: Boolean,
            accent: AccentColor.Palette,
            callbacks: InlineStyleCallbacks
        ) {
            val target = (run.markAttrs["wikiLink.target"] ?: run.target)?.trim()?.takeIf { it.isNotEmpty() }
            val isBroken = target != null && callbacks.titleExists?.invoke(target) == false
            if (isBroken) {
                fg = Tokens.Text.secondary.resolve(dark)
                dashedUnderline = true
            } else {
                fg = accent.ink.resolve(dark)
                weight = FontWeight.SemiBold
            }
            val openWiki = callbacks.openWikiTarget
            if (target != null && openWiki != null) {
                link = LinkAnnotation.Clickable("$WIKI_TAG_PREFIX$target") { openWiki(target) }
            }
        }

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
}
