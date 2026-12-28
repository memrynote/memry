package com.memrynote.app.features.notes.page

import com.memrynote.app.core.ErrorMapping
import com.memrynote.app.core.ErrorStrings
import com.memrynote.app.core.Log
import com.memrynote.app.features.notes.NoteBundleRead
import com.memrynote.app.features.notes.NoteRoute
import com.memrynote.app.features.notes.NotesReading
import com.memrynote.app.features.notes.blocks.AttachmentIntegrityCache
import com.memrynote.app.features.sync.AttachmentFetchState
import com.memrynote.app.features.sync.VaultFilling
import com.memrynote.app.features.sync.VaultSignals
import com.memrynote.core.AttachmentFetchSummary
import com.memrynote.core.AttachmentRedriveSummary
import com.memrynote.core.Block
import com.memrynote.core.BlockAttachment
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
import com.memrynote.core.NoteMetadata
import com.memrynote.core.NoteProperty
import com.memrynote.core.NoteReadBundle
import com.memrynote.core.NoteSummary
import com.memrynote.core.Reachable
import com.memrynote.core.SyncPassSummary
import com.memrynote.core.SyncProgress
import com.memrynote.core.TagSummary
import java.io.File
import java.time.ZoneOffset
import java.util.Locale
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder

class NoteReadTest {
    @get:Rule
    val tempFolder = TemporaryFolder()

    private fun testMapping(): ErrorMapping = ErrorMapping(
        strings = ErrorStrings { id, _ -> "Error $id" },
        log = Log.capturing { _, _ -> }
    )

    private fun summary(id: String = "n1", title: String = "A note", folder: String? = null) = NoteSummary(
        id = id,
        title = title,
        folderPath = folder,
        emoji = null,
        iconColor = null,
        createdAt = null,
        modifiedAt = null,
        aliases = emptyList()
    )

    private fun detail(id: String = "n1", title: String = "A note", text: String = "", present: Boolean = true) =
        NoteDetail(summary = summary(id, title), body = NoteBody(text = text, present = present))

    private open class FakeReader(
        var detailAnswer: () -> NoteDetail? = { null },
        var bundleAnswer: (() -> NoteBundleRead)? = null,
        var blocksAnswer: () -> List<Block>? = { emptyList() },
        var metadataAnswer: () -> NoteMetadata? = { null },
        var fileAnswer: () -> NoteFile? = { null },
        var notesAnswer: () -> List<NoteSummary> = { emptyList() },
        var tagsAnswer: () -> List<TagSummary> = { emptyList() },
        var wikiAnswer: (String) -> NoteLinkTarget? = { null },
        var attachmentAnswer: (String, String) -> BlockAttachment = { _, _ -> BlockAttachment.Unknown }
    ) : NotesReading {
        var readCount = 0

        override suspend fun folders(): List<FolderSummary> = emptyList()

        override suspend fun list(): List<NoteSummary> = notesAnswer()

        override suspend fun read(id: String): NoteDetail? {
            readCount += 1
            return detailAnswer()
        }

        override suspend fun openBundle(id: String): NoteBundleRead =
            bundleAnswer?.invoke() ?: NoteBundleRead.Unsupported

        override suspend fun blocks(id: String): List<Block>? = blocksAnswer()

        override suspend fun metadata(id: String): NoteMetadata? = metadataAnswer()

        override suspend fun file(id: String): NoteFile? = fileAnswer()

        override suspend fun tags(): List<TagSummary> = tagsAnswer()

        override suspend fun resolveWikiTarget(target: String): NoteLinkTarget? = wikiAnswer(target)

        override suspend fun attachmentForBlock(id: String, url: String): BlockAttachment = attachmentAnswer(id, url)
    }

