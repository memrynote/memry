package com.memrynote.app.ui

import androidx.activity.ComponentActivity
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.junit4.v2.createAndroidComposeRule
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.test.ext.junit.runners.AndroidJUnit4
import com.memrynote.app.design.MemryTheme
import com.memrynote.app.features.notes.NoteRoute
import com.memrynote.app.features.notes.NotesReading
import com.memrynote.app.features.notes.blocks.BlockContext
import com.memrynote.app.features.notes.blocks.BlockTextSlot
import com.memrynote.app.features.notes.blocks.NoteBlockColumn
import com.memrynote.app.features.notes.page.NotePageSlots
import com.memrynote.core.Block
import com.memrynote.core.BlockProp
import com.memrynote.core.FolderSummary
import com.memrynote.core.InlineRun
import com.memrynote.core.NoteBody
import com.memrynote.core.NoteDetail
import com.memrynote.core.NoteSummary
import com.memrynote.core.PortalSlice
import com.memrynote.core.PortalStatus
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.withContext
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith

@RunWith(AndroidJUnit4::class)
class PortalBlockTest {
    @get:Rule
    val compose = createAndroidComposeRule<ComponentActivity>()

    private val renderers = NotePageSlots().renderers
    private var host by mutableStateOf("host")
    private var text by mutableStateOf("""{ "note":"source", "future":true }""")
    private var pass by mutableIntStateOf(0)
    private var opened: NoteRoute? = null
    private var editCalls = 0
    private var reader by mutableStateOf<NotesReading?>(Reader())

    private fun showPortal() {
        compose.setContent {
            MemryTheme {
                val ctx =
                    BlockContext(
                        noteId = host,
                        renderers = renderers,
                        linkSource = reader,
                        openNote = { opened = it },
                        syncPasses = pass,
                        textSlot = BlockTextSlot { _, _, _, _, _ -> editCalls++ },
                        inlineTransform = { _, _ -> error("host review marks inside a portal") }
                    )
                NoteBlockColumn(listOf(fence(text)), ctx)
            }
        }
    }

    @Test
    fun readOnlySliceOpensSourceAndPreservesOriginalFenceThroughRefreshAndDeletion() {
        val source = Reader()
        reader = source
        showPortal()
        compose.onNodeWithText("Title source").assertIsDisplayed()
        compose.onNodeWithText("Initial").assertIsDisplayed()
        compose.onNodeWithText("^par1", substring = true).assertDoesNotExist()
        compose.onNodeWithText("Open source").performClick()
        compose.runOnIdle {
            assertEquals(NoteRoute("source"), opened)
            source.content = "Updated"
            pass++
        }
        compose.onNodeWithText("Updated").assertIsDisplayed()
        compose.onNodeWithText("Initial").assertDoesNotExist()
        compose.runOnIdle {
            source.status = PortalStatus.MISSING_NOTE
            pass++
        }
        compose.onNodeWithText("The source note was deleted. The reference is kept.").assertIsDisplayed()
        compose.onNodeWithText("Open source").assertDoesNotExist()
        compose.onNodeWithText("Updated").assertDoesNotExist()
        compose.runOnIdle {
            assertEquals(0, editCalls)
            assertEquals(setOf(text), source.fences.toSet())
        }
    }

    @Test
    fun changedFenceVaultAndHostNeverShowThePreviousSliceOrAcceptALateResult() {
        val oldVault = Reader()
        reader = oldVault
        showPortal()
        compose.onNodeWithText("Initial").assertIsDisplayed()
        val release = CompletableDeferred<Unit>()
        try {
            compose.runOnIdle {
                oldVault.gate = release
                text = """{"note":"other"}"""
            }
            compose.onNodeWithContentDescription("Opening the source…").assertIsDisplayed()
            compose.onNodeWithText("Initial").assertDoesNotExist()
            compose.onNodeWithText("Title source").assertDoesNotExist()
            compose.runOnIdle {
                assertTrue(oldVault.fences.contains(text))
                reader = Reader().apply { content = "New vault" }
            }
            compose.onNodeWithText("New vault").assertIsDisplayed()
        } finally {
            release.complete(Unit)
        }
        compose.onNodeWithText("Initial").assertDoesNotExist()
        compose.onNodeWithText("Title other").assertIsDisplayed()
        compose.runOnIdle { host = "other" }
        compose.onNodeWithText("This portal leads back to itself.").assertIsDisplayed()
        compose.onNodeWithText("New vault").assertDoesNotExist()
        compose.onNodeWithText("Open source").assertIsDisplayed()
    }

    @Test
    fun unavailableTargetsExplainWhatHappenedAndOnlyOfferUsefulRoutes() {
        val source = Reader()
        source.status = PortalStatus.MISSING_BLOCK
        reader = source
        showPortal()
        compose.onNodeWithText("The block was deleted in Title source.").assertIsDisplayed()
        compose.onNodeWithText("Open source").assertIsDisplayed()
        compose.runOnIdle {
            source.fail = true
            pass++
        }
        compose.onNodeWithText("This portal could not be opened. Open the source note instead.").assertIsDisplayed()
        compose.onNodeWithText("Open source").assertIsDisplayed()
        compose.runOnIdle { text = """{"search":{"text":"exam","tag":"bio"}}""" }
        compose.onNodeWithText("Search portal: exam #bio. Shown on your other devices.").assertIsDisplayed()
        compose.onNodeWithText("Open source").assertDoesNotExist()
        compose.runOnIdle { text = "{ unfinished" }
        compose.onNodeWithText("This portal’s definition could not be read. It is kept as written.").assertIsDisplayed()
        compose.onNodeWithText("Open source").assertDoesNotExist()
        compose.runOnIdle { reader = null }
        compose.onNodeWithText("memry-portal").assertIsDisplayed()
        compose.onNodeWithText("{ unfinished").assertIsDisplayed()
        assertEquals(0, editCalls)
    }

    @Test
    fun nestedFencesStopBeforeTheFourthWindow() {
        reader = Reader().apply { nest = true }
        showPortal()
        compose.onNodeWithText("Portals nest 3 deep. This one opens as a link.").assertIsDisplayed()
        compose.onNodeWithText("Title source11").assertIsDisplayed()
        compose.onNodeWithText("Title source111").assertDoesNotExist()
    }

    private inner class Reader : NotesReading {
        var status = PortalStatus.OK
        var content = "Initial"
        var fail = false
        var nest = false
        var gate: CompletableDeferred<Unit>? = null
        val fences = mutableListOf<String>()

        override suspend fun folders(): List<FolderSummary> = emptyList()

        override suspend fun list(): List<NoteSummary> = emptyList()

        override suspend fun read(id: String): NoteDetail = NoteDetail(
            NoteSummary(id, "Title $id", null, null, null, null, null, emptyList()),
            NoteBody("", true)
        )

        override suspend fun portalSlice(id: String, definitionJson: String): PortalSlice {
            fences.add(definitionJson)
            gate?.let { withContext(NonCancellable) { it.await() } }
            check(!fail)
            val block =
                if (nest) {
                    fence("""{"note":"${id}1"}""")
                } else {
                    Block("p", "paragraph", 0u, emptyList(), listOf(run("$content ^par1")))
                }
            return PortalSlice(status, if (status == PortalStatus.OK) listOf(block) else emptyList())
        }
    }

    private fun run(value: String) = InlineRun(value, emptyList(), emptyMap(), null)

    private fun fence(value: String) = Block(
        "same-row",
        "codeBlock",
        0u,
        listOf(BlockProp("language", "memry-portal")),
        listOf(run(value))
    )
}
