package com.memrynote.app.features.tasks.detail

import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.LinkAnnotation
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.TextLinkStyles
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextDecoration

/**
 * Hand-written inline markdown scanner for task descriptions: bold, italic,
 * inline code, strikethrough, and links with backslash escapes. Block syntax
 * and unclosed markers remain verbatim, and line breaks are preserved.
 */
object TaskDescriptionMarkdown {
    private const val ESCAPABLE_CHARS = "\\`*_{}[]()#+-.!~"

    data class Styles(val codeBackground: Color, val linkColor: Color)

    fun render(markdown: String, styles: Styles): AnnotatedString = buildAnnotatedString {
        appendInline(text = markdown, start = 0, end = markdown.length, styles = styles)
    }

    @Suppress("CyclomaticComplexMethod", "NestedBlockDepth", "LongMethod")
    private fun AnnotatedString.Builder.appendInline(text: String, start: Int, end: Int, styles: Styles) {
        var i = start
        while (i < end) {
            val ch = text[i]
            when {
                ch == '\\' && i + 1 < end && text[i + 1] in ESCAPABLE_CHARS -> {
                    append(text[i + 1])
                    i += 2
                }

                ch == '`' -> {
                    val close = findCodeClose(text, i + 1, end)
                    if (close != null && close > i + 1) {
                        val spanStart = length
                        append(text.substring(i + 1, close))
                        addStyle(
                            SpanStyle(fontFamily = FontFamily.Monospace, background = styles.codeBackground),
                            spanStart,
                            length
                        )
                        i = close + 1
                    } else {
                        append(ch)
                        i += 1
                    }
                }

                ch == '[' -> {
                    val parsed = parseLink(text, i, end)
                    if (parsed != null) {
                        val linkStyle =
                            SpanStyle(color = styles.linkColor, textDecoration = TextDecoration.Underline)
                        val spanStart = length
                        appendInline(text, parsed.labelStart, parsed.labelEnd, styles)
                        val spanEnd = length
                        if (isSafeUrl(parsed.url)) {
                            addLink(
                                LinkAnnotation.Url(
                                    url = parsed.url,
                                    styles = TextLinkStyles(style = linkStyle)
                                ),
                                spanStart,
                                spanEnd
                            )
                        } else {
                            addStyle(linkStyle, spanStart, spanEnd)
                        }
                        i = parsed.nextIndex
                    } else {
                        append(ch)
                        i += 1
                    }
                }

                matchesAt(text, i, end, "**") -> {
                    val close = findClosingDelimiter(text, i + 2, end, "**")
                    if (close != null && close > i + 2) {
                        val spanStart = length
                        appendInline(text, i + 2, close, styles)
                        addStyle(SpanStyle(fontWeight = FontWeight.Bold), spanStart, length)
                        i = close + 2
                    } else {
                        append("**")
                        i += 2
                    }
                }

                matchesAt(text, i, end, "__") -> {
                    val close = findClosingDelimiter(text, i + 2, end, "__")
                    if (close != null && close > i + 2) {
                        val spanStart = length
                        appendInline(text, i + 2, close, styles)
                        addStyle(SpanStyle(fontWeight = FontWeight.Bold), spanStart, length)
                        i = close + 2
                    } else {
                        append("__")
                        i += 2
                    }
                }

                matchesAt(text, i, end, "~~") -> {
                    val close = findClosingDelimiter(text, i + 2, end, "~~")
                    if (close != null && close > i + 2) {
                        val spanStart = length
                        appendInline(text, i + 2, close, styles)
                        addStyle(SpanStyle(textDecoration = TextDecoration.LineThrough), spanStart, length)
                        i = close + 2
                    } else {
                        append("~~")
                        i += 2
                    }
                }

                ch == '*' || ch == '_' -> {
                    val delim = ch.toString()
                    val close = findClosingSingleDelimiter(text, i + 1, end, ch)
                    if (close != null && close > i + 1 && isValidSingleOpen(text, i, end, ch)) {
                        val spanStart = length
                        appendInline(text, i + 1, close, styles)
                        addStyle(SpanStyle(fontStyle = FontStyle.Italic), spanStart, length)
                        i = close + 1
                    } else {
                        append(delim)
                        i += 1
                    }
                }

                else -> {
                    append(ch)
                    i += 1
                }
            }
        }
    }

    private data class ParsedLink(val labelStart: Int, val labelEnd: Int, val url: String, val nextIndex: Int)

    @Suppress("ReturnCount", "CyclomaticComplexMethod")
    private fun parseLink(text: String, start: Int, end: Int): ParsedLink? {
        var i = start + 1
        var brackets = 1
        while (i < end && brackets > 0) {
            val ch = text[i]
            if (ch == '\\' && i + 1 < end) {
                i += 2
                continue
            }
            if (ch == '\n') return null
            if (ch == '[') brackets += 1
            if (ch == ']') brackets -= 1
            if (brackets > 0) i += 1
        }
        if (brackets != 0 || i + 1 >= end || text[i + 1] != '(') return null
        val labelEnd = i
        var urlIndex = i + 2
        var parens = 1
        while (urlIndex < end && parens > 0) {
            val ch = text[urlIndex]
            if (ch == '\n') return null
            if (ch == '(') parens += 1
            if (ch == ')') parens -= 1
            if (parens > 0) urlIndex += 1
        }
        if (parens != 0) return null
        val url = text.substring(i + 2, urlIndex).trim()
        if (url.isEmpty()) return null
        return ParsedLink(
            labelStart = start + 1,
            labelEnd = labelEnd,
            url = url,
            nextIndex = urlIndex + 1
        )
    }

    private fun isSafeUrl(url: String): Boolean {
        val lower = url.lowercase()
        return lower.startsWith("https://") ||
            lower.startsWith("http://") ||
            lower.startsWith("mailto:")
    }

    private fun findCodeClose(text: String, from: Int, end: Int): Int? {
        var i = from
        var found: Int? = null
        while (i < end && text[i] != '\n' && found == null) {
            if (text[i] == '`') found = i else i += 1
        }
        return found
    }

    private fun findClosingDelimiter(text: String, from: Int, end: Int, delimiter: String): Int? {
        var i = from
        var found: Int? = null
        while (i + delimiter.length <= end && text[i] != '\n' && found == null) {
            when {
                text[i] == '\\' && i + 1 < end -> i += 2
                matchesAt(text, i, end, delimiter) -> found = i
                else -> i += 1
            }
        }
        return found
    }

    private fun findClosingSingleDelimiter(text: String, from: Int, end: Int, delimiter: Char): Int? {
        var i = from
        var found: Int? = null
        while (i < end && text[i] != '\n' && found == null) {
            val ch = text[i]
            when {
                ch == '\\' && i + 1 < end -> i += 2
                ch == delimiter && i + 1 < end && text[i + 1] == delimiter -> i += 2
                ch == delimiter && i > from && !text[i - 1].isWhitespace() -> found = i
                else -> i += 1
            }
        }
        return found
    }

    private fun isValidSingleOpen(text: String, index: Int, end: Int, delimiter: Char): Boolean {
        val nextValid = index + 1 < end && !text[index + 1].isWhitespace()
        val intrawordUnderscore = delimiter == '_' && index > 0 && text[index - 1].isLetterOrDigit()
        return nextValid && !intrawordUnderscore
    }

    private fun matchesAt(text: String, index: Int, end: Int, needle: String): Boolean =
        index + needle.length <= end && text.regionMatches(index, needle, 0, needle.length)
}
