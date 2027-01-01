package com.memrynote.app.conformance

import androidx.test.ext.junit.runners.AndroidJUnit4
import com.memrynote.app.core.CoreExecutor
import com.memrynote.app.features.notes.CoreNotesReader
import com.memrynote.app.testing.ScratchVault
import com.memrynote.core.BlockEdit
import com.memrynote.core.PortalStatus
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith

@RunWith(AndroidJUnit4::class)
class PortalSliceWiringTest {
    @get:Rule
    val scratch = ScratchVault()

    @Test
    fun resolvesAnchoredBlocksAndDistinguishesMissingTargetsFromInvalidFences() = runTest {
        val executor = CoreExecutor()
        val reader = CoreNotesReader(scratch.vault, executor)
        val id =
            executor.run {
                val writer = scratch.vault.notesWriter(scratch.secureStore)
                val note = writer.create("Source", null)
                assertTrue(writer.editBlock(note, BlockEdit.InsertParagraph(null, "First ^par1", "first")))
                assertTrue(writer.editBlock(note, BlockEdit.InsertParagraph("first", "Second ^par2", "second")))
                note
            }
        val definition = """{"note":"$id","blocks":["par2"],"future":42}"""
        val slice = reader.portalSlice(id, definition)
        assertEquals(PortalStatus.OK, slice.status)
        assertEquals(listOf("second"), slice.blocks.map { it.id })
        val missing = reader.portalSlice(id, """{"note":"$id","blocks":["gone"]}""")
        assertEquals(PortalStatus.MISSING_BLOCK, missing.status)
        assertEquals(PortalStatus.MISSING_NOTE, reader.portalSlice("gone", """{"note":"gone"}""").status)
        assertEquals(PortalStatus.INVALID, reader.portalSlice(id, "{}").status)
        assertEquals(listOf("First ^par1", "Second ^par2"), reader.blocks(id)?.map { it.inline.single().text })
    }
}
