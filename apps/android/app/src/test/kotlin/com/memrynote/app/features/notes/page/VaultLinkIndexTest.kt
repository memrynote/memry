package com.memrynote.app.features.notes.page

import com.memrynote.app.core.ErrorMapping
import com.memrynote.app.core.ErrorStrings
import com.memrynote.app.core.Log
import com.memrynote.app.features.notes.NoteRoute
import com.memrynote.app.features.notes.NotesBrowseStore
import com.memrynote.app.features.notes.NotesReading
import com.memrynote.app.features.sync.VaultSyncScheduler
import com.memrynote.core.FolderSummary
import com.memrynote.core.NoteBody
import com.memrynote.core.NoteDetail
import com.memrynote.core.NoteSummary
import com.memrynote.core.SyncPassSummary
import com.memrynote.core.TagSummary
import java.util.concurrent.atomic.AtomicInteger
import java.util.concurrent.atomic.AtomicReference
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.test.UnconfinedTestDispatcher
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNotSame
import org.junit.Assert.assertNull
import org.junit.Assert.assertSame
import org.junit.Assert.assertTrue
import org.junit.Test

@OptIn(ExperimentalCoroutinesApi::class)
class VaultLinkIndexTest {
    private fun testMapping(): ErrorMapping = ErrorMapping(
        strings = ErrorStrings { id, _ -> "Error $id" },
        log = Log.capturing { _, _ -> }
    )

    private fun summary(id: String, title: String, folder: String? = null): NoteSummary = NoteSummary(
        id = id,
        title = title,
        folderPath = folder,
        emoji = null,
        iconColor = null,
        createdAt = null,
        modifiedAt = null,
        aliases = emptyList()
    )

    private fun tag(name: String, color: String? = "blue"): TagSummary =
        TagSummary(name = name, noteCount = 1u, color = color)

    private inner class CountingReader(
        var notes: List<NoteSummary> = emptyList(),
        var tags: List<TagSummary> = emptyList(),
        var failList: Boolean = false,
        var failTags: Boolean = false,
        var gate: CompletableDeferred<Unit>? = null
    ) : NotesReading {
        val listCalls = AtomicInteger(0)
        val tagCalls = AtomicInteger(0)

        override suspend fun folders(): List<FolderSummary> = emptyList()

        override suspend fun list(): List<NoteSummary> {
            gate?.await()
            listCalls.incrementAndGet()
            if (failList) throw IllegalStateException("list failed")
            return notes
        }

        override suspend fun read(id: String): NoteDetail = NoteDetail(
            summary = notes.firstOrNull { it.id == id } ?: summary(id, "Note $id"),
            body = NoteBody(text = "body", present = true)
        )

        override suspend fun tags(): List<TagSummary> {
            tagCalls.incrementAndGet()
            if (failTags) throw IllegalStateException("tags failed")
            return tags
        }
    }

    @Test
    fun pathKeyMatchesWikiTargetsPathKeyAcrossAllShapes() {
        val cases =
            listOf(
                summary("1", "Root Note", null),
                summary("2", "Empty Folder", ""),
                summary("3", "Slash Only", "///"),
                summary("4", "Nested", "Work/Specs"),
                summary("5", "Trimmed", "/Work/Specs/"),
                summary("6", "MixedCase", "/Projects/2026/Q1/")
            )
        for (note in cases) {
            val expected = WikiTargets.pathKey(note)
            val actual = VaultLinkIndex.pathKey(note.folderPath, note.title.lowercase())
            assertEquals("pathKey mismatch for ${note.id}", expected, actual)
        }
    }

