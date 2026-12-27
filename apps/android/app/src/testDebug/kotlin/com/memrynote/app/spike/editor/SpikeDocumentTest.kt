package com.memrynote.app.spike.editor

import com.memrynote.core.Block
import com.memrynote.core.BlockProp
import com.memrynote.core.InlineRun
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNotSame
import org.junit.Assert.assertNull
import org.junit.Assert.assertSame
import org.junit.Test

class SpikeDocumentTest {
    private fun plainBlock(id: String, text: String, kind: String = "paragraph"): Block = Block(
        id = id,
        kind = kind,
        depth = 0u,
        props = emptyList(),
        inline = listOf(InlineRun(text, emptyList(), emptyMap(), null))
    )

    @Test
    fun persistentBlockListHandlesAllTreeDepthsAndStructuralSharing() {
        for (size in listOf(0, 1, 31, 32, 33, 1024, 1025, 2000)) {
            val source = List(size) { i -> plainBlock("b-$i", "text-$i") }
            val persistent = PersistentBlockList.fromList(source)
            assertEquals(source, persistent)
            assertEquals(persistent, source)
            if (size > 0) {
                val targetIdx = size - 1
                val replacement = plainBlock("b-$targetIdx", "updated")
                val updated = persistent.withUpdated(targetIdx, replacement)
                assertEquals(replacement, updated[targetIdx])
                assertEquals(source[targetIdx], persistent[targetIdx])
                assertNotEquals(persistent, updated)
                val expected = source.toMutableList().apply { set(targetIdx, replacement) }
                assertEquals(expected, updated)
                assertEquals(updated, PersistentBlockList.fromList(expected))
            }
        }
    }

    @Test
    fun documentCommitPeerInsertRemoveAndKindUpdatePreserveFullParity() {
        val initial = SpikeDocumentGenerator.generate(count = 150)
        val doc = SpikeDocument(initial)

        assertEquals(150, doc.blocks.value.size)
        assertEquals(150, doc.blockSlots.value.size)
        assertEquals(75, doc.indexOf("blk-75"))
        assertEquals("blk-74", doc.previousBlock("blk-75")?.id)
        assertNull(doc.previousBlock("blk-0"))

        val slot75Key = SpikeDocument.slotKeyFor(initial[75])
        val row75Flow = doc.blockFlow(slot75Key)
        val initialSlotsRef = doc.blockSlots.value

        // Single-block commit updates blocks.value, blockById, row flow, and commitLog without rebuilding blockSlots.
        val editedRuns = listOf(InlineRun("edited-75", emptyList(), emptyMap(), null))
        doc.commit("blk-75", "edited-75", "old-75", editedRuns)
        assertEquals(editedRuns, doc.blockById("blk-75")?.inline)
        assertEquals(editedRuns, doc.blocks.value[75].inline)
        assertEquals(editedRuns, row75Flow.value?.inline)
        assertSame("commit must not rebuild blockSlots", initialSlotsRef, doc.blockSlots.value)
        assertEquals(listOf(RecordedCommit("blk-75", "edited-75", "old-75")), doc.commits)

        // Peer edit updates single block without rebuilding blockSlots.
        val peerRuns = listOf(InlineRun("peer-75", listOf("bold"), emptyMap(), null))
        doc.applyPeerEdit("blk-75", peerRuns)
        assertEquals(peerRuns, doc.blockById("blk-75")?.inline)
        assertEquals(peerRuns, row75Flow.value?.inline)
        assertSame("applyPeerEdit must not rebuild blockSlots", initialSlotsRef, doc.blockSlots.value)

        // Same-kind update preserves blockSlots; kind change updates blockSlots so LazyColumn contentType stays synced.
        val sameKind = requireNotNull(doc.blockById("blk-75")).kind
        doc.updateBlockKind("blk-75", sameKind, listOf(BlockProp("level", "2")), peerRuns)
        assertSame("same-kind update must not rebuild blockSlots", initialSlotsRef, doc.blockSlots.value)

        val nextKind = if (sameKind == "quote") "heading" else "quote"
        doc.updateBlockKind("blk-75", nextKind, emptyList(), peerRuns)
        assertEquals(nextKind, doc.blockById("blk-75")?.kind)
        assertEquals(nextKind, doc.blockSlots.value[75].kind)
        assertNotSame(initialSlotsRef, doc.blockSlots.value)

        // Insert after blk-75 shifts subsequent indices cleanly.
        val inserted = doc.insertBlockAfter("blk-75", kind = "paragraph", inline = editedRuns)
        val insertedId = requireNotNull(inserted.id)
        assertEquals(151, doc.blocks.value.size)
        assertEquals(76, doc.indexOf(insertedId))
        assertEquals(77, doc.indexOf("blk-76"))
        assertEquals("blk-75", doc.previousBlock(insertedId)?.id)

        // Insert after unknown id appends to tail.
        val appended = doc.insertBlockAfter("missing-id", kind = "quote")
        assertEquals(151, doc.indexOf(requireNotNull(appended.id)))

        // Remove shifts indices back and clears removed row flow.
        doc.removeBlock("blk-75")
        assertNull(doc.blockById("blk-75"))
        assertEquals(-1, doc.indexOf("blk-75"))
        assertNull(row75Flow.value)
        assertEquals(75, doc.indexOf(insertedId))
        assertEquals(151, doc.blocks.value.size)

        doc.clearCommits()
        assertEquals(emptyList<RecordedCommit>(), doc.commits)

        // Unknown or removed keys return a shared null StateFlow without growing blockFlows.
        assertEquals(0, doc.activeBlockFlowCount)
        val missingA = doc.blockFlow("b:does-not-exist-1")
        val missingB = doc.blockFlow("b:does-not-exist-2")
        val removedAgain = doc.blockFlow(slot75Key)
        assertNull(missingA.value)
        assertSame(missingA, missingB)
        assertSame(missingA, removedAgain)
        assertEquals(0, doc.activeBlockFlowCount)
    }
}
