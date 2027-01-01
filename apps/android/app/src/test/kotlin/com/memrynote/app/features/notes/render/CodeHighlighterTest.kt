package com.memrynote.app.features.notes.render

import com.memrynote.app.features.notes.render.CodeHighlighter.Kind
import com.memrynote.app.features.notes.render.CodeHighlighter.Token
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class CodeHighlighterTest {
    @Test
    fun languageFamiliesColorTheirOwnSyntaxWithoutChangingTheText() {
        fun check(language: String, code: String, expected: String, kind: Kind) {
            val tokens = CodeHighlighter.tokens(code, language)
            assertEquals(code, tokens.joinToString("") { it.text })
            assertTrue(language, Token(expected, kind) in tokens)
        }
        check("TSX", "const x = `two\nlines`", "`two\nlines`", Kind.STRING)
        check("py", "def café²(): # π", "café²", Kind.FUNCTION)
        check("swift", "guard ready else { return }", "guard", Kind.KEYWORD)
        check("rs", "Ok(false)", "Ok", Kind.CONSTANT)
        check("golang", "package main", "package", Kind.KEYWORD)
        check("kt", "val a = call (0xFA_1)", "call", Kind.FUNCTION)
        check("bash", "echo \$HOME # ok", "echo", Kind.KEYWORD)
        check("sql", "SELECT id FROM users -- ok\r\n", "-- ok", Kind.COMMENT)
        check("rb", "unless x then end", "unless", Kind.KEYWORD)
        check("toml", "key = true # config", "# config", Kind.COMMENT)
        check("scss", "/* style */ a{}", "/* style */", Kind.COMMENT)
        check("xml", "<!-- tag -->", "<!-- tag -->", Kind.COMMENT)
        check("json", "{\"n\": 3.25}", "3.25", Kind.CONSTANT)
        check("unknown", "🍂# note", "# note", Kind.COMMENT)
        check("js", "let x = 'unfinished\\", "'unfinished\\", Kind.STRING)
        check("typescript", "let n: number = 5", "number", Kind.CONSTANT)
    }

    @Test
    fun proseDoesNotColorCodeLikeText() {
        val text = "Call(12) # 'word' Ⅳ 🧪"
        assertEquals(listOf(Token(text, Kind.PLAIN)), CodeHighlighter.tokens(text, "markdown"))
    }
}
