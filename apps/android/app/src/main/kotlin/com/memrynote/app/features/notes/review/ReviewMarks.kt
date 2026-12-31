package com.memrynote.app.features.notes.review

import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.style.TextDecoration
import com.memrynote.app.design.Tokens
import com.memrynote.core.CommentKind
import com.memrynote.core.ReviewComment

object ReviewMarks {
    fun resolved(comments: List<ReviewComment>, text: String): List<ReviewComment> = comments.map { mark ->
        mark.copy(
            visibleText = mark.visibleText.takeIf { it in text } ?: shownText(mark.visibleText),
            originalText = mark.originalText?.let(::shownText)
        )
    }

    fun unambiguous(comments: List<ReviewComment>, text: String): List<ReviewComment> = comments.filter {
        val needle = it.visibleText
        val first = text.indexOf(needle)
        needle.isNotEmpty() && first >= 0 && first == text.lastIndexOf(needle)
    }

    fun apply(marks: List<ReviewComment>, text: AnnotatedString, dark: Boolean): AnnotatedString {
        if (marks.isEmpty()) return text
        val out = AnnotatedString.Builder(text)
        for (mark in marks) {
            val start = text.text.indexOf(mark.visibleText)
            if (start < 0) continue
            val style = when (mark.kind) {
                CommentKind.ADDITION -> SpanStyle(
                    background = requireNotNull(Tokens.Content.fill("blue")).resolve(dark),
                    color = requireNotNull(Tokens.Content.ink("blue")).resolve(dark)
                )

                CommentKind.DELETION -> SpanStyle(
                    background = requireNotNull(Tokens.Content.fill("red")).resolve(dark),
                    color = requireNotNull(Tokens.Content.ink("red")).resolve(dark),
                    textDecoration = TextDecoration.LineThrough
                )

                CommentKind.SUBSTITUTION, CommentKind.COMMENT -> SpanStyle(
                    background = requireNotNull(Tokens.Content.fill("orange")).resolve(dark),
                    textDecoration = TextDecoration.Underline
                )
            }
            out.addStyle(style, start, start + mark.visibleText.length)
        }
        return out.toAnnotatedString()
    }

    // Desktop stores a Markdown slice, which can start or end inside a link or a delimiter pair.
    private val token = Regex(
        """\\([!-~])|(`+)(?!`)|</?u>|<span(?: [^>]*)?>|</span>|\[\[(.*?)(?:]]|$)|]]|""" +
            """(!?)\[([^]]*)]\([^)]*\)|\[(?![^]]*])|]\([^)]*\)|\*+|_+|~+"""
    )
    private val backticks = Regex("`+")

    private const val WIKI = 3
    private const val IMAGE = 4
    private const val LABEL = 5

    private fun literal(value: String, left: Char?, right: Char?): Boolean {
        val spaced = left?.isWhitespace() != false && right?.isWhitespace() != false
        val inWord = left?.isLetterOrDigit() == true && right?.isLetterOrDigit() == true
        return spaced || value == "~" || (value.first() == '_' && inWord)
    }

    internal fun shownText(source: String): String = buildString {
        var from = 0
        while (from < source.length) {
            val match = token.find(source, from) ?: break
            val start = match.range.first
            append(source, from, start)
            from = match.range.last + 1
            val value = match.value
            when {
                match.groups[1] != null -> {
                    val char = value.last()
                    if (char.isLetterOrDigit()) append('\\')
                    append(char)
                }

                match.groups[2] != null -> {
                    val end = backticks.findAll(source, from).firstOrNull { it.value.length == value.length }
                    if (end != null) {
                        append(source, from, end.range.first)
                        from = end.range.last + 1
                    }
                }

                match.groups[WIKI] != null -> append(match.groupValues[WIKI].substringAfter('|'))

                match.groups[LABEL] != null && match.groupValues[IMAGE].isEmpty() ->
                    append(shownText(match.groupValues[LABEL]))

                value.first() in "*_~" && literal(value, source.getOrNull(start - 1), source.getOrNull(from)) ->
                    append(value)
            }
        }
        append(source, from, source.length)
    }
}
