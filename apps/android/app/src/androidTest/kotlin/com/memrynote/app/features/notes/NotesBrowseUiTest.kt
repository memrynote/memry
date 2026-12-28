package com.memrynote.app.features.notes

import androidx.activity.ComponentActivity
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.assertTextEquals
import androidx.compose.ui.test.junit4.v2.createAndroidComposeRule
import androidx.compose.ui.test.longClick
import androidx.compose.ui.test.onAllNodesWithTag
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performTextClearance
import androidx.compose.ui.test.performTextInput
import androidx.compose.ui.test.performTouchInput
import androidx.compose.ui.test.swipeLeft
import androidx.test.ext.junit.runners.AndroidJUnit4
import com.memrynote.app.core.ErrorMapping
import com.memrynote.app.core.ErrorStrings
import com.memrynote.app.core.Log
import com.memrynote.app.design.MemryTheme
import com.memrynote.app.features.notes.tags.TaggedNotesScreen
import com.memrynote.app.features.notes.tags.TaggedNotesStore
import com.memrynote.core.FolderSummary
import com.memrynote.core.InlineRun
import com.memrynote.core.NoteDetail
import com.memrynote.core.NoteListDetail
import com.memrynote.core.NoteSummary
import com.memrynote.core.TagItem
import com.memrynote.core.TagSummary
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith

@RunWith(AndroidJUnit4::class)
class NotesBrowseUiTest {
    @get:Rule
    val compose = createAndroidComposeRule<ComponentActivity>()

    private var scope: CoroutineScope? = null

