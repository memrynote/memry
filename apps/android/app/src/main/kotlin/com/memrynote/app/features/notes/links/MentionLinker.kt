package com.memrynote.app.features.notes.links

import com.memrynote.app.core.CoreExecutor
import com.memrynote.app.features.sync.VaultBodyAccess
import com.memrynote.core.BlockEdit
import com.memrynote.core.SecureStore
import com.memrynote.core.UnlinkedMention
import com.memrynote.core.Vault

data class MentionChoice(
    val source: UnlinkedMention,
    val index: Int,
    val targetId: String,
    val title: String,
    val spot: UnlinkedMentionLocator.Spot
)

fun interface MentionLinker {
    suspend fun link(choice: MentionChoice): Boolean
}

class CoreMentionLinker(
    private val vault: Vault,
    private val store: SecureStore,
    private val executor: CoreExecutor,
    private val bodies: VaultBodyAccess
) : MentionLinker {
    override suspend fun link(choice: MentionChoice): Boolean = bodies.edit {
        executor.run {
            val source = choice.source
            val index = choice.index
            val title = choice.title
            val spot = choice.spot
            val notes = vault.notes()
            val blocks = notes.blocks(source.sourceId).orEmpty()
            val current = UnlinkedMentionLocator.locate(source, blocks).getOrNull(index)
            val sameTarget = notes.read(choice.targetId)?.summary?.title == title &&
                notes.resolveWikiTarget(title)?.id == choice.targetId
            if (source.sourceKind != "note" || current != spot || !sameTarget) {
                false
            } else {
                val alias = source.mentions[index].trim().takeUnless { it == title }.orEmpty()
                val edit = BlockEdit.InsertInline(
                    blockId = spot.blockId,
                    start = spot.start.toUInt(),
                    end = spot.end.toUInt(),
                    kind = "wikiLink",
                    text = "",
                    attrs = mapOf("target" to title, "alias" to alias)
                )
                vault.notesWriter(store).use { it.editBlock(source.sourceId, edit) }
            }
        }
    }
}