    @Test
    fun distinguishesMissingUnreadableNotPulledEmptyAndText() = runTest {
        val missingStore =
            NotePageStore(
                route = NoteRoute("missing"),
                reader = FakeReader(detailAnswer = { null }),
                mapping = ::testMapping,
                scope = backgroundScope,
                storageLog = Log.capturing { _, _ -> },
                syncLog = Log.capturing { _, _ -> }
            )
        missingStore.loadIfNeeded()
        assertEquals(NotePhase.Missing, missingStore.phase.value)
        assertNull(missingStore.preview)

        val unreadableStore =
            NotePageStore(
                route = NoteRoute("broken"),
                reader = FakeReader(detailAnswer = { throw IllegalStateException("corrupt") }),
                mapping = ::testMapping,
                scope = backgroundScope,
                storageLog = Log.capturing { _, _ -> },
                syncLog = Log.capturing { _, _ -> }
            )
        unreadableStore.loadIfNeeded()
        assertTrue(unreadableStore.phase.value is NotePhase.Unreadable)

        val notPulledStore =
            NotePageStore(
                route = NoteRoute("old"),
                reader = FakeReader(detailAnswer = { detail(id = "old", text = "", present = false) }),
                mapping = ::testMapping,
                scope = backgroundScope,
                storageLog = Log.capturing { _, _ -> },
                syncLog = Log.capturing { _, _ -> }
            )
        notPulledStore.loadIfNeeded()
        assertEquals(NoteBodyPreview.NotPulled, notPulledStore.preview)

        val emptyStore =
            NotePageStore(
                route = NoteRoute("empty"),
                reader = FakeReader(detailAnswer = { detail(id = "empty", text = "", present = true) }),
                mapping = ::testMapping,
                scope = backgroundScope,
                storageLog = Log.capturing { _, _ -> },
                syncLog = Log.capturing { _, _ -> }
            )
        emptyStore.loadIfNeeded()
        assertEquals(NoteBodyPreview.Empty, emptyStore.preview)

        val textStore =
            NotePageStore(
                route = NoteRoute("text"),
                reader = FakeReader(detailAnswer = {
                    detail(id = "text", text = "# Heading\n**bold**", present = true)
                }),
                mapping = ::testMapping,
                scope = backgroundScope,
                storageLog = Log.capturing { _, _ -> },
                syncLog = Log.capturing { _, _ -> }
            )
        textStore.loadIfNeeded()
        assertEquals(NoteBodyPreview.Text("# Heading\n**bold**"), textStore.preview)
    }

    @Test
    fun loadIfNeededLoadsOnceAndReloadKeepsReadyQuietly() = runTest {
        val seenPhases = ArrayList<NotePhase>()
        lateinit var store: NotePageStore
        val reader =
            FakeReader(
                detailAnswer = {
                    seenPhases.add(store.phase.value)
                    detail(id = "n1", text = "hello", present = true)
                }
            )
        store =
            NotePageStore(
                route = NoteRoute("n1"),
                reader = reader,
                mapping = ::testMapping,
                scope = backgroundScope,
                storageLog = Log.capturing { _, _ -> },
                syncLog = Log.capturing { _, _ -> }
            )

        store.loadIfNeeded()
        store.loadIfNeeded()
        assertEquals(1, reader.readCount)

        store.reload()
        assertEquals(2, reader.readCount)
        assertEquals(NotePhase.Loading, seenPhases[0])
        assertTrue("reload on a Ready screen must not drop to Loading", seenPhases[1] is NotePhase.Ready)
    }

    @Test
    fun cancellationNeverTurnsIntoUnreadableAndAllowsRetry() = runTest {
        var shouldCancel = true
        val reader =
            FakeReader(
                detailAnswer = {
                    if (shouldCancel) throw CancellationException("left screen")
                    detail(id = "n1", text = "arrived", present = true)
                }
            )
        val store =
            NotePageStore(
                route = NoteRoute("n1"),
                reader = reader,
                mapping = ::testMapping,
                scope = backgroundScope,
                storageLog = Log.capturing { _, _ -> },
                syncLog = Log.capturing { _, _ -> }
            )

        val threw =
            try {
                store.loadIfNeeded()
                false
            } catch (_: CancellationException) {
                true
            }
        assertTrue(threw)
        assertEquals(NotePhase.Loading, store.phase.value)

        shouldCancel = false
        store.loadIfNeeded()
        assertTrue(store.phase.value is NotePhase.Ready)
    }

    @Test
    fun failedBlockWalkFallsBackToTextPreviewAndFailedMetadataStaysNull() = runTest {
        val reader =
            FakeReader(
                detailAnswer = { detail(id = "n1", text = "fallback text", present = true) },
                blocksAnswer = { throw IllegalStateException("bad crdt") },
                metadataAnswer = { throw IllegalStateException("bad meta") }
            )
        val store =
            NotePageStore(
                route = NoteRoute("n1"),
                reader = reader,
                mapping = ::testMapping,
                scope = backgroundScope,
                storageLog = Log.capturing { _, _ -> },
                syncLog = Log.capturing { _, _ -> }
            )
        store.loadIfNeeded()

        assertTrue(store.phase.value is NotePhase.Ready)
        assertTrue(store.blocks.value.isEmpty())
        assertTrue(store.blocksWalked.value)
        assertTrue(store.showsPreview(NoteBodyPreview.Text("fallback text")))
        assertNull(store.metadata.value)
    }

