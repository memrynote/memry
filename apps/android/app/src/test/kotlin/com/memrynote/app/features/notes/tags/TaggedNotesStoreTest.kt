package com.memrynote.app.features.notes.tags

import com.memrynote.app.core.Log
import com.memrynote.app.core.text.NameOrder
import com.memrynote.app.features.notes.FakeNotesReader
import com.memrynote.app.features.notes.FakeNotesWriter
import com.memrynote.app.features.notes.FakeTagAdmin
import com.memrynote.app.features.notes.NotesBrowseStore
import com.memrynote.app.features.notes.notesTestErrorMapping
import com.memrynote.app.features.notes.sampleNote
import com.memrynote.core.TagItem
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertTrue
import org.junit.Test

@OptIn(ExperimentalCoroutinesApi::class)
class TaggedNotesStoreTest {
    @Test
    fun loadsTaggedNotesRenamesStylesMergesAndDeletes() = runTest {
        val reader =
            FakeNotesReader(
                notes = listOf(sampleNote("n1", "Design Doc")),
                notesByTag = hashMapOf("design" to listOf(sampleNote("n1", "Design Doc")))
            )
        val writer = FakeNotesWriter()
        val admin =
            FakeTagAdmin(
                items = mutableListOf(
                    TagItem(
                        name = "design",
                        color = "blue",
                        icon = "icon:Pen01Icon",
                        notes = 1L,
                        journals = 0L,
                        tasks = 0L
                    )
                )
            )
        val browse =
            NotesBrowseStore(
                reader = reader,
                writer = writer,
                mapping = { notesTestErrorMapping() },
                scope = this,
                nameComparator = NameOrder.naturalJvm,
                storageLog = Log.capturing { _, _ -> }
            )
        browse.loadIfNeeded()
        val store =
            TaggedNotesStore(
                initialTag = "design",
                reader = reader,
                browse = browse,
                tagAdmin = admin,
                mapping = { notesTestErrorMapping() },
                scope = this,
                storageLog = Log.capturing { _, _ -> }
            )

        store.loadIfNeeded()
        val ready = store.phase.value as TaggedNotesPhase.Ready
        assertEquals(listOf("n1"), ready.notes.map { it.id })
        assertEquals(1, store.itemCount())

        // Styling preserves untouched desktop icon when icon == item.icon and only writes color.
        val item = store.currentItem()!!
        store.styleTag(item = item, color = "coral", icon = "icon:Pen01Icon")
        assertEquals(listOf("color:design=coral"), admin.calls)

        // Rename updates active tag and notifies callback.
        var renamedTo: String? = null
        store.renameTag("product") { renamedTo = it }
        assertEquals("product", renamedTo)
        assertEquals("product", store.tag.value)

        // Merge updates active tag to target and notifies callback.
        var mergedTo: String? = null
        store.mergeTag(source = "product", target = "work") { mergedTo = it }
        assertEquals("work", mergedTo)
        assertEquals("work", store.tag.value)

        // Delete invokes callback when tag admin succeeds.
        var deleted = false
        store.deleteTag { deleted = true }
        assertTrue(deleted)
    }

    @Test
    fun createNoteWithTagStillOpensNoteAndRequestsSyncWhenSetTagsFails() = runTest {
        var syncCalls = 0
        val reader = FakeNotesReader()
        val writer =
            FakeNotesWriter(
                nextCreatedId = "new-7",
                failOnSetTags = IllegalStateException("tag attach failed")
            )
        val browse =
            NotesBrowseStore(
                reader = reader,
                writer = writer,
                requestSyncProvider = { syncCalls += 1 },
                mapping = { notesTestErrorMapping() },
                scope = this,
                nameComparator = NameOrder.naturalJvm,
                storageLog = Log.capturing { _, _ -> }
            )
        val store =
            TaggedNotesStore(
                initialTag = "urgent",
                reader = reader,
                browse = browse,
                tagAdmin = FakeTagAdmin(),
                mapping = { notesTestErrorMapping() },
                scope = this,
                storageLog = Log.capturing { _, _ -> }
            )

        var openedId: String? = null
        store.createNoteWithTag { openedId = it }
        assertEquals("new-7", openedId)
        assertNotNull(store.failure.value)
        assertTrue("Sync must be requested even if tagging fails", syncCalls >= 1)
    }
}