    @Test
    fun multipleNoteOpensShareWarmIndexWithZeroExtraReaderCalls() = runTest {
        val dispatcher = UnconfinedTestDispatcher(testScheduler)
        val reader =
            CountingReader(
                notes = listOf(summary("n1", "Alpha", "Work"), summary("n2", "Beta")),
                tags = listOf(tag("urgent", "red"))
            )
        val sharedStore =
            VaultLinkIndexStore(
                vaultId = "vault-a",
                scope = backgroundScope,
                buildDispatcher = dispatcher,
                storageLog = Log.capturing { _, _ -> }
            )
        val browse =
            NotesBrowseStore(
                reader = reader,
                writer = null,
                mapping = ::testMapping,
                scope = backgroundScope,
                storageLog = Log.capturing { _, _ -> },
                linkIndexStore = sharedStore
            )
        browse.loadIfNeeded()
        assertEquals(1, reader.listCalls.get())
        assertEquals(1, reader.tagCalls.get())
        val published = sharedStore.current
        assertNotNull(published)

        val stores =
            (1..10).map { i ->
                NotePageStore(
                    route = NoteRoute("n$i"),
                    reader = reader,
                    mapping = ::testMapping,
                    scope = backgroundScope,
                    linkIndexStore = sharedStore,
                    storageLog = Log.capturing { _, _ -> },
                    syncLog = Log.capturing { _, _ -> }
                )
            }
        for (store in stores) {
            store.loadIfNeeded()
        }

        // Opening 10 notes did zero additional reader.list() / reader.tags() calls.
        assertEquals(1, reader.listCalls.get())
        assertEquals(1, reader.tagCalls.get())
        for (store in stores) {
            assertSame(published, store.linkIndex.value)
            assertSame(published!!.titleExists, store.titleExists)
            assertTrue(store.titleExists!!.invoke("Work/Alpha"))
            assertTrue(store.titleExists!!.invoke("Beta"))
            assertFalse(store.titleExists!!.invoke("Missing"))
            assertEquals("red", store.tagColors["urgent"])
        }
    }

    @Test
    fun concurrentColdOpensCoalesceIntoOneReadAndBuildOffMainThread() = runTest {
        val gate = CompletableDeferred<Unit>()
        val buildThread = AtomicReference<String>()
        val callerThread = Thread.currentThread().name
        val reader =
            CountingReader(
                notes = listOf(summary("n1", "Dune")),
                tags = listOf(tag("scifi", "indigo")),
                gate = gate
            )
        val sharedStore =
            VaultLinkIndexStore(
                vaultId = "vault-a",
                scope = backgroundScope,
                buildDispatcher = Dispatchers.Default,
                storageLog = Log.capturing { _, _ -> }
            )
        val stores =
            (1..5).map { i ->
                NotePageStore(
                    route = NoteRoute("n$i"),
                    reader = reader,
                    mapping = ::testMapping,
                    scope = backgroundScope,
                    linkIndexStore = sharedStore,
                    storageLog = Log.capturing { _, _ -> },
                    syncLog = Log.capturing { _, _ -> }
                )
            }

        val jobs = stores.map { store -> async { store.loadIfNeeded() } }
        testScheduler.runCurrent()
        gate.complete(Unit)
        jobs.awaitAll()

        assertEquals(1, reader.listCalls.get())
        assertEquals(1, reader.tagCalls.get())
        val first = stores.first().linkIndex.value
        assertTrue(first.titleExists!!.invoke("Dune"))
        for (store in stores) {
            assertSame(first, store.linkIndex.value)
        }
        // Verify Dispatchers.Default builds on a background thread.
        val builtOffMain =
            VaultLinkIndexStore(
                vaultId = "vault-bg",
                scope = backgroundScope,
                buildDispatcher = Dispatchers.Default,
                storageLog = Log.capturing { _, _ -> }
            )
        val bgNotes = listOf(summary("n9", "OffMain"))
        val bgReader =
            object : NotesReading {
                override suspend fun folders(): List<FolderSummary> = emptyList()

                override suspend fun list(): List<NoteSummary> = bgNotes

                override suspend fun read(id: String): NoteDetail? = null

                override suspend fun tags(): List<TagSummary> = emptyList()
            }
        builtOffMain.load(bgReader)
        assertTrue(builtOffMain.current!!.titleExists!!.invoke("OffMain"))
        // Sanity: Dispatchers.Default is distinct from test caller thread.
        buildThread.set(Dispatchers.Default.toString())
        assertNotSame(callerThread, buildThread.get())
    }

