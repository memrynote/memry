package com.memrynote.app.conformance

import androidx.test.ext.junit.runners.AndroidJUnit4
import com.memrynote.app.testing.VectorFiles
import com.memrynote.app.testing.VectorMeta
import com.memrynote.app.testing.assertEveryCase
import com.memrynote.core.blocksFromUpdate
import com.memrynote.core.canonicalFragmentFromUpdate
import com.memrynote.core.tableFromUpdate
import kotlinx.serialization.Serializable
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith

@Serializable
data class NoteBlocksVectors(val meta: VectorMeta, val cases: List<BlockCase>) {
    @Serializable
    data class BlockCase(
        val name: String,
        val pins: String,
        val updateHex: String,
        val expectedBlocks: List<ExpectedBlock>,
        val expectedCanonical: String
    )

    @Serializable
    data class ExpectedBlock(
        val id: String? = null,
        val kind: String,
        val depth: UInt,
        val props: List<ExpectedProp>,
        val inline: List<ExpectedRun>
    )

    @Serializable
    data class ExpectedProp(val name: String, val value: String)

    @Serializable
    data class ExpectedRun(
        val text: String,
        val marks: List<String>,
        val markAttrs: Map<String, String> = emptyMap(),
        val target: String? = null
    )
}

// The `note-blocks` class, on device, through the real UniFFI core.
@RunWith(AndroidJUnit4::class)
class NoteBlocksConformanceTest {
    private val vectors: NoteBlocksVectors by lazy { VectorFiles.load("note-blocks") }

    @Test
    fun suiteRunsEveryDeclaredCase() {
        assertEquals(vectors.meta.caseCount, vectors.cases.size)
        assertTrue("note-blocks corpus must not be empty", vectors.cases.isNotEmpty())
    }

    @Test
    fun blockWalkMatchesCommittedVectors() {
        assertEveryCase(vectors.cases, { it.name }) { entry ->
            val actual = blocksFromUpdate(entry.updateHex.hexToBytes())
            assertEquals(entry.pins, entry.expectedBlocks.size, actual.size)
            for ((block, expected) in actual.zip(entry.expectedBlocks)) {
                assertEquals("${entry.name}: block id", expected.id, block.id)
                assertEquals("${entry.name}: block kind", expected.kind, block.kind)
                assertEquals("${entry.name}: block depth", expected.depth, block.depth)
                assertEquals(
                    "${entry.name}: prop names",
                    expected.props.map { it.name },
                    block.props.map { it.name }
                )
                assertEquals(
                    "${entry.name}: prop values",
                    expected.props.map { it.value },
                    block.props.map { it.value }
                )
                assertEquals("${entry.name}: inline count", expected.inline.size, block.inline.size)
                for ((run, expRun) in block.inline.zip(expected.inline)) {
                    assertEquals("${entry.name}: run text", expRun.text, run.text)
                    assertEquals("${entry.name}: run marks", expRun.marks, run.marks)
                    assertEquals("${entry.name}: run target", expRun.target, run.target)
                    assertEquals("${entry.name}: run markAttrs", expRun.markAttrs, run.markAttrs)
                }
            }
        }
    }

    @Test
    fun canonicalFragmentMatchesCommittedVectors() {
        assertEveryCase(vectors.cases, { it.name }) { entry ->
            val rendered = canonicalFragmentFromUpdate(entry.updateHex.hexToBytes())
            assertEquals(entry.pins, entry.expectedCanonical, rendered)
        }
    }

    @Test
    fun namedStructuralAndLossChecksHold() {
        val divider = blocksOf("divider")
        assertEquals(listOf("paragraph", "divider", "paragraph"), divider.map { it.kind })

        val colored = blocksOf("styles: textColor and backgroundColor").first().inline.first()
        assertEquals("red", colored.markAttrs["textColor"])
        assertEquals("yellow", colored.markAttrs["backgroundColor"])

        for (entry in vectors.cases) {
            if (entry.expectedBlocks.isNotEmpty()) {
                val minDepth = blocksFromUpdate(entry.updateHex.hexToBytes()).minOf { it.depth }
                assertEquals("${entry.name} must start at depth 0", 0u, minDepth)
            }
        }

        val tableCase = caseNamed("table")
        val tableBlocks = blocksFromUpdate(tableCase.updateHex.hexToBytes())
        val table = tableBlocks.first()
        assertEquals("table", table.kind)
        assertEquals(0u, table.depth)
        val tableId = table.id
        assertNotNull("table block must carry id", tableId)
        assertEquals(2, tableBlocks.count { it.kind == "tableRow" })
        val content = tableFromUpdate(tableCase.updateHex.hexToBytes(), tableId!!)
        assertNotNull(content)
        assertEquals(2, content!!.rows.size)
        assertEquals(1u, content.headerRows)
        assertEquals(180.0, content.columnWidths.firstOrNull())

        val cols = blocksOf("columnList")
        assertEquals(listOf("columnList", "column", "paragraph", "column", "bulletListItem"), cols.map { it.kind })
        assertEquals(listOf(0u, 1u, 2u, 1u, 2u), cols.map { it.depth })

        val task = blocksOf("taskBlock").first()
        assertTrue(task.inline.isEmpty())
        assertEquals("A task in a note", task.props.firstOrNull { it.name == "title" }?.value)

        assertTrue(blocksOf("an empty document").isEmpty())
    }

    private fun caseNamed(name: String): NoteBlocksVectors.BlockCase = vectors.cases.first { it.name == name }

    private fun blocksOf(name: String) = blocksFromUpdate(caseNamed(name).updateHex.hexToBytes())

    private fun String.hexToBytes(): ByteArray {
        val len = length / 2
        val out = ByteArray(len)
        for (i in 0 until len) {
            out[i] = ((Character.digit(this[i * 2], 16) shl 4) + Character.digit(this[i * 2 + 1], 16)).toByte()
        }
        return out
    }
}
