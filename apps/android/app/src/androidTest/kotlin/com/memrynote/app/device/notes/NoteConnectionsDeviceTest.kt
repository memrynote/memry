package com.memrynote.app.device.notes

import androidx.test.ext.junit.runners.AndroidJUnit4
import com.memrynote.app.core.CoreExecutor
import com.memrynote.app.core.ErrorMapping
import com.memrynote.app.core.ErrorStrings
import com.memrynote.app.core.Log
import com.memrynote.app.features.notes.CoreNotesReader
import com.memrynote.app.features.notes.CoreNotesWriter
import com.memrynote.app.features.notes.links.CoreMentionLinker
import com.memrynote.app.features.notes.links.MentionChoice
import com.memrynote.app.features.notes.links.UnlinkedMentionLocator
import com.memrynote.app.features.search.CoreVaultSearch
import com.memrynote.app.features.search.VaultSearchIndex
import com.memrynote.app.features.sync.VaultBodyAccess
import com.memrynote.app.testing.ScratchVault
import com.memrynote.core.BacklinkOrder
import com.memrynote.core.BlockEdit
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith

@RunWith(AndroidJUnit4::class)
class NoteConnectionsDeviceTest {
    @get:Rule
    val scratch = ScratchVault()

    @Test
    fun linkingTheSecondAliasPersistsItsNodeAndMovesTheSourceToBacklinks() = runTest {
        val executor = CoreExecutor()
        val vault = scratch.vault
        val reader = CoreNotesReader(vault, executor)
        val writer = CoreNotesWriter(vault, scratch.secureStore, executor)
        val mapping = ErrorMapping(strings = ErrorStrings { id, _ -> "res:$id" }, log = Log.capturing { _, _ -> })
        val target = writer.create("Москва", null)
        val linked = writer.create("Первый", null)
        val source = writer.create("Второй", null)
        val original = "東京 москва и москва!"
        val linker = CoreMentionLinker(vault, scratch.secureStore, executor, VaultBodyAccess())
        vault.notesWriter(scratch.secureStore).use { edit ->
            assertTrue(edit.editBlock(linked, BlockEdit.InsertParagraph(null, "Москва", "link")))
            assertTrue(
                edit.editBlock(
                    linked,
                    BlockEdit.InsertInline("link", 0u, 12u, "wikiLink", "", mapOf("target" to "Москва", "alias" to ""))
                )
            )
            assertTrue(edit.editBlock(source, BlockEdit.InsertParagraph(null, original, "text")))
        }
        vault.search(null).use { handle ->
            val search = CoreVaultSearch(handle, executor)
            val index = VaultSearchIndex(search, this, mapping)
            index.reindex()
            assertEquals(listOf(linked), search.linksTo(target, BacklinkOrder.RECENT).map { it.sourceId })
            val mention = search.unlinkedMentions(target).single()
            assertEquals(source, mention.sourceId)
            assertEquals(listOf("москва", "москва"), mention.mentions)
            val spot = requireNotNull(UnlinkedMentionLocator.locate(mention, reader.blocks(source).orEmpty())[1])
            val choice = MentionChoice(mention, 1, target, "Москва", spot)
            vault.notesWriter(scratch.secureStore).use { edit ->
                assertTrue(edit.editBlock(source, BlockEdit.SetText("text", "new $original")))
                assertFalse(linker.link(choice))
                assertEquals(
                    "new $original",
                    reader.blocks(source)?.single {
                        it.id == "text"
                    }?.inline?.joinToString("") { it.text }
                )
                assertTrue(edit.editBlock(source, BlockEdit.SetText("text", original)))
            }
            assertTrue(linker.link(choice))
            val runs = requireNotNull(reader.blocks(source)).single { it.id == "text" }.inline
            assertEquals("東京 москва и ", runs.first().text)
            val wiki = runs.single { "wikiLink" in it.marks }
            assertEquals("Москва", wiki.target)
            assertEquals("москва", wiki.markAttrs["wikiLink.alias"])
            assertEquals("!", runs.last().text)
            index.reindex()
            assertEquals(setOf(linked, source), search.linksTo(target, BacklinkOrder.TITLE).map { it.sourceId }.toSet())
            assertTrue(search.unlinkedMentions(target).isEmpty())
        }
    }
}