    @Test
    fun openBundlePopulatesWholePageInOneRead() = runTest {
        val block = Block(id = "b1", kind = "paragraph", depth = 0u, props = emptyList(), inline = emptyList())
        val bundle =
            NoteReadBundle(
                detail = detail(id = "n1", text = "hi", present = true),
                file = null,
                blocks = listOf(block),
                tables = emptyMap(),
                comments = emptyList(),
                metadata = NoteMetadata(
                    tags = listOf("work"),
                    properties = emptyList(),
                    aliases = emptyList(),
                    icon = "\uD83D\uDE80",
                    iconColor = null,
                    coverJson = """{"ref":"wash:sage"}""",
                    tagFields = emptyList()
                ),
                attachments = emptyMap(),
                taskCards = emptyMap()
            )
        val reader = FakeReader(bundleAnswer = { NoteBundleRead.Loaded(bundle) })
        val store =
            NotePageStore(
                route = NoteRoute("n1"),
                reader = reader,
                mapping = ::testMapping,
                scope = backgroundScope,
                storageLog = Log.capturing { _, _ -> },
                syncLog = Log.capturing { _, _ -> }
            )
        store.loadIfNeeded()

        assertEquals(0, reader.readCount)
        assertEquals(listOf(block), store.blocks.value)
        assertTrue(store.hasCover)
        assertTrue(store.blocksRead.value)
    }

    @Test
    fun attachmentUrlsCollectBlocksAndInlineTableImagesOnly() {
        val blocks =
            listOf(
                Block(
                    id = "1",
                    kind = "image",
                    depth = 0u,
                    props = listOf(BlockProp("url", "attachments/n1/a.png")),
                    inline = emptyList()
                ),
                Block(
                    id = "2",
                    kind = "bookmark",
                    depth = 0u,
                    props = listOf(BlockProp("url", "https://example.com")),
                    inline = emptyList()
                ),
                Block(
                    id = "3",
                    kind = "tableParagraph",
                    depth = 2u,
                    props = emptyList(),
                    inline =
                        listOf(
                            InlineRun(
                                text = "",
                                marks = listOf("inlineImage"),
                                target = null,
                                markAttrs = mapOf("inlineImage.src" to "attachments/n1/cell.jpg")
                            )
                        )
                ),
                Block(
                    id = "4",
                    kind = "image",
                    depth = 0u,
                    props = listOf(BlockProp("url", "attachments/n1/a.png")),
                    inline = emptyList()
                )
            )
        assertEquals(listOf("attachments/n1/a.png", "attachments/n1/cell.jpg"), NotePageReads.attachmentUrls(blocks))
    }

    @Test
    fun wikiDestinationResolvesNoteHeadingAndJournalDayAndTitleExists() = runTest {
        val reader =
            FakeReader(
                detailAnswer = { detail(id = "n1", text = "ok", present = true) },
                notesAnswer = {
                    listOf(
                        summary(id = "n2", title = "Plan", folder = "Work"),
                        summary(id = "n3", title = "Dune", folder = null)
                    )
                },
                wikiAnswer = { target ->
                    when (target) {
                        "Dune#Spice" -> NoteLinkTarget(id = "n3", heading = "Spice")
                        "j2026-06-15" -> NoteLinkTarget(id = "j2026-06-15", heading = null)
                        else -> null
                    }
                }
            )
        val store =
            NotePageStore(
                route = NoteRoute("n1"),
                reader = reader,
                mapping = ::testMapping,
                scope = backgroundScope,
                storageLog = Log.capturing { _, _ -> },
                syncLog = Log.capturing { _, _ -> }
            )
        assertNull(store.titleExists)

        store.loadIfNeeded()
        val exists = store.titleExists
        assertNotNull(exists)
        assertTrue(exists!!.invoke("Dune"))
        assertTrue(exists.invoke("Work/Plan#Goals"))
        assertTrue(exists.invoke("2026-06-15"))
        assertFalse(exists.invoke("Nowhere"))

        assertEquals(
            WikiDestination.Note(NoteRoute(id = "n3", heading = "Spice")),
            store.wikiDestination("Dune#Spice")
        )
        assertEquals(WikiDestination.JournalDay("2026-06-15"), store.wikiDestination("j2026-06-15"))
        assertEquals(WikiDestination.JournalDay("2026-06-16"), store.wikiDestination("2026-06-16"))
        assertNull(store.wikiDestination("DoesNotExist"))
    }