    private fun testScope(): CoroutineScope =
        CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate).also { scope = it }

    private fun testMapping(): ErrorMapping = ErrorMapping(
        strings = ErrorStrings { id, _ -> "Error $id" },
        log = Log.capturing { _, _ -> }
    )

    private class UiFakeReader(
        var folders: List<FolderSummary> = emptyList(),
        var notes: List<NoteSummary> = emptyList(),
        var tags: List<TagSummary> = emptyList(),
        var details: List<NoteListDetail> = emptyList(),
        var failList: Throwable? = null
    ) : NotesReading {
        override suspend fun folders(): List<FolderSummary> {
            failList?.let { throw it }
            return folders
        }

        override suspend fun list(): List<NoteSummary> {
            failList?.let { throw it }
            return notes
        }

        override suspend fun read(id: String): NoteDetail? = null

        override suspend fun tags(): List<TagSummary> = tags

        override suspend fun listDetails(): List<NoteListDetail> = details

        override suspend fun notesTagged(tag: String): List<NoteSummary> = notes
    }

    @Suppress("TooManyFunctions")
    private class UiFakeWriter(private val reader: UiFakeReader, var failRename: Throwable? = null) : NotesWriting {
        val createdFolders = ArrayList<String>()
        val deletedIds = ArrayList<String>()

        override suspend fun create(title: String, folderPath: String?): String = "created-1"

        override suspend fun rename(id: String, title: String) {
            failRename?.let { throw it }
            reader.notes = reader.notes.map { if (it.id == id) it.copy(title = title) else it }
        }

        override suspend fun move(id: String, folderPath: String?) = Unit

        override suspend fun delete(id: String) {
            deletedIds.add(id)
            reader.notes = reader.notes.filterNot { it.id == id }
        }

        override suspend fun createFromTemplate(templateId: String, title: String, folderPath: String?): String = "t1"

        override suspend fun createFolder(path: String) {
            createdFolders.add(path)
        }

        override suspend fun setFolderIcon(path: String, icon: String?, iconColor: String?) = Unit

        override suspend fun renameFolder(path: String, newName: String) = Unit

        override suspend fun moveFolder(path: String, newParent: String?) = Unit

        override suspend fun deleteFolder(path: String) = Unit

        override suspend fun duplicate(id: String, title: String): String = "dup"

        override suspend fun isBookmarked(itemType: String, itemId: String): Boolean = false

        override suspend fun toggleBookmark(itemType: String, itemId: String): Boolean = true

        override suspend fun setIcon(id: String, icon: String?, iconColor: String?) = Unit

        override suspend fun setTags(id: String, tags: List<String>) = Unit
    }

    private class UiFakeTagAdmin : TagAdmin {
        val items =
            mutableListOf(TagItem(name = "work", color = "blue", icon = null, notes = 1L, journals = 0L, tasks = 0L))

        override suspend fun tagList(): TagAdminResult<List<TagItem>> = TagAdminResult.Success(items.toList())

        override suspend fun renameTag(old: String, new: String): TagAdminResult<UInt> {
            items.replaceAll { if (it.name == old) it.copy(name = new) else it }
            return TagAdminResult.Success(1u)
        }

        override suspend fun mergeTag(source: String, target: String): TagAdminResult<UInt> = TagAdminResult.Success(1u)

        override suspend fun deleteTag(tag: String): TagAdminResult<UInt> = TagAdminResult.Success(1u)

        override suspend fun setTagColor(tag: String, color: String): TagAdminResult<Unit> =
            TagAdminResult.Success(Unit)

        override suspend fun setTagIcon(tag: String, icon: String?): TagAdminResult<Unit> = TagAdminResult.Success(Unit)
    }

    @After
    fun tearDown() {
        scope?.cancel()
        scope = null
    }

    @Test
    fun showsEmptyAndUnreadablePhasesAndRecoversOnRetry() {
        val reader = UiFakeReader(failList = IllegalStateException("disk"))
        val store =
            NotesBrowseStore(
                reader = reader,
                writer = UiFakeWriter(reader),
                mapping = ::testMapping,
                scope = testScope()
            )
        compose.setContent {
            MemryTheme {
                NotesRootScreen(
                    store = store,
                    onOpenNote = {},
                    onOpenFolder = {},
                    onOpenTag = {},
                    onOpenTagList = {},
                    onOpenBookmarkList = {},
                    onOpenJournalDay = {},
                    onOpenTask = {}
                )
            }
        }

        compose.waitForIdle()
        compose.onNodeWithTag("notes.unreadable").assertIsDisplayed()

        // Retry with empty vault shows Empty state.
        reader.failList = null
        compose.onNodeWithTag("notes.retry").performClick()
        compose.waitForIdle()
        compose.onNodeWithTag("notes.empty").assertIsDisplayed()
    }

    @Test
    fun expandsFolderAndOpensDetailedRowWithLinkedPreview() {
        val reader = sampleReaderWithDetails()
        val store =
            NotesBrowseStore(
                reader = reader,
                writer = UiFakeWriter(reader),
                mapping = ::testMapping,
                scope = testScope()
            )
        val openedNotes = ArrayList<String>()
        val openedFolders = ArrayList<String>()

        compose.setContent {
            MemryTheme {
                NotesRootScreen(
                    store = store,
                    onOpenNote = { openedNotes.add(it) },
                    onOpenFolder = { openedFolders.add(it) },
                    onOpenTag = {},
                    onOpenTagList = {},
                    onOpenBookmarkList = {},
                    onOpenJournalDay = {},
                    onOpenTask = {}
                )
            }
        }

        compose.waitForIdle()
        compose.onNodeWithTag("folder.row.work").assertIsDisplayed().performClick()
        compose.waitForIdle()
        compose.onNodeWithTag("folder.open.work").assertIsDisplayed().performClick()
        assertEquals(listOf("work"), openedFolders)
        compose.onNodeWithTag("note.row.n-folder").assertIsDisplayed()

        compose.onNodeWithTag("notes.viewMenu").performClick()
        compose.onNodeWithTag("notes.rowStyle.detailed").performClick()
        compose.waitForIdle()

        compose.onNodeWithTag("note.row.n-root").assertIsDisplayed().performClick()
        assertEquals(listOf("n-root"), openedNotes)
    }

    @Test
    fun handlesRenameWriteFailureBlankFolderAndSwipeDeleteConfirmation() {
        val reader = sampleReaderWithDetails()
        val writer = UiFakeWriter(reader)
        val store = NotesBrowseStore(reader = reader, writer = writer, mapping = ::testMapping, scope = testScope())

        compose.setContent {
            MemryTheme {
                NotesRootScreen(
                    store = store,
                    onOpenNote = {},
                    onOpenFolder = {},
                    onOpenTag = {},
                    onOpenTagList = {},
                    onOpenBookmarkList = {},
                    onOpenJournalDay = {},
                    onOpenTask = {}
                )
            }
        }

        compose.waitForIdle()
        compose.onNodeWithTag("note.row.n-root").performTouchInput { longClick() }
        compose.waitForIdle()
        compose.onNodeWithTag("notes.action.rename").performClick()
        compose.onNodeWithTag("notes.rename.field").performTextClearance()
        compose.onNodeWithTag("notes.rename.field").performTextInput("Kickoff v2")
        compose.onNodeWithTag("notes.rename.save").performClick()
        compose.waitForIdle()
        compose.onNodeWithText("Kickoff v2").assertIsDisplayed()

        writer.failRename = IllegalStateException("disk full")
        compose.onNodeWithTag("note.row.n-root").performTouchInput { longClick() }
        compose.waitForIdle()
        compose.onNodeWithTag("notes.action.rename").performClick()
        compose.onNodeWithTag("notes.rename.save").performClick()
        compose.waitForIdle()
        compose.onNodeWithTag("notes.writeFailure.ok").assertIsDisplayed().performClick()
        compose.waitForIdle()
        writer.failRename = null

        compose.onNodeWithTag("notes.moreMenu").performClick()
        compose.onNodeWithTag("notes.create.folder").performClick()
        compose.onNodeWithTag("notes.newFolder.field").performTextInput("   ")
        compose.onNodeWithTag("notes.newFolder.create").performClick()
        compose.waitForIdle()
        assertTrue(writer.createdFolders.isEmpty())

        compose.onNodeWithTag("note.row.n-root").performTouchInput { swipeLeft() }
        compose.waitForIdle()
        compose.onNodeWithTag("notes.delete.keep").performClick()
        compose.waitForIdle()
        assertTrue(writer.deletedIds.isEmpty())

        compose.onNodeWithTag("note.row.n-root").performTouchInput { swipeLeft() }
        compose.waitForIdle()
        compose.onNodeWithTag("notes.delete.confirm").performClick()
        compose.waitForIdle()
        assertEquals(listOf("n-root"), writer.deletedIds)
        assertTrue(compose.onAllNodesWithTag("note.row.n-root").fetchSemanticsNodes().isEmpty())
    }

    private fun sampleReaderWithDetails(): UiFakeReader = UiFakeReader(
        folders = listOf(FolderSummary("work", null, "Work", "icon:Folder01Icon", "teal")),
        notes =
            listOf(
                NoteSummary(
                    "n-folder",
                    "Sprint",
                    "work",
                    "icon:Home01Icon",
                    "coral",
                    1_700_000_000_000L,
                    1_700_000_000_000L,
                    emptyList()
                ),
                NoteSummary(
                    "n-root",
                    "Kickoff",
                    null,
                    "\uD83D\uDE80",
                    "blue",
                    1_700_000_000_000L,
                    1_700_000_000_000L,
                    emptyList()
                )
            ),
        details =
            listOf(
                NoteListDetail(
                    noteId = "n-root",
                    tags = listOf("launch", "android", "hidden-third"),
                    preview =
                        listOf(
                            InlineRun(text = "See ", marks = emptyList(), target = null, markAttrs = emptyMap()),
                            InlineRun(
                                text = "spec",
                                marks = listOf("link"),
                                target = "https://memrynote.com",
                                markAttrs = emptyMap()
                            ),
                            InlineRun(
                                text = " and [[Plan]]",
                                marks = emptyList(),
                                target = null,
                                markAttrs = emptyMap()
                            )
                        )
                )
            )
    )

    @Test
    fun taggedNotesScreenRenameUpdatesTitle() {
        val reader =
            UiFakeReader(
                notes = listOf(NoteSummary("n1", "Tagged Note", null, null, null, 1_000L, 1_000L, emptyList())),
                tags = listOf(TagSummary("work", 1u, "blue"))
            )
        val browse =
            NotesBrowseStore(
                reader = reader,
                writer = UiFakeWriter(reader),
                mapping = ::testMapping,
                scope = testScope()
            )
        val tagStore =
            TaggedNotesStore(
                initialTag = "work",
                reader = reader,
                browse = browse,
                tagAdmin = UiFakeTagAdmin(),
                mapping = ::testMapping,
                scope = testScope()
            )
        var renamedTag: String? = null

        compose.setContent {
            MemryTheme {
                TaggedNotesScreen(
                    store = tagStore,
                    browse = browse,
                    onBack = {},
                    onOpenNote = {},
                    onTagRenamedOrMerged = { renamedTag = it }
                )
            }
        }

        compose.waitForIdle()
        compose.onNodeWithTag("tag.title").assertIsDisplayed().assertTextEquals("#work")
        compose.onNodeWithTag("tag.actionsMenu").performClick()
        compose.onNodeWithTag("tag.action.rename").performClick()
        compose.onNodeWithTag("tag.rename.field").performTextClearance()
        compose.onNodeWithTag("tag.rename.field").performTextInput("engineering")
        compose.onNodeWithTag("tag.rename.confirm").performClick()
        compose.waitForIdle()

        assertEquals("engineering", renamedTag)
        compose.onNodeWithTag("tag.title").assertIsDisplayed().assertTextEquals("#engineering")
    }
}