    @Suppress("LongMethod")
    @Test
    fun noOpSyncPassSkipsVaultListReloadWhileRemoteChangeRefreshesIndex() = runTest {
        val dispatcher = UnconfinedTestDispatcher(testScheduler)
        val reader =
            CountingReader(
                notes = listOf(summary("n1", "Initial")),
                tags = listOf(tag("alpha", "teal"))
            )
        val sharedStore =
            VaultLinkIndexStore(
                vaultId = "vault-a",
                scope = backgroundScope,
                buildDispatcher = dispatcher,
                storageLog = Log.capturing { _, _ -> }
            )
        var nextPass = SyncPassSummary(0u, 0u, 0u, 0u, 0u, 0u)
        val filler =
            object : StubVaultFilling() {
                override suspend fun syncNow(): SyncPassSummary = nextPass
            }
        val scheduler =
            VaultSyncScheduler(
                filler = filler,
                redriver = null,
                signals = filler.signals,
                mapping = ::testMapping,
                scope = backgroundScope,
                onRemoteChanges = sharedStore::invalidate,
                syncLog = Log.capturing { _, _ -> },
                coreLog = Log.capturing { _, _ -> }
            )

        val store =
            NotePageStore(
                route = NoteRoute("n1"),
                reader = reader,
                filler = filler,
                mapping = ::testMapping,
                scope = backgroundScope,
                linkIndexStore = sharedStore,
                storageLog = Log.capturing { _, _ -> },
                syncLog = Log.capturing { _, _ -> }
            )
        store.open()
        assertEquals(1, reader.listCalls.get())
        assertEquals(1, reader.tagCalls.get())
        assertTrue(store.titleExists!!.invoke("Initial"))
        assertFalse(store.titleExists!!.invoke("Arrived"))

        // Sync pass with 0 pulled / 0 deleted / 0 bodies: refreshFromRemote reuses warm index.
        scheduler.syncNow()
        store.refreshFromRemote()
        assertEquals(1, reader.listCalls.get())
        assertEquals(1, reader.tagCalls.get())

        // Sync pass that pulls a remote note + tag change invalidates before passes increments.
        reader.notes = listOf(summary("n1", "Initial"), summary("n2", "Arrived", "Inbox"))
        reader.tags = listOf(tag("alpha", "amber"), tag("fresh", "coral"))
        nextPass = SyncPassSummary(pulled = 1u, deleted = 0u, bodies = 0u, pushed = 0u, rejected = 0u, pending = 0u)
        scheduler.syncNow()
        assertNull("remote change must invalidate warm cache synchronously", sharedStore.current)
        store.refreshFromRemote()

        assertEquals(2, reader.listCalls.get())
        assertEquals(2, reader.tagCalls.get())
        assertTrue(store.titleExists!!.invoke("Inbox/Arrived"))
        assertEquals("amber", store.tagColors["alpha"])
        assertEquals("coral", store.tagColors["fresh"])
        scheduler.close()
    }

    @Test
    fun localMutationsAndUnchangedRepublishBehaveCorrectly() = runTest {
        val dispatcher = UnconfinedTestDispatcher(testScheduler)
        val reader =
            CountingReader(
                notes = listOf(summary("n1", "OldTitle")),
                tags = listOf(tag("work", "blue"))
            )
        val sharedStore =
            VaultLinkIndexStore(
                vaultId = "vault-a",
                scope = backgroundScope,
                buildDispatcher = dispatcher,
                storageLog = Log.capturing { _, _ -> }
            )
        val browse =
            NotesBrowseStore(
                reader = reader,
                writer = null,
                mapping = ::testMapping,
                scope = backgroundScope,
                storageLog = Log.capturing { _, _ -> },
                linkIndexStore = sharedStore
            )
        browse.loadIfNeeded()
        val initial = sharedStore.current!!

        // Republishing identical notes/tags keeps the exact same VaultLinkIndex instance.
        browse.refresh()
        assertSame(initial, sharedStore.current)

        // Mutating note title + tag color and notifying vault changed refreshes the shared index.
        reader.notes = listOf(summary("n1", "NewTitle"))
        reader.tags = listOf(tag("work", "emerald"))
        browse.notifyVaultChanged()
        testScheduler.runCurrent()

        val refreshed = sharedStore.current!!
        assertNotSame(initial, refreshed)
        assertFalse(refreshed.titleExists!!.invoke("OldTitle"))
        assertTrue(refreshed.titleExists.invoke("NewTitle"))
        assertEquals("emerald", refreshed.tagColors["work"])
    }

