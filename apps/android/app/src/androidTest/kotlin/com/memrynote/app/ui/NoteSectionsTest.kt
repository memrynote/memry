package com.memrynote.app.ui

import androidx.activity.ComponentActivity
import androidx.compose.foundation.layout.Column
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.assertIsNotEnabled
import androidx.compose.ui.test.junit4.v2.createAndroidComposeRule
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performTextInput
import androidx.test.ext.junit.runners.AndroidJUnit4
import com.memrynote.app.core.CoreExecutor
import com.memrynote.app.core.ErrorMapping
import com.memrynote.app.core.ErrorStrings
import com.memrynote.app.core.Log
import com.memrynote.app.design.MemryTheme
import com.memrynote.app.features.notes.CoreNotesReader
import com.memrynote.app.features.notes.CoreNotesWriter
import com.memrynote.app.features.notes.NotesBrowseStore
import com.memrynote.app.features.notes.NotesReading
import com.memrynote.app.features.notes.NotesWriting
import com.memrynote.app.features.notes.extras.rememberFromTemplate
import com.memrynote.app.features.notes.links.ConnectionNavigation
import com.memrynote.app.features.notes.links.NoteConnections
import com.memrynote.app.features.notes.links.NoteConnectionsStore
import com.memrynote.app.features.notes.links.UnlinkedMentionsSection
import com.memrynote.app.features.notes.review.ReviewCommentsSection
import com.memrynote.app.features.search.VaultSearching
import com.memrynote.app.testing.ScratchVault
import com.memrynote.core.BacklinkOrder
import com.memrynote.core.BacklinkRow
import com.memrynote.core.Block
import com.memrynote.core.CommentKind
import com.memrynote.core.InlineRun
import com.memrynote.core.LinkedTask
import com.memrynote.core.ReviewComment
import com.memrynote.core.TemplateSummary
import com.memrynote.core.UnlinkedMention
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.cancel
import kotlinx.coroutines.launch
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith

@RunWith(AndroidJUnit4::class)
class NoteSectionsTest {
    @get:Rule
    val compose = createAndroidComposeRule<ComponentActivity>()

    @get:Rule
    val scratch = ScratchVault()

    private val scope = CoroutineScope(Dispatchers.Main.immediate)
    private val executor = CoreExecutor()
    private val mapping = ErrorMapping(strings = ErrorStrings { id, _ -> "res:$id" }, log = Log.capturing { _, _ -> })
    private var opened = ""
    private val navigation = ConnectionNavigation({ opened = it }, { opened = it }, { opened = it })

    private val search = object : VaultSearching {
        override suspend fun reindex() = Unit

        override suspend fun linksTo(targetId: String, order: BacklinkOrder): List<BacklinkRow> {
            val notes = listOf("First", "Second").map { BacklinkRow(it, it, "note", null, "Test", false, 0L) }
            val journal = BacklinkRow("j2026-01-09", "Day", "journal", null, "Test", false, 0L)
            return (if (order == BacklinkOrder.OLDEST) notes.reversed() else notes) + journal
        }

        override suspend fun unlinkedMentions(targetId: String) =
            listOf(UnlinkedMention("source", "Source", "note", null, listOf("Test", "test")))
    }

    @After
    fun tearDown() {
        scope.cancel()
    }

