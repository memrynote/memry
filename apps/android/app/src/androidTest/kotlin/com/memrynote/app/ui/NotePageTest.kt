package com.memrynote.app.ui

import androidx.activity.ComponentActivity
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.assertTextContains
import androidx.compose.ui.test.assertTextEquals
import androidx.compose.ui.test.click
import androidx.compose.ui.test.getUnclippedBoundsInRoot
import androidx.compose.ui.test.junit4.v2.createAndroidComposeRule
import androidx.compose.ui.test.onAllNodesWithTag
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performTextClearance
import androidx.compose.ui.test.performTextInput
import androidx.compose.ui.test.performTouchInput
import androidx.test.ext.junit.runners.AndroidJUnit4
import com.memrynote.app.app.LaunchSnapshot
import com.memrynote.app.app.LocalLaunchSnapshot
import com.memrynote.app.app.ScrollAnchor
import com.memrynote.app.core.CoreExecutor
import com.memrynote.app.core.DevicePrefs
import com.memrynote.app.core.ErrorMapping
import com.memrynote.app.core.ErrorStrings
import com.memrynote.app.core.Log
import com.memrynote.app.design.MemryTheme
import com.memrynote.app.features.notes.CoreNotesReader
import com.memrynote.app.features.notes.NoteRoute
import com.memrynote.app.features.notes.NotesReading
import com.memrynote.app.features.notes.NotesWriting
import com.memrynote.app.features.notes.page.NotePageActions
import com.memrynote.app.features.notes.page.NotePageScreen
import com.memrynote.app.features.notes.page.NotePageSlots
import com.memrynote.app.features.notes.page.NotePageStore
import com.memrynote.app.features.notes.page.SearchFindRequests
import com.memrynote.app.features.sync.VaultFilling
import com.memrynote.app.features.sync.VaultSignals
import com.memrynote.app.seams.StoragePaths
import com.memrynote.app.testing.MemorySecureStore
import com.memrynote.app.testing.ScratchDir
import com.memrynote.app.testing.ScratchVault
import com.memrynote.core.AttachmentFetchSummary
import com.memrynote.core.AttachmentRedriveSummary
import com.memrynote.core.Block
import com.memrynote.core.BlockAttachment
import com.memrynote.core.BlockEdit
import com.memrynote.core.BlockProp
import com.memrynote.core.BodyDrainSummary
import com.memrynote.core.BodyFetchSummary
import com.memrynote.core.CachedAttachment
import com.memrynote.core.FirstSyncSummary
import com.memrynote.core.FolderSummary
import com.memrynote.core.InboxAttachmentSyncSummary
import com.memrynote.core.InboxFileAttachment
import com.memrynote.core.InlineRun
import com.memrynote.core.NoteBody
import com.memrynote.core.NoteDetail
import com.memrynote.core.NoteFile
import com.memrynote.core.NoteLinkTarget
import com.memrynote.core.NoteSummary
import com.memrynote.core.Reachable
import com.memrynote.core.SyncPassSummary
import com.memrynote.core.SyncProgress
import com.memrynote.core.Vault
import java.io.File
import kotlin.math.abs
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.runBlocking
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith

@RunWith(AndroidJUnit4::class)
class NotePageTest {
    @get:Rule
    val compose = createAndroidComposeRule<ComponentActivity>()

    @get:Rule
    val scratch = ScratchDir()

    private var scope: CoroutineScope? = null