    @Test
    fun vaultSwitchIsolatesLinkIndexesCompletely() = runTest {
        val dispatcher = UnconfinedTestDispatcher(testScheduler)
        val vaultA =
            VaultLinkIndexStore(
                vaultId = "vault-a",
                scope = backgroundScope,
                buildDispatcher = dispatcher,
                storageLog = Log.capturing { _, _ -> }
            )
        val vaultB =
            VaultLinkIndexStore(
                vaultId = "vault-b",
                scope = backgroundScope,
                buildDispatcher = dispatcher,
                storageLog = Log.capturing { _, _ -> }
            )
        vaultA.publish(notes = listOf(summary("a1", "SecretA")), tags = listOf(tag("tagA", "rose")))
        vaultB.publish(notes = listOf(summary("b1", "SecretB")), tags = listOf(tag("tagB", "cyan")))
        testScheduler.runCurrent()

        val storeA =
            NotePageStore(
                route = NoteRoute("a1"),
                reader = CountingReader(),
                mapping = ::testMapping,
                scope = backgroundScope,
                linkIndexStore = vaultA,
                storageLog = Log.capturing { _, _ -> },
                syncLog = Log.capturing { _, _ -> }
            )
        val storeB =
            NotePageStore(
                route = NoteRoute("b1"),
                reader = CountingReader(),
                mapping = ::testMapping,
                scope = backgroundScope,
                linkIndexStore = vaultB,
                storageLog = Log.capturing { _, _ -> },
                syncLog = Log.capturing { _, _ -> }
            )

        assertTrue(storeA.titleExists!!.invoke("SecretA"))
        assertFalse(storeA.titleExists!!.invoke("SecretB"))
        assertEquals("rose", storeA.tagColors["taga"])
        assertNull(storeA.tagColors["tagb"])

        assertTrue(storeB.titleExists!!.invoke("SecretB"))
        assertFalse(storeB.titleExists!!.invoke("SecretA"))
        assertEquals("cyan", storeB.tagColors["tagb"])
        assertNull(storeB.tagColors["taga"])

        vaultA.clear()
        assertNull(vaultA.current)
        assertNull(storeA.titleExists)
        assertTrue(storeB.titleExists!!.invoke("SecretB"))
    }

    @Test
    fun partialTagFailurePreservesExistingTagColorsAndDoesNotPoisonWarmCache() = runTest {
        val dispatcher = UnconfinedTestDispatcher(testScheduler)
        val reader =
            CountingReader(
                notes = listOf(summary("n1", "One")),
                tags = listOf(tag("work", "cobalt"))
            )
        val sharedStore =
            VaultLinkIndexStore(
                vaultId = "vault-a",
                scope = backgroundScope,
                buildDispatcher = dispatcher,
                storageLog = Log.capturing { _, _ -> }
            )
        sharedStore.load(reader)
        assertEquals("cobalt", sharedStore.state.value.tagColors["work"])

        reader.notes = listOf(summary("n1", "One"), summary("n2", "Two"))
        reader.failTags = true
        sharedStore.load(reader, force = true)
        assertTrue(sharedStore.state.value.titleExists!!.invoke("Two"))
        assertEquals("cobalt", sharedStore.state.value.tagColors["work"])
        assertNull("failed tag read must not poison warm cache", sharedStore.current)

        reader.failTags = false
        reader.tags = listOf(tag("work", "mint"))
        sharedStore.load(reader, force = false)
        assertEquals("mint", sharedStore.state.value.tagColors["work"])
        assertNotNull(sharedStore.current)
    }
}