    @Test
    fun oneCardOmitsEmptyGroupsAndOrdersSourcesAboveTasksAndReminders() {
        val store = NoteConnectionsStore("id", CoreNotesReader(scratch.vault, executor), { mapping })
        var populated by mutableStateOf(false)
        compose.setContent {
            MemryTheme {
                val state by store.backlinks.collectAsState()
                LaunchedEffect(populated, state.order) { store.loadBacklinks(if (populated) search else null) }
                val task = LinkedTask("t", "Pack", true, null, true)
                NoteConnections(
                    state,
                    if (populated) listOf(task) else emptyList(),
                    populated,
                    store::orderBy,
                    navigation
                ) {
                    Text("Reminder group")
                }
            }
        }
        compose.onNodeWithTag("note.connections").assertDoesNotExist()
        compose.runOnIdle { populated = true }
        compose.onNodeWithTag("note.connections").assertIsDisplayed()
        compose.onNodeWithText("Reminder group").assertIsDisplayed()
        compose.onNodeWithText("Recent").performClick()
        compose.onNodeWithText("Oldest").performClick()
        compose.waitForIdle()
        val first = compose.onNodeWithText("First").fetchSemanticsNode().boundsInRoot
        val second = compose.onNodeWithText("Second").fetchSemanticsNode().boundsInRoot
        val task = compose.onNodeWithText("Pack").fetchSemanticsNode().boundsInRoot
        val reminders = compose.onNodeWithText("Reminder group").fetchSemanticsNode().boundsInRoot
        check(second.top < first.top && first.top < task.top && task.top < reminders.top)
        compose.onNodeWithText("Journal").performClick()
        compose.runOnIdle { assertEquals("2026-01-09", opened) }
        compose.onNodeWithText("Pack").performClick()
        compose.runOnIdle { assertEquals("t", opened) }
    }

    @Test
    fun reviewingMentionsDisablesSiblingActionsUntilARefusalIsVisible() {
        val reader = object : NotesReading by CoreNotesReader(scratch.vault, executor) {
            override suspend fun blocks(id: String): List<Block> {
                val run = InlineRun("Test test", emptyList(), emptyMap(), null)
                return listOf(Block("text", "paragraph", 0u, emptyList(), listOf(run)))
            }
        }
        val store = NoteConnectionsStore("id", reader, { mapping })
        val result = CompletableDeferred<Boolean>()
        compose.setContent {
            MemryTheme {
                val state by store.mentions.collectAsState()
                LaunchedEffect(state.expanded) { store.loadMentions(search, true) }
                Column {
                    UnlinkedMentionsSection(state, navigation, store::toggle) { row, index ->
                        scope.launch { store.link(row, index, "Test") { result.await() } }
                    }
                }
            }
        }
        compose.onNodeWithText("Source").assertDoesNotExist()
        compose.onNodeWithText("Review").performClick()
        compose.onNodeWithContentDescription("Link “Test”").performClick()
        compose.onNodeWithContentDescription("Link “test”").assertIsNotEnabled()
        result.complete(false)
        compose.onNodeWithText("That mention changed. The list is up to date now.").assertIsDisplayed()
    }

    @Test
    fun reviewCardsIncludeTheOldTextAndCommentBody() {
        val first = ReviewComment("c", CommentKind.COMMENT, "words", 0u, 1u, null, "Explain", null, null)
        val next = first.copy(id = "s", kind = CommentKind.SUBSTITUTION, originalText = "earlier", body = null)
        compose.setContent { MemryTheme { ReviewCommentsSection(listOf(first, next)) } }
        compose.onNodeWithText("Explain").assertIsDisplayed()
        compose.onNodeWithText("earlier").assertIsDisplayed()
    }

    @Test
    fun templateSheetCreatesInTheSelectedFolderAndOpensTheResult() {
        val reader = object : NotesReading by CoreNotesReader(scratch.vault, executor) {
            override suspend fun templates() = listOf(TemplateSummary("id", "Agenda", "Planning", null))
        }
        val writer = object : NotesWriting by CoreNotesWriter(scratch.vault, scratch.secureStore, executor) {
            override suspend fun createFromTemplate(templateId: String, title: String, folderPath: String?) =
                "$folderPath/$title/$templateId"
        }
        val store = NotesBrowseStore(reader, writer, mapping = { mapping }, scope = scope)
        compose.setContent {
            MemryTheme {
                val show = rememberFromTemplate(store, "Work") { opened = it }
                TextButton(onClick = requireNotNull(show)) { Text("Templates") }
            }
        }
        compose.onNodeWithText("Templates").performClick()
        compose.onNodeWithContentDescription("Title for the new note").performTextInput("Launch")
        compose.onNodeWithText("Agenda").performClick()
        compose.waitUntil(timeoutMillis = 5_000) { opened.isNotEmpty() }
        assertEquals("Work/Launch/id", opened)
        compose.onNodeWithText("Agenda").assertDoesNotExist()
    }
}