    @Test
    fun propertyDisplayHeaderDatesAndTextPreviewLimit() {
        fun prop(json: String) =
            NoteProperty(name = "p", valueJson = json, typeName = null, optionsJson = null, color = null)
        assertEquals(NotePropertyValue.EMPTY_DASH, NotePropertyValue.display(prop("null")))
        assertEquals(NotePropertyValue.EMPTY_DASH, NotePropertyValue.display(prop("[]")))
        assertEquals("hello", NotePropertyValue.display(prop("\"hello\"")))
        assertEquals("Yes", NotePropertyValue.display(prop("true")))
        assertEquals("No", NotePropertyValue.display(prop("false")))
        assertEquals("42", NotePropertyValue.display(prop("42")))
        assertEquals("a, b", NotePropertyValue.display(prop("""["a","b"]""")))
        assertEquals("""{"x":1}""", NotePropertyValue.display(prop("""{"x":1}""")))

        val line =
            NoteHeaderDates.metadataLine(
                createdAt = 1_700_000_000_000L,
                modifiedAt = null,
                createdFormat = { "Created $it" },
                editedFormat = { "Edited $it" },
                zoneId = ZoneOffset.UTC,
                locale = Locale.US
            )
        assertNotNull(line)
        assertTrue(line!!.startsWith("Created "))
        assertFalse(line.contains("Edited"))
        assertNull(NoteHeaderDates.metadataLine(null, null, { it }, { it }))

        val longText = "a".repeat(NoteTextPreviewLimits.LIMIT + 500)
        assertEquals(NoteTextPreviewLimits.LIMIT, NoteTextPreviewLimits.shown(longText).length)
    }

    @Test
    fun waitingAttachmentsNameManifestsAndTreatDeferredAsNotFailed() = runTest {
        val imagesDir = tempFolder.newFolder("images")
        var named = false
        var deferredMode = true
        val attachment = sampleWaitingAttachment()
        val block = Block("img1", "image", 0u, listOf(BlockProp("url", "pic.png")), emptyList())
        val reader =
            FakeReader(
                detailAnswer = { detail(id = "n1", text = "x", present = true) },
                blocksAnswer = { listOf(block) },
                attachmentAnswer = { _, _ -> if (named) BlockAttachment.Bound(attachment) else BlockAttachment.Unknown }
            )
        val filler =
            object : StubVaultFilling() {
                var manifestCalls = 0
                var lastReachable: Reachable? = null

                override suspend fun fetchNoteManifests(noteId: String): UInt {
                    manifestCalls += 1
                    named = true
                    return 1u
                }

                override suspend fun fetchAttachment(
                    attachmentId: String,
                    reachable: Reachable
                ): AttachmentFetchSummary {
                    lastReachable = reachable
                    return if (deferredMode) {
                        AttachmentFetchSummary(false, true, 0uL, null)
                    } else {
                        File(imagesDir, "att-1.bin").writeBytes(byteArrayOf(1, 2, 3, 4))
                        AttachmentFetchSummary(true, false, 4uL, "att-1.bin")
                    }
                }
            }
        val store =
            NotePageStore(
                route = NoteRoute("n1"),
                reader = reader,
                filler = filler,
                reachability = { Reachable.CELLULAR },
                imagesDir = imagesDir,
                integrityCache = AttachmentIntegrityCache(),
                mapping = ::testMapping,
                scope = backgroundScope,
                storageLog = Log.capturing { _, _ -> },
                syncLog = Log.capturing { _, _ -> }
            )
        store.loadIfNeeded()
        assertEquals(BlockAttachment.Unknown, store.attachments.value["pic.png"])

        // Opening is explicit: cellular maps to WIFI; deferred fetch leaves no error state.
        store.fetchWaitingAttachments()
        assertEquals(1, filler.manifestCalls)
        assertEquals(Reachable.WIFI, filler.lastReachable)
        assertNull("deferred image must not enter Failed state", store.attachmentFetches.value["att-1"])
        assertTrue(store.attachments.value["pic.png"] is BlockAttachment.Bound)

        deferredMode = false
        val beforeGeneration = store.attachmentReloadGeneration.value
        store.fetchWaitingAttachments()
        assertTrue(store.attachmentReloadGeneration.value > beforeGeneration)
        assertFalse(store.attachmentFetches.value["att-1"] is AttachmentFetchState.Failed)
    }

