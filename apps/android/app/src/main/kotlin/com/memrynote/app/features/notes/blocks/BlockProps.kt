package com.memrynote.app.features.notes.blocks

import androidx.annotation.StringRes
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.text.style.TextAlign
import com.memrynote.app.R
import com.memrynote.app.design.MemryIcons
import com.memrynote.core.Block
import com.memrynote.core.InlineRun

private val BULLET_LADDER = listOf("\u2022", "\u25E6", "\u25AA")

fun Block.propValue(name: String): String? = props.firstOrNull { it.name == name }?.value

fun Block.propFlag(name: String): Boolean = propValue(name) == "true"

val Block.plainText: String
    get() = inline.joinToString(separator = "") { it.text }

val Block.headingLevel: Int
    get() = propValue("level")?.toIntOrNull() ?: 1

val Block.bulletMarker: String
    get() = BULLET_LADDER[depth.toInt() % BULLET_LADDER.size]

val Block.blockTextAlign: TextAlign
    get() =
        when (propValue("textAlignment")) {
            "center" -> TextAlign.Center
            "right" -> TextAlign.End
            "justify" -> TextAlign.Justify
            else -> TextAlign.Start
        }

val Block.blockHorizontalAlignment: Alignment.Horizontal
    get() =
        when (propValue("textAlignment")) {
            "center" -> Alignment.CenterHorizontally
            "right" -> Alignment.End
            else -> Alignment.Start
        }

val Block.blockInkName: String?
    get() = propValue("textColor")

val Block.blockFillName: String?
    get() = propValue("backgroundColor")

val Block.inlineImageRuns: List<InlineRun>
    get() = inline.filter { "inlineImage" in it.marks }

val Block.isStructuralColumnBlock: Boolean
    get() = kind == "columnList" || kind == "column"

enum class CalloutKind(val id: String, @param:StringRes val nameRes: Int, val hue: String) {
    INFO("info", R.string.notes_callout_info, "blue"),
    WARNING("warning", R.string.notes_callout_warning, "yellow"),
    ERROR("error", R.string.notes_callout_error, "red"),
    SUCCESS("success", R.string.notes_callout_success, "green"),
    NOTE("note", R.string.notes_callout_note, "blue"),
    ABSTRACT("abstract", R.string.notes_callout_abstract, "green"),
    TODO("todo", R.string.notes_callout_todo, "blue"),
    TIP("tip", R.string.notes_callout_tip, "brown"),
    IMPORTANT("important", R.string.notes_callout_important, "pink"),
    QUESTION("question", R.string.notes_callout_question, "orange"),
    EXAMPLE("example", R.string.notes_callout_example, "purple"),
    QUOTE("quote", R.string.notes_callout_quote, "gray"),
    BUG("bug", R.string.notes_callout_bug, "red");

    @Composable
    fun icon(): ImageVector = when (this) {
        INFO -> MemryIcons.info
        WARNING -> MemryIcons.warning
        ERROR -> MemryIcons.cancel
        SUCCESS -> MemryIcons.checkCircle
        NOTE -> MemryIcons.edit
        ABSTRACT -> MemryIcons.article
        TODO -> MemryIcons.checklist
        TIP -> MemryIcons.lightbulb
        IMPORTANT -> MemryIcons.flag
        QUESTION -> MemryIcons.help
        EXAMPLE -> MemryIcons.list
        QUOTE -> MemryIcons.formatQuote
        BUG -> MemryIcons.bugReport
    }

    companion object {
        fun named(id: String?): CalloutKind = entries.firstOrNull { it.id == id } ?: INFO
    }
}
