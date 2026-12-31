package com.memrynote.app.features.notes.render

import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.buildAnnotatedString
import com.memrynote.app.design.AdaptiveColor
import com.memrynote.app.design.Tokens

internal object CodeHighlighter {
    enum class Kind(val ink: AdaptiveColor) {
        PLAIN(Tokens.Code.plain),
        COMMENT(Tokens.Code.comment),
        STRING(Tokens.Code.string),
        CONSTANT(Tokens.Code.constant),
        KEYWORD(Tokens.Code.keyword),
        FUNCTION(Tokens.Code.function)
    }

    data class Token(val text: String, val kind: Kind)

    fun annotated(code: String, language: String?, dark: Boolean): AnnotatedString = buildAnnotatedString {
        append(code)
        var start = 0
        for (token in tokens(code, language)) {
            val end = start + token.text.length
            addStyle(SpanStyle(color = token.kind.ink.resolve(dark)), start, end)
            start = end
        }
    }

    fun tokens(code: String, language: String?): List<Token> {
        if (code.isEmpty()) return emptyList()
        val rules = Rules.of(language)
        return if (rules == null) listOf(Token(code, Kind.PLAIN)) else Scanner(code, rules).scan()
    }

    private class Scanner(val code: String, val rules: Rules) {
        private var index = 0
        private var previous: String? = null

        fun scan(): List<Token> = buildList {
            var plainStart = 0
            while (index < code.length) {
                val start = index
                val kind = next()
                if (kind != Kind.PLAIN) {
                    if (plainStart < start) add(Token(code.substring(plainStart, start), Kind.PLAIN))
                    add(Token(code.substring(start, index), kind))
                    plainStart = index
                }
            }
            if (plainStart < code.length) add(Token(code.substring(plainStart), Kind.PLAIN))
        }

        private fun next(): Kind {
            val char = code[index]
            val block = rules.blockComment
            return when {
                rules.lineComments.any { code.startsWith(it, index) } -> {
                    advanceWhile { it != '\n' && it != '\r' }
                    Kind.COMMENT
                }

                block != null && code.startsWith(block.first, index) -> {
                    val end = code.indexOf(block.second, index + block.first.length)
                    index = if (end < 0) code.length else end + block.second.length
                    Kind.COMMENT
                }

                char == '"' || char == '\'' || (char == '`' && rules.allowsBacktick) -> quoted(char)

                char in '0'..'9' -> {
                    advanceWhile { it in "0123456789abcdefABCDEF.x_" }
                    Kind.CONSTANT
                }

                identifier(char) -> word()

                else -> {
                    if (!char.isWhitespace()) previous = null
                    index++
                    Kind.PLAIN
                }
            }
        }

        private inline fun advanceWhile(matches: (Char) -> Boolean) {
            while (index < code.length && matches(code[index])) index++
        }

        private fun quoted(quote: Char): Kind {
            index++
            while (index < code.length) {
                val char = code[index++]
                if (char == '\\' && index < code.length) index++
                if (char == quote || (quote != '`' && code[index - 1] in "\r\n")) {
                    if (code[index - 1] == '\r' && code.getOrNull(index) == '\n') index++
                    break
                }
            }
            return Kind.STRING
        }

        private fun identifier(char: Char) = char.isLetter() || char == '_' || (char == '$' && rules.dollarIdentifiers)

        private fun word(): Kind {
            val start = index
            advanceWhile {
                identifier(it) || it.isDigit() ||
                    it.category == CharCategory.LETTER_NUMBER || it.category == CharCategory.OTHER_NUMBER
            }
            val word = code.substring(start, index)
            var next = index
            while (code.getOrNull(next) == ' ') next++
            val declared = previous in rules.declarers
            previous = word
            return when {
                word in rules.keywords -> Kind.KEYWORD
                word in rules.constants -> Kind.CONSTANT
                declared || code.getOrNull(next) == '(' -> Kind.FUNCTION
                word in rules.types || (word.length > 1 && word.first().isUpperCase()) -> Kind.CONSTANT
                else -> Kind.PLAIN
            }
        }
    }
}