    private fun sampleWaitingAttachment() = CachedAttachment(
        attachmentId = "att-1",
        manifest = """{"size":4}""",
        noteRefs = listOf("n1"),
        remoteSize = 4L,
        localPath = null,
        downloadedAt = null,
        unmeteredOnly = true,
        pinned = false,
        filename = "pic.png",
        mimeType = "image/png"
    )

    @Test
    fun binaryFileNoteFetchesOnOpenAndRefetchesWhenPeerReplacesFile() = runTest {
        val imagesDir = tempFolder.newFolder("bin-images")
        var currentFileId = "file-v1"
        val fetched = ArrayList<String>()
        val reader =
            FakeReader(
                detailAnswer = { detail(id = "n-bin", text = "", present = false) },
                fileAnswer = {
                    NoteFile(
                        fileType = "pdf",
                        mimeType = "application/pdf",
                        attachmentId = currentFileId,
                        attachment = null
                    )
                }
            )
        val filler =
            object : StubVaultFilling() {
                override suspend fun fetchAttachment(
                    attachmentId: String,
                    reachable: Reachable
                ): AttachmentFetchSummary {
                    fetched.add(attachmentId)
                    return AttachmentFetchSummary(
                        downloaded = true,
                        deferred = false,
                        bytes = 10uL,
                        localPath = "$attachmentId.pdf"
                    )
                }
            }
        val store =
            NotePageStore(
                route = NoteRoute("n-bin"),
                reader = reader,
                filler = filler,
                reachability = { Reachable.CELLULAR },
                imagesDir = imagesDir,
                integrityCache = AttachmentIntegrityCache(),
                mapping = ::testMapping,
                scope = backgroundScope,
                storageLog = Log.capturing { _, _ -> },
                syncLog = Log.capturing { _, _ -> }
            )
        store.open()
        store.refreshFromRemote()
        assertEquals(listOf("file-v1"), fetched)

        // Peer replaces the binary note's file on the next sync pass.
        currentFileId = "file-v2"
        store.refreshFromRemote()
        assertEquals(listOf("file-v1", "file-v2"), fetched)
    }

    private fun cachedImage(id: String, name: String, localPath: String?) = CachedAttachment(
        attachmentId = id,
        manifest = """{"size":4}""",
        noteRefs = listOf("n1"),
        remoteSize = 4L,
        localPath = localPath,
        downloadedAt = if (localPath != null) 1L else null,
        unmeteredOnly = false,
        pinned = false,
        filename = name,
        mimeType = "image/png"
    )

    private fun boundLocalPath(store: NotePageStore, url: String): String? =
        (store.attachments.value[url] as? BlockAttachment.Bound)?.attachment?.localPath

    private fun twoImageReader(firstPath: () -> String?, secondPath: () -> String?): FakeReader = FakeReader(
        detailAnswer = { detail(id = "n1", text = "two images", present = true) },
        blocksAnswer = {
            listOf(
                Block("i1", "image", 0u, listOf(BlockProp("url", "first.png")), emptyList()),
                Block("i2", "image", 0u, listOf(BlockProp("url", "second.png")), emptyList())
            )
        },
        attachmentAnswer = { _, url ->
            when (url) {
                "first.png" -> BlockAttachment.Bound(cachedImage("att-1", "first.png", firstPath()))
                "second.png" -> BlockAttachment.Bound(cachedImage("att-2", "second.png", secondPath()))
                else -> BlockAttachment.Unknown
            }
        }
    )

