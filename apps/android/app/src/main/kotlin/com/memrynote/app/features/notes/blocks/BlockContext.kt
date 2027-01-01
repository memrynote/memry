package com.memrynote.app.features.notes.blocks

import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.style.TextAlign
import com.memrynote.app.features.notes.DateMentionStrings
import com.memrynote.app.features.notes.NoteRoute
import com.memrynote.app.features.notes.NotesReading
import com.memrynote.app.features.notes.portal.PortalAncestry
import com.memrynote.app.features.sync.AttachmentFetchState
import com.memrynote.app.features.sync.VaultFilling
import com.memrynote.core.Block
import com.memrynote.core.BlockAttachment
import com.memrynote.core.Reachable
import com.memrynote.core.TableContent
import com.memrynote.core.TaskCard
import java.io.File

fun interface BlockRenderer {
    @Composable
    fun Render(row: NoteBlockRow, ctx: BlockContext)
}

data class RegisteredBlockRenderer(
    val kind: String,
    val priority: Int,
    val applies: (Block) -> Boolean,
    val breaksOut: Boolean,
    val renderer: BlockRenderer
)

class BlockRenderers {
    private val entries = HashMap<String, MutableList<RegisteredBlockRenderer>>()

    fun register(
        kind: String,
        priority: Int = 0,
        applies: (Block) -> Boolean = { true },
        breaksOut: Boolean = false,
        renderer: BlockRenderer
    ) {
        val list = entries.getOrPut(kind) { ArrayList() }
        list.add(
            RegisteredBlockRenderer(
                kind = kind,
                priority = priority,
                applies = applies,
                breaksOut = breaksOut,
                renderer = renderer
            )
        )
        list.sortByDescending { it.priority }
    }

    fun resolve(block: Block): RegisteredBlockRenderer? = entries[block.kind]?.firstOrNull { it.applies(block) }
}

fun interface BlockTextSlot {
    @Composable
    fun Text(row: NoteBlockRow, text: AnnotatedString, style: TextStyle, align: TextAlign, modifier: Modifier)

    companion object {
        val Default: BlockTextSlot =
            BlockTextSlot { _, text, style, align, modifier ->
                BlockText(text = text, style = style, align = align, modifier = modifier)
            }
    }
}

fun interface RowDecorator {
    @Composable
    fun Decorate(row: NoteBlockRow, content: @Composable () -> Unit)

    companion object {
        val Default: RowDecorator = RowDecorator { _, content -> content() }
    }
}

typealias CodeStyler = (code: String, language: String?, dark: Boolean) -> AnnotatedString

data class BlockContext(
    val noteId: String,
    val renderers: BlockRenderers,
    val layout: NoteBodyLayout = DefaultNoteBodyLayout,
    val textSlot: BlockTextSlot = BlockTextSlot.Default,
    val codeStyler: CodeStyler = PlainCode,
    val rowDecorator: RowDecorator = RowDecorator.Default,
    val portalAncestry: PortalAncestry = PortalAncestry(),
    val openNote: ((NoteRoute) -> Unit)? = null,
    val openWikiTarget: ((String) -> Unit)? = null,
    val openTag: ((String) -> Unit)? = null,
    val openUrl: (String) -> Unit = {},
    val titleExists: ((String) -> Boolean)? = null,
    val tagColors: Map<String, String> = emptyMap(),
    val tables: Map<String, TableContent> = emptyMap(),
    val attachments: Map<String, BlockAttachment> = emptyMap(),
    val attachmentFetches: Map<String, AttachmentFetchState> = emptyMap(),
    val attachmentReloadGeneration: Int = 0,
    val retryAttachments: (() -> Unit)? = null,
    val vaultImagesDir: File? = null,
    val integrityCache: AttachmentIntegrityCache = AttachmentIntegrityCache.shared,
    val taskCards: Map<String, TaskCard> = emptyMap(),
    val inlineTransform: (NoteBlockRow, AnnotatedString) -> AnnotatedString = IdentityInlineTransform,
    val linkSource: NotesReading? = null,
    val linkFiller: VaultFilling? = null,
    val linkReachability: (() -> Reachable)? = null,
    val syncPasses: Int = 0,
    val insideBox: Boolean = false,
    val checkboxBase: Int? = null,
    val inheritsInk: Boolean = false,
    val highlightedBlockIndex: Int? = null,
    val onToggleBlock: ((NoteBlockRow) -> Unit)? = null,
    val onToggleCheckbox: ((Int) -> Unit)? = null,
    val dateStrings: DateMentionStrings? = null
) {
    companion object {
        val PlainCode: CodeStyler = { code, _, _ -> AnnotatedString(code) }
        val IdentityInlineTransform: (NoteBlockRow, AnnotatedString) -> AnnotatedString = { _, text -> text }
    }
}