    private fun testScope(): CoroutineScope =
        CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate).also { scope = it }

    private fun testMapping(): ErrorMapping = ErrorMapping(
        strings = ErrorStrings { id, _ -> "Error $id" },
        log = Log.capturing { _, _ -> }
    )

    @After
    fun tearDown() {
        scope?.cancel()
        scope = null
    }

    private fun setPage(
        store: NotePageStore,
        actions: NotePageActions,
        snapshot: LaunchSnapshot? = null,
        onBack: () -> Unit = {},
        onOpenNote: (NoteRoute) -> Unit = {}
    ) {
        compose.setContent {
            MemryTheme {
                CompositionLocalProvider(LocalLaunchSnapshot provides snapshot) {
                    NotePageScreen(
                        store = store,
                        actions = actions,
                        slots = NotePageSlots(),
                        searchFindRequests = SearchFindRequests(),
                        syncPasses = MutableStateFlow(0),
                        firstSyncLanded = MutableStateFlow(0),
                        bodyLanded = null,
                        attachmentLanded = null,
                        onBack = onBack,
                        onOpenNote = onOpenNote
                    )
                }
            }
        }
    }

    private fun testSnapshot(scope: CoroutineScope, key: String, anchor: ScrollAnchor): LaunchSnapshot {
        val dir = File(scratch.root, "prefs-$key").apply { mkdirs() }
        val prefs = DevicePrefs.create(StoragePaths(dir), scope)
        runBlocking { prefs.loaded.await() }
        return LaunchSnapshot(prefs, secureStoreLog = Log.capturing { _, _ -> }).apply {
            vaultOpened("v1")
            setScroll(key, anchor)
        }
    }

    @Test
    fun rendersLoadingUnreadableRetryAndReadyStates() {
        val gate = CompletableDeferred<Unit>()
        var fail: Throwable? = IllegalStateException("disk")
        val reader =
            PageFakeReader(
                detailFn = {
                    gate.await()
                    fail?.let { throw it }
                    sampleDetail(title = "Recovered")
                },
                blocksFn = { listOf(para("b1", "Body line")) }
            )
        val s = testScope()
        val store = NotePageStore(NoteRoute("n1"), reader = reader, mapping = ::testMapping, scope = s)
        val actions = NotePageActions("n1", writer = null, mapping = ::testMapping, scope = s)
        setPage(store, actions)

        compose.onNodeWithTag("note.loading").assertIsDisplayed()
        gate.complete(Unit)
        compose.waitForIdle()
        compose.onNodeWithTag("note.unreadable").assertIsDisplayed()

        fail = null
        compose.onNodeWithTag("note.retry").performClick()
        compose.waitForIdle()
        compose.onNodeWithTag("note.title").assertTextContains("Recovered")
        compose.onNodeWithText("Body line").assertIsDisplayed()
    }

    @Test
    fun rendersMissingStateForDeletedNote() {
        val s = testScope()
        val reader = PageFakeReader(detailFn = { null })
        val store = NotePageStore(NoteRoute("gone"), reader = reader, mapping = ::testMapping, scope = s)
        val actions = NotePageActions("gone", writer = null, mapping = ::testMapping, scope = s)
        setPage(store, actions)
        compose.waitForIdle()
        compose.onNodeWithTag("note.missing").assertIsDisplayed()
    }

    @Test
    fun downloadTurnsNotPulledIntoBlocksAndToggleHidesShowsChildren() {
        var present = false
        var failFirst = true
        val blocks =
            listOf(
                Block(
                    id = "tog1",
                    kind = "toggleListItem",
                    depth = 0u,
                    props = listOf(BlockProp("open", "false")),
                    inline = listOf(
                        InlineRun(text = "Section", marks = emptyList(), target = null, markAttrs = emptyMap())
                    )
                ),
                para("child1", "Hidden inside toggle", depth = 1u)
            )
        val reader =
            PageFakeReader(
                detailFn = { sampleDetail(title = "Notes", present = present) },
                blocksFn = { if (present) blocks else emptyList() }
            )
        val filler =
            object : PageStubFiller() {
                override suspend fun fetchNoteBody(noteId: String): BodyFetchSummary {
                    if (failFirst) {
                        failFirst = false
                        throw IllegalStateException("transient network error")
                    }
                    present = true
                    return BodyFetchSummary(updates = 1u, baselines = 1u, stopped = false)
                }
            }
        val s = testScope()
        val store = NotePageStore(NoteRoute("n1"), reader = reader, filler = filler, mapping = ::testMapping, scope = s)
        setPage(store, NotePageActions("n1", writer = null, mapping = ::testMapping, scope = s))

        compose.waitForIdle()
        compose.onNodeWithTag("note.notPulled").assertIsDisplayed()
        compose.onNodeWithTag("note.retryFetchBody").performClick()
        compose.waitForIdle()

        compose.onNodeWithText("Section").assertIsDisplayed()
        assertTrue(compose.onAllNodesWithTag("note.block.child1").fetchSemanticsNodes().isEmpty())
        compose.onNodeWithTag("note.toggle.tog1").performClick()
        compose.waitForIdle()
        compose.onNodeWithText("Hidden inside toggle").assertIsDisplayed()
    }

    @Test
    fun findStepsMatchesRenameUpdatesTitleAndDeleteConfirmsAndPops() {
        var currentTitle = "Original Title"
        val popped = ArrayList<Boolean>()
        val reader =
            PageFakeReader(
                detailFn = { sampleDetail(title = currentTitle, present = true) },
                blocksFn = {
                    listOf(para("b0", "First alpha line")) +
                        List(30) { idx -> para("pad-$idx", "Filler paragraph $idx") } +
                        listOf(para("b31", "Second alpha line at bottom"))
                }
            )
        val writer = PageFakeWriter(onRename = { currentTitle = it }, onDelete = {})
        val s = testScope()
        val store = NotePageStore(NoteRoute("n1"), reader = reader, mapping = ::testMapping, scope = s)
        val actions =
            NotePageActions(
                noteId = "n1",
                writer = writer,
                onVaultChanged = { store.launchAction { reload() } },
                mapping = ::testMapping,
                scope = s
            )
        setPage(store, actions, onBack = { popped.add(true) })
        compose.waitForIdle()

        compose.onNodeWithTag("note.moreButton").performClick()
        compose.onNodeWithTag("note.menu.find").performClick()
        compose.onNodeWithTag("note.find.field").performTextInput("alpha")
        compose.waitForIdle()
        compose.onNodeWithTag("note.find.counter").assertTextContains("1 of 2")
        compose.onNodeWithTag("note.find.next").performClick()
        compose.waitForIdle()
        compose.onNodeWithTag("note.find.counter").assertTextContains("2 of 2")
        compose.onNodeWithTag("note.find.previous").performClick()
        compose.waitForIdle()
        compose.onNodeWithTag("note.find.counter").assertTextContains("1 of 2")
        compose.onNodeWithTag("find.close").performClick()
        compose.waitForIdle()
        assertTrue(compose.onAllNodesWithTag("note.findBar").fetchSemanticsNodes().isEmpty())

        compose.onNodeWithTag("note.moreButton").performClick()
        compose.onNodeWithTag("note.menu.rename").performClick()
        compose.onNodeWithTag("note.rename.field").assertTextContains("Original Title")
        compose.onNodeWithTag("note.rename.field").performTextClearance()
        compose.onNodeWithTag("note.rename.field").performTextInput("Updated Title")
        compose.onNodeWithTag("note.rename.confirm").performClick()
        compose.waitForIdle()
        compose.onNodeWithTag("note.title").assertTextContains("Updated Title")

        compose.onNodeWithTag("note.moreButton").performClick()
        compose.onNodeWithTag("note.menu.delete").performClick()
        compose.onNodeWithTag("note.delete.confirm").performClick()
        compose.waitForIdle()
        assertEquals(listOf(true), popped)
    }

    @Test
    fun deferredImageShowsWaitingNoticeAndNotBrokenError() {
        val deferredAttachment =
            CachedAttachment(
                attachmentId = "att-img",
                manifest = """{"size":100}""",
                noteRefs = listOf("n1"),
                remoteSize = 100L,
                localPath = null,
                downloadedAt = null,
                unmeteredOnly = true,
                pinned = false,
                filename = "photo.png",
                mimeType = "image/png"
            )
        val imageReader =
            PageFakeReader(
                detailFn = { sampleDetail(title = "Photos", present = true) },
                blocksFn = { listOf(Block("img1", "image", 0u, listOf(BlockProp("url", "photo.png")), emptyList())) },
                attachmentFn = { BlockAttachment.Bound(deferredAttachment) }
            )
        val s = testScope()
        val store = NotePageStore(NoteRoute("n1"), reader = imageReader, mapping = ::testMapping, scope = s)
        setPage(store, NotePageActions("n1", writer = null, mapping = ::testMapping, scope = s))
        compose.waitForIdle()
        compose.onNodeWithText("Not downloaded yet").assertIsDisplayed()
    }

    @Test
    fun coldRestoredBinaryFileNoteRendersFileCardDirectly() {
        val fileReader =
            PageFakeReader(
                detailFn = { sampleDetail(title = "Spec PDF", present = false) },
                fileFn = { NoteFile("pdf", "application/pdf", "att-pdf", null) }
            )
        val s = testScope()
        val store = NotePageStore(NoteRoute("n-pdf"), reader = fileReader, mapping = ::testMapping, scope = s)
        setPage(store, NotePageActions("n-pdf", writer = null, mapping = ::testMapping, scope = s))
        compose.waitForIdle()
        compose.onNodeWithTag("note.file").assertIsDisplayed()
    }

    @Test
    fun wikiLinkPushesRouteAndBrokenLinkShowsDialog() {
        val opened = ArrayList<NoteRoute>()
        val reader =
            PageFakeReader(
                detailFn = { sampleDetail(title = "Links", present = true) },
                blocksFn = {
                    listOf(
                        Block(
                            "w1",
                            "paragraph",
                            0u,
                            emptyList(),
                            listOf(
                                InlineRun(
                                    text = "Target Note",
                                    marks = listOf("wikiLink"),
                                    target = "Target Note",
                                    markAttrs = emptyMap()
                                )
                            )
                        ),
                        Block(
                            "w2",
                            "paragraph",
                            0u,
                            emptyList(),
                            listOf(
                                InlineRun(
                                    text = "Ghost Note",
                                    marks = listOf("wikiLink"),
                                    target = "Ghost Note",
                                    markAttrs = emptyMap()
                                )
                            )
                        )
                    )
                },
                wikiFn = { target -> if (target == "Target Note") NoteLinkTarget("n-target", "Intro") else null }
            )
        val s = testScope()
        val store = NotePageStore(NoteRoute("n1"), reader = reader, mapping = ::testMapping, scope = s)
        setPage(store, NotePageActions("n1", writer = null, mapping = ::testMapping, scope = s), onOpenNote = {
            opened.add(it)
        })
        compose.waitForIdle()

        compose.onNodeWithText("Target Note").performTouchInput { click(Offset(x = 24f, y = centerY)) }
        compose.waitForIdle()
        assertEquals(listOf(NoteRoute("n-target", "Intro")), opened)

        compose.onNodeWithText("Ghost Note").performTouchInput { click(Offset(x = 24f, y = centerY)) }
        compose.waitForIdle()
        compose.onNodeWithTag("note.brokenLink.ok").assertIsDisplayed().performClick()
        compose.waitForIdle()
        assertTrue(compose.onAllNodesWithTag("note.brokenLink.ok").fetchSemanticsNodes().isEmpty())
    }

    @Test
    fun coldLaunchScrollRestorePreservesIndexZeroOffsetAcrossLoading() {
        val gate = CompletableDeferred<Unit>()
        val s = testScope()
        val saved = ScrollAnchor(index = 0, offset = 120)
        val snapshot = testSnapshot(s, "note.n-idx0", saved)
        val reader =
            PageFakeReader(
                detailFn = {
                    gate.await()
                    sampleDetail(
                        title = "Tall Header Note With Saved Offset That Wraps Across Multiple Lines",
                        present = true
                    )
                },
                blocksFn = {
                    List(35) { idx -> para("b$idx", "Line $idx with enough text to scroll smoothly past top") }
                }
            )
        val store = NotePageStore(NoteRoute("n-idx0"), reader = reader, mapping = ::testMapping, scope = s)
        setPage(store, NotePageActions("n-idx0", writer = null, mapping = ::testMapping, scope = s), snapshot)

        compose.onNodeWithTag("note.loading").assertIsDisplayed()
        compose.waitForIdle()
        assertEquals(saved, snapshot.scroll("note.n-idx0"))

        gate.complete(Unit)
        compose.waitUntil(timeoutMillis = 5_000) {
            compose.onAllNodesWithTag("note.title").fetchSemanticsNodes().isNotEmpty() &&
                compose.onNodeWithTag("note.title").getUnclippedBoundsInRoot().top <
                compose.onNodeWithTag("note.moreButton").getUnclippedBoundsInRoot().bottom
        }
        compose.waitForIdle()
        val restored = snapshot.scroll("note.n-idx0")
        assertEquals(0, restored?.index)
        assertTrue("expected offset near 120, got $restored", restored != null && abs(restored.offset - 120) <= 4)
    }

    @Test
    fun slowColdLaunchOverTwoSecondsStillRestoresSavedScrollAnchor() {
        val s = testScope()
        val saved = ScrollAnchor(index = 14, offset = 40)
        val snapshot = testSnapshot(s, "note.n-slow", saved)
        val reader =
            PageFakeReader(
                detailFn = {
                    delay(2_300L)
                    sampleDetail(title = "Slow Cold Load Note", present = true)
                },
                blocksFn = {
                    List(40) { idx -> para("s$idx", "Slow note paragraph $idx with body content") }
                }
            )
        val store = NotePageStore(NoteRoute("n-slow"), reader = reader, mapping = ::testMapping, scope = s)
        setPage(store, NotePageActions("n-slow", writer = null, mapping = ::testMapping, scope = s), snapshot)

        compose.onNodeWithTag("note.loading").assertIsDisplayed()
        assertEquals(saved, snapshot.scroll("note.n-slow"))

        compose.waitUntil(timeoutMillis = 8_000) {
            compose.onAllNodesWithTag("note.block.s14").fetchSemanticsNodes().isNotEmpty()
        }
        compose.waitForIdle()
        val restored = snapshot.scroll("note.n-slow")
        assertEquals(14, restored?.index)
        assertTrue("expected offset near 40, got $restored", restored != null && abs(restored.offset - 40) <= 4)
    }

    @Test
    fun pythonCodeKeepsLiteralXorWhileProseHidesItsAnchor() {
        Vault.open(ScratchVault.VAULT_ID, scratch.root.path).use { vault ->
            val code = "return bits ^mask"
            val writer = vault.notesWriter(MemorySecureStore.withDeviceSigningKey())
            val id = writer.create("Bit masks", null)
            assertTrue(writer.editBlock(id, BlockEdit.InsertBlock("codeBlock", null, code, "code")))
            assertTrue(writer.editBlock(id, BlockEdit.SetProp("code", "language", "python")))
            assertTrue(writer.editBlock(id, BlockEdit.InsertParagraph("code", "Explanation ^mask", "prose")))

            val s = testScope()
            val reader = CoreNotesReader(vault, CoreExecutor())
            val store = NotePageStore(NoteRoute(id), reader = reader, mapping = ::testMapping, scope = s)
            setPage(store, NotePageActions(id, writer = null, mapping = ::testMapping, scope = s))

            compose.waitUntil(timeoutMillis = 5_000) {
                compose.onAllNodesWithTag("note.block.prose").fetchSemanticsNodes().isNotEmpty()
            }
            compose.onNodeWithText("Explanation").assertIsDisplayed()
            compose.onNodeWithText("return bits", substring = true).assertIsDisplayed().assertTextEquals(code)
        }
    }

    @Test
    fun memryViewKeepsPlaceholderAndUnreadablePortalExplainsWhy() {
        val s = testScope()
        val reader =
            PageFakeReader(
                detailFn = { sampleDetail(title = "Fences", present = true) },
                blocksFn = {
                    listOf(
                        Block(
                            "v1",
                            "codeBlock",
                            0u,
                            listOf(BlockProp("language", "memry-view")),
                            listOf(
                                InlineRun(
                                    text = """{"type":"table"}""",
                                    marks = emptyList(),
                                    target = null,
                                    markAttrs = emptyMap()
                                )
                            )
                        ),
                        Block(
                            "p1",
                            "codeBlock",
                            0u,
                            listOf(BlockProp("language", "memry-portal")),
                            listOf(
                                InlineRun(
                                    text = """{"noteId":"x"}""",
                                    marks = emptyList(),
                                    target = null,
                                    markAttrs = emptyMap()
                                )
                            )
                        )
                    )
                }
            )
        val store = NotePageStore(NoteRoute("n-fence"), reader = reader, mapping = ::testMapping, scope = s)
        setPage(store, NotePageActions("n-fence", writer = null, mapping = ::testMapping, scope = s))
        compose.waitForIdle()
        compose.onNodeWithText("View").assertIsDisplayed()
        compose.onNodeWithText("This portal’s definition could not be read. It is kept as written.").assertIsDisplayed()
    }

    private fun sampleDetail(title: String, present: Boolean = true): NoteDetail = NoteDetail(
        summary = NoteSummary("n1", title, "Work", null, null, 1_700_000_000_000L, 1_700_000_000_000L, emptyList()),
        body = NoteBody(text = "", present = present)
    )

    private fun para(id: String, text: String, depth: UInt = 0u): Block = Block(
        id = id,
        kind = "paragraph",
        depth = depth,
        props = emptyList(),
        inline = listOf(InlineRun(text = text, marks = emptyList(), target = null, markAttrs = emptyMap()))
    )

    private class PageFakeReader(
        private val detailFn: suspend (String) -> NoteDetail?,
        private val blocksFn: suspend (String) -> List<Block> = { emptyList() },
        private val fileFn: suspend (String) -> NoteFile? = { null },
        private val attachmentFn: suspend (String) -> BlockAttachment = { BlockAttachment.Unknown },
        private val wikiFn: suspend (String) -> NoteLinkTarget? = { null }
    ) : NotesReading {
        override suspend fun folders(): List<FolderSummary> = emptyList()

        override suspend fun list(): List<NoteSummary> = emptyList()

        override suspend fun read(id: String): NoteDetail? = detailFn(id)

        override suspend fun blocks(id: String): List<Block> = blocksFn(id)

        override suspend fun file(id: String): NoteFile? = fileFn(id)

        override suspend fun attachmentForBlock(id: String, url: String): BlockAttachment = attachmentFn(url)

        override suspend fun resolveWikiTarget(target: String): NoteLinkTarget? = wikiFn(target)
    }

    @Suppress("TooManyFunctions")
    private class PageFakeWriter(private val onRename: (String) -> Unit, private val onDelete: () -> Unit) :
        NotesWriting {
        override suspend fun create(title: String, folderPath: String?): String = "c1"

        override suspend fun rename(id: String, title: String) = onRename(title)

        override suspend fun move(id: String, folderPath: String?) = Unit

        override suspend fun delete(id: String) = onDelete()

        override suspend fun createFromTemplate(templateId: String, title: String, folderPath: String?): String = "t1"

        override suspend fun createFolder(path: String) = Unit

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

    private open class PageStubFiller : VaultFilling {
        override val signals: VaultSignals = VaultSignals()

        override suspend fun isFirstSyncComplete(): Boolean = true

        override suspend fun firstSync(progress: (SyncProgress) -> Unit): FirstSyncSummary =
            FirstSyncSummary(0u, 0u, 0u, 0u, 0u, 0u, 0u, 0u, 0u, 0u, 0u, 0L, false)

        override suspend fun drainBodies(progress: (SyncProgress) -> Unit): BodyDrainSummary =
            BodyDrainSummary(0u, 0u, 0u, false)

        override suspend fun fetchNoteBody(noteId: String): BodyFetchSummary = BodyFetchSummary(0u, 0u, false)

        override suspend fun fetchAttachment(attachmentId: String, reachable: Reachable): AttachmentFetchSummary =
            AttachmentFetchSummary(false, false, 0uL, null)

        override suspend fun fetchNoteManifests(noteId: String): UInt = 0u

        override suspend fun detachAttachment(noteId: String, attachmentId: String) = Unit

        override suspend fun redriveAttachments(reachable: Reachable): AttachmentRedriveSummary =
            AttachmentRedriveSummary(0u, 0u, 0u, 0u)

        override suspend fun syncInboxAttachments(reachable: Reachable): InboxAttachmentSyncSummary =
            InboxAttachmentSyncSummary(0u, 0u, 0u, 0u, 0u)

        override suspend fun attachInboxFile(
            itemId: String,
            noteId: String,
            filename: String,
            mimeType: String
        ): InboxFileAttachment = InboxFileAttachment("a", filename)

        override suspend fun syncNow(): SyncPassSummary = SyncPassSummary(0u, 0u, 0u, 0u, 0u, 0u)

        override suspend fun pendingChanges(): UInt = 0u

        override fun realtime(onChanges: () -> Unit) = null
    }
}
