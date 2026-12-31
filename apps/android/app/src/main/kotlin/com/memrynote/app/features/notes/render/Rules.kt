package com.memrynote.app.features.notes.render

@Suppress("LongParameterList")
internal class Rules(
    val keywords: Set<String> = emptySet(),
    val constants: Set<String> = setOf("true", "false", "null", "nil", "None", "True", "False", "undefined"),
    val types: Set<String> = emptySet(),
    val declarers: Set<String> = emptySet(),
    val lineComments: List<String> = emptyList(),
    val blockComment: Pair<String, String>? = null,
    val allowsBacktick: Boolean = false,
    val dollarIdentifiers: Boolean = false
) {
    companion object {
        private fun words(value: String) = value.split(' ').toSet()

        private val sqlWords = words(
            "select from where insert into values update set delete create table alter drop " +
                "index join left right inner outer on group by order having limit as and or not " +
                "null is in distinct primary key foreign references"
        )

        private val fallback = Rules(
            lineComments = listOf("//", "#"),
            blockComment = "/*" to "*/"
        )

        private val javaScript = Rules(
            keywords = words(
                "const let var function return if else for while do switch case break continue " +
                    "new class extends import export from default async await try catch finally throw " +
                    "typeof instanceof in of this super yield interface type enum implements public " +
                    "private protected readonly static as void"
            ),
            types = setOf("string", "number", "boolean", "any", "unknown", "never", "object"),
            declarers = setOf("function", "class", "interface", "type", "enum"),
            lineComments = listOf("//"),
            blockComment = "/*" to "*/",
            allowsBacktick = true,
            dollarIdentifiers = true
        )

        private val python = Rules(
            keywords = words(
                "def return if elif else for while in not and or is import from as class try " +
                    "except finally raise with lambda yield pass break continue global nonlocal async " +
                    "await assert del"
            ),
            types = setOf("int", "str", "float", "bool", "list", "dict", "set", "tuple"),
            declarers = setOf("def", "class"),
            lineComments = listOf("#")
        )

        private val swift = Rules(
            keywords = words(
                "let var func return if else guard for while in switch case default break " +
                    "continue struct class enum protocol extension import init self Self throws throw " +
                    "try await async private public internal fileprivate static some any where as is"
            ),
            declarers = setOf("func", "struct", "class", "enum", "protocol"),
            lineComments = listOf("//"),
            blockComment = "/*" to "*/"
        )

        private val rust = Rules(
            keywords = words(
                "fn let mut pub use mod struct enum impl trait for in if else match loop while " +
                    "return break continue as ref move self Self crate super where async await dyn " +
                    "const static unsafe type"
            ),
            constants = setOf("true", "false", "None", "Some", "Ok", "Err"),
            declarers = setOf("fn", "struct", "enum", "trait", "impl", "mod"),
            lineComments = listOf("//"),
            blockComment = "/*" to "*/"
        )

        private val go = Rules(
            keywords = words(
                "func package import var const type struct interface map chan go defer return if " +
                    "else for range switch case default break continue select"
            ),
            declarers = setOf("func", "type"),
            lineComments = listOf("//"),
            blockComment = "/*" to "*/"
        )

        private val cFamily = Rules(
            keywords = words(
                "public private protected static final class interface extends implements return " +
                    "if else for while do switch case break continue new void int long double float " +
                    "bool boolean char struct namespace using include fun val var override const auto"
            ),
            declarers = setOf("class", "interface", "struct", "fun"),
            lineComments = listOf("//"),
            blockComment = "/*" to "*/"
        )

        private val shell = Rules(
            keywords = words(
                "if then else elif fi for in do done while case esac function return export local " +
                    "echo exit set unset"
            ),
            lineComments = listOf("#"),
            dollarIdentifiers = true
        )

        private val sql = Rules(
            keywords = sqlWords + sqlWords.map { it.uppercase() },
            lineComments = listOf("--"),
            blockComment = "/*" to "*/"
        )

        private val ruby = Rules(
            keywords = words(
                "def end if elsif else unless while until for in do return class module require " +
                    "yield begin rescue ensure self"
            ),
            declarers = setOf("def", "class", "module"),
            lineComments = listOf("#")
        )

        private val config = Rules(
            lineComments = listOf("#")
        )

        private val css = Rules(
            blockComment = "/*" to "*/"
        )

        private val markup = Rules(
            blockComment = "<!--" to "-->"
        )

        private val json = Rules()

        @Suppress("CyclomaticComplexMethod")
        fun of(language: String?): Rules? = when (language?.lowercase()) {
            null, "", "text", "plaintext", "plain", "txt", "markdown", "md", "mermaid", "latex" -> null
            "javascript", "js", "jsx", "typescript", "ts", "tsx" -> javaScript
            "python", "py" -> python
            "swift" -> swift
            "rust", "rs" -> rust
            "go", "golang" -> go
            "java", "kotlin", "kt", "c", "cpp", "c++", "csharp", "cs", "c#" -> cFamily
            "shell", "shellscript", "bash", "sh", "zsh" -> shell
            "sql" -> sql
            "ruby", "rb" -> ruby
            "yaml", "yml", "toml" -> config
            "css", "scss" -> css
            "html", "xml" -> markup
            "json" -> json
            else -> fallback
        }
    }
}
