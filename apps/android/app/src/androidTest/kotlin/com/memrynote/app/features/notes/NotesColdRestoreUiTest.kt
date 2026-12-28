package com.memrynote.app.features.notes

import androidx.activity.ComponentActivity
import androidx.compose.runtime.getValue
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.junit4.v2.createAndroidComposeRule
import androidx.compose.ui.test.onAllNodesWithTag
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.test.ext.junit.runners.AndroidJUnit4
import com.memrynote.app.core.ErrorMapping
import com.memrynote.app.core.ErrorStrings
import com.memrynote.app.core.Log
import com.memrynote.app.design.MemryTheme
import com.memrynote.app.features.folders.FolderScreen
import com.memrynote.app.features.notes.tags.TagListScreen
import com.memrynote.app.features.notes.tags.TaggedNotesScreen
import com.memrynote.app.features.notes.tags.TaggedNotesStore
import com.memrynote.core.BookmarkEntry
import com.memrynote.core.FolderSummary
import com.memrynote.core.InlineRun
import com.memrynote.core.NoteDetail
import com.memrynote.core.NoteListDetail
import com.memrynote.core.NoteSummary
import com.memrynote.core.TagSummary
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import org.junit.After
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith

@RunWith(AndroidJUnit4::class)
class NotesColdRestoreUiTest {
    @get:Rule
    val compose = createAndroidComposeRule<ComponentActivity>()

    private var scope: CoroutineScope? = null

    private fun testScope(): CoroutineScope =
        CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate).also { scope = it }

    private fun testMapping(): ErrorMapping = ErrorMapping(
        strings = ErrorStrings { id, _ -> "Error $id" },
        log = Log.capturing { _, _ -> }
    )

    private class ColdFakeReader : NotesReading {
        override suspend fun folders(): List<FolderSummary> =
            listOf(FolderSummary("Projects", null, "Projects", null, null))

        override suspend fun list(): List<NoteSummary> = listOf(
            NoteSummary("n1", "Project Note", "Projects", null, null, 1_000L, 2_000L, emptyList())
        )

        override suspend fun read(id: String): NoteDetail? = null

        override suspend fun tags(): List<TagSummary> = listOf(TagSummary("roadmap", 1u, "blue"))

        override suspend fun bookmarks(): List<BookmarkEntry> = listOf(
            BookmarkEntry("b1", "note", "n1", "Project Note", null, null, null, 0L)
        )

        override suspend fun listDetails(): List<NoteListDetail> = listOf(
            NoteListDetail(
                noteId = "n1",
                tags = listOf("roadmap"),
                preview = listOf(
                    InlineRun(text = "Cold preview body", marks = emptyList(), target = null, markAttrs = emptyMap())
                )
            )
        )

        override suspend fun notesTagged(tag: String): List<NoteSummary> = list()
    }

    @After
    fun tearDown() {
        scope?.cancel()
        scope = null
    }

    @Test
    fun coldRestoredFolderScreenLoadsExistingAndMissingFoldersWithoutRoot() {
        val store =
            NotesBrowseStore(
                reader = ColdFakeReader(),
                writer = null,
                mapping = ::testMapping,
                scope = testScope()
            )

        compose.setContent {
            MemryTheme {
                FolderScreen(
                    folderPath = "Projects",
                    store = store,
                    onBack = {},
                    onOpenFolder = {},
                    onOpenNote = {}
                )
            }
        }

        compose.waitForIdle()
        assertTrue(compose.onAllNodesWithTag("folder.loading").fetchSemanticsNodes().isEmpty())
        compose.onNodeWithTag("note.row.n1").assertIsDisplayed()
        compose.onNodeWithText("Project Note").assertIsDisplayed()
    }

    @Test
    fun coldRestoredDeletedFolderTransitionsToMissingNotice() {
        val store =
            NotesBrowseStore(
                reader = ColdFakeReader(),
                writer = null,
                mapping = ::testMapping,
                scope = testScope()
            )

        compose.setContent {
            MemryTheme {
                FolderScreen(
                    folderPath = "DeletedFolder",
                    store = store,
                    onBack = {},
                    onOpenFolder = {},
                    onOpenNote = {}
                )
            }
        }

        compose.waitForIdle()
        assertTrue(compose.onAllNodesWithTag("folder.loading").fetchSemanticsNodes().isEmpty())
        compose.onNodeWithTag("folder.missing").assertIsDisplayed()
    }

    @Test
    fun coldRestoredTagListBookmarkListAndTaggedNotesLoadWithoutRoot() {
        val reader = ColdFakeReader()
        val prefs = InMemoryNotesBrowsePreferences().apply { setRowStyle(NoteRowStyle.DETAILED) }
        val browse =
            NotesBrowseStore(
                reader = reader,
                writer = null,
                mapping = ::testMapping,
                prefs = prefs,
                scope = testScope()
            )
        val tagStore =
            TaggedNotesStore(
                initialTag = "roadmap",
                reader = reader,
                browse = browse,
                tagAdmin = null,
                mapping = ::testMapping,
                scope = browse.scope
            )

        compose.setContent {
            MemryTheme {
                TaggedNotesScreen(
                    store = tagStore,
                    browse = browse,
                    onBack = {},
                    onOpenNote = {},
                    onTagRenamedOrMerged = {}
                )
            }
        }

        compose.waitForIdle()
        assertTrue(browse.phase.value is BrowsePhase.Ready)
        compose.onNodeWithText("Cold preview body").assertIsDisplayed()
        assertTrue(browse.tags.value.isNotEmpty())
        assertTrue(browse.bookmarks.value.isNotEmpty())
    }

    @Test
    fun coldRestoredTagListAndBookmarkListPopulateViaRefreshOrLoad() {
        val store =
            NotesBrowseStore(
                reader = ColdFakeReader(),
                writer = null,
                mapping = ::testMapping,
                scope = testScope()
            )

        compose.setContent {
            MemryTheme {
                val tags by store.tags.collectAsStateWithLifecycle()
                TagListScreen(
                    tags = tags,
                    onRefresh = { store.launchAction { refreshOrLoad() } },
                    onBack = {},
                    onOpenTag = {}
                )
            }
        }

        compose.waitForIdle()
        compose.onNodeWithText("#roadmap").assertIsDisplayed()
    }

    @Test
    fun coldRestoredBookmarkListPopulatesViaRefreshOrLoad() {
        val store =
            NotesBrowseStore(
                reader = ColdFakeReader(),
                writer = null,
                mapping = ::testMapping,
                scope = testScope()
            )

        compose.setContent {
            MemryTheme {
                val bookmarks by store.bookmarks.collectAsStateWithLifecycle()
                BookmarkListScreen(
                    bookmarks = bookmarks,
                    onRefresh = { store.launchAction { refreshOrLoad() } },
                    onBack = {},
                    onOpenNote = {},
                    onOpenFolder = {},
                    onOpenTag = {},
                    onOpenJournalDay = {},
                    onOpenTask = {}
                )
            }
        }

        compose.waitForIdle()
        compose.onNodeWithTag("bookmark.row.b1").assertIsDisplayed()
        compose.onNodeWithText("Project Note").assertIsDisplayed()
    }
}