    @Test
    fun cancellingMidBatchStillRebindsLandedAttachmentAndClearsDownloading() = runTest {
        val imagesDir = tempFolder.newFolder("mid-cancel-images")
        var firstLocalPath: String? = null
        var secondLocalPath: String? = null
        val secondStarted = CompletableDeferred<Unit>()
        val secondGate = CompletableDeferred<Unit>()
        val fetched = ArrayList<String>()

        val reader = twoImageReader({ firstLocalPath }, { secondLocalPath })
        val filler =
            object : StubVaultFilling() {
                override suspend fun fetchAttachment(
                    attachmentId: String,
                    reachable: Reachable
                ): AttachmentFetchSummary {
                    fetched.add(attachmentId)
                    if (attachmentId == "att-1") {
                        File(imagesDir, "first.png").writeBytes(byteArrayOf(1, 2, 3, 4))
                        firstLocalPath = "first.png"
                        return AttachmentFetchSummary(true, false, 4uL, "first.png")
                    }
                    secondStarted.complete(Unit)
                    secondGate.await()
                    File(imagesDir, "second.png").writeBytes(byteArrayOf(5, 6, 7, 8))
                    secondLocalPath = "second.png"
                    return AttachmentFetchSummary(true, false, 4uL, "second.png")
                }
            }

        var landedSignals = 0
        val signalCollector = backgroundScope.launch { filler.signals.attachmentLanded.collect { landedSignals += 1 } }
        val store =
            NotePageStore(
                route = NoteRoute("n1"),
                reader = reader,
                filler = filler,
                reachability = { Reachable.WIFI },
                imagesDir = imagesDir,
                integrityCache = AttachmentIntegrityCache(),
                mapping = ::testMapping,
                scope = backgroundScope,
                storageLog = Log.capturing { _, _ -> },
                syncLog = Log.capturing { _, _ -> }
            )
        store.loadIfNeeded()
        val beforeGen = store.attachmentReloadGeneration.value

        val callerJob = launch { store.fetchWaitingAttachments() }
        secondStarted.await()
        assertEquals(AttachmentFetchState.Downloading, store.attachmentFetches.value["att-1"])
        assertEquals(AttachmentFetchState.Downloading, store.attachmentFetches.value["att-2"])

        callerJob.cancel()
        callerJob.join()
        testScheduler.runCurrent()

        assertTrue("attachmentLanded must still emit on cancel", landedSignals >= 1)
        assertTrue("reload generation must advance after rebind", store.attachmentReloadGeneration.value > beforeGen)
        assertNull("landed att-1 must not stay Downloading", store.attachmentFetches.value["att-1"])
        assertNull("cancelled att-2 must not stay Downloading", store.attachmentFetches.value["att-2"])
        assertEquals("first.png", boundLocalPath(store, "first.png"))

        secondGate.complete(Unit)
        fetched.clear()
        store.fetchWaitingAttachments()
        assertEquals(listOf("att-2"), fetched)
        assertEquals("second.png", boundLocalPath(store, "second.png"))
        assertNull(store.attachmentFetches.value["att-2"])
        signalCollector.cancel()
    }
}

internal open class StubVaultFilling : VaultFilling {
    override val signals: VaultSignals = VaultSignals()

    override suspend fun isFirstSyncComplete(): Boolean = true

    override suspend fun firstSync(progress: (SyncProgress) -> Unit): FirstSyncSummary =
        com.memrynote.app.features.sync.emptyFirstSyncSummary()

    override suspend fun drainBodies(progress: (SyncProgress) -> Unit): BodyDrainSummary =
        com.memrynote.app.features.sync.emptyDrainSummary()

    override suspend fun fetchNoteBody(noteId: String): BodyFetchSummary =
        BodyFetchSummary(updates = 0u, baselines = 0u, stopped = false)

    override suspend fun fetchAttachment(attachmentId: String, reachable: Reachable): AttachmentFetchSummary =
        AttachmentFetchSummary(downloaded = false, deferred = false, bytes = 0uL, localPath = null)

    override suspend fun fetchNoteManifests(noteId: String): UInt = 0u

    override suspend fun detachAttachment(noteId: String, attachmentId: String) = Unit

    override suspend fun redriveAttachments(reachable: Reachable): AttachmentRedriveSummary =
        AttachmentRedriveSummary(downloaded = 0u, deferred = 0u, failed = 0u, remaining = 0u)

    override suspend fun syncInboxAttachments(reachable: Reachable): InboxAttachmentSyncSummary =
        InboxAttachmentSyncSummary(uploaded = 0u, downloaded = 0u, deferred = 0u, failed = 0u, released = 0u)

    override suspend fun attachInboxFile(
        itemId: String,
        noteId: String,
        filename: String,
        mimeType: String
    ): InboxFileAttachment = throw UnsupportedOperationException()

    override suspend fun syncNow(): SyncPassSummary = com.memrynote.app.features.sync.emptySyncPassSummary()

    override suspend fun pendingChanges(): UInt = 0u

    override fun realtime(onChanges: () -> Unit) = null
}
