package com.memrynote.app.device.notes

import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import com.memrynote.app.core.CoreExecutor
import com.memrynote.app.core.ErrorMapping
import com.memrynote.app.core.ErrorStrings
import com.memrynote.app.core.Log
import com.memrynote.app.design.HugeIconCatalog
import com.memrynote.app.features.notes.CoreNotesReader
import com.memrynote.app.features.notes.CoreNotesWriter
import com.memrynote.app.features.notes.CoreTagAdmin
import com.memrynote.app.features.notes.TagAdminResult
import com.memrynote.app.testing.ScratchVault
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith

@RunWith(AndroidJUnit4::class)
class CoreNotesWiringDeviceTest {
    @get:Rule
    val scratch = ScratchVault()

    private fun testMapping(): ErrorMapping = ErrorMapping(
        strings = ErrorStrings { id, _ -> "res:$id" },
        log = Log.capturing { _, _ -> }
    )

    @Test
    fun coreNotesReaderWriterAndTagAdminRoundTripOnRealVault() = runTest {
        val executor = CoreExecutor()
        val reader = CoreNotesReader(vault = scratch.vault, executor = executor)
        val writer = CoreNotesWriter(vault = scratch.vault, store = scratch.secureStore, executor = executor)
        var tagSyncCount = 0
        val tagAdmin =
            CoreTagAdmin(
                vault = scratch.vault,
                store = scratch.secureStore,
                executor = executor,
                requestSync = { tagSyncCount += 1 },
                mapping = ::testMapping
            )

        // Create folder and note inside it.
        writer.createFolder("projects")
        writer.setFolderIcon("projects", icon = "icon:Folder01Icon", iconColor = "teal")
        val noteId = writer.create(title = "Launch Plan", folderPath = "projects")
        writer.setIcon(noteId, icon = "icon:Home01Icon", iconColor = "coral")
        writer.setTags(noteId, listOf("release", "android"))

        val folders = reader.folders()
        val projectsFolder = folders.firstOrNull { it.path == "projects" }
        assertNotNull("Expected projects folder", projectsFolder)
        assertEquals("icon:Folder01Icon", projectsFolder?.icon)
        assertEquals("teal", projectsFolder?.iconColor)

        val notes = reader.list()
        val created = notes.firstOrNull { it.id == noteId }
        assertNotNull("Expected created note in list()", created)
        assertEquals("Launch Plan", created?.title)
        assertEquals("projects", created?.folderPath)
        assertEquals("icon:Home01Icon", created?.emoji)
        assertEquals("coral", created?.iconColor)

        val details = reader.listDetails()
        val detail = details.firstOrNull { it.noteId == noteId }
        assertNotNull("Expected NoteListDetail for created note", detail)
        assertTrue(detail!!.tags.containsAll(listOf("release", "android")))

        // Rename and move note to root.
        writer.rename(noteId, "Updated Launch Plan")
        writer.move(noteId, null)
        val moved = reader.list().first { it.id == noteId }
        assertEquals("Updated Launch Plan", moved.title)
        assertEquals(null, moved.folderPath)

        // Tag admin round trip triggers sync.
        val tagList = tagAdmin.tagList()
        assertTrue(tagList is TagAdminResult.Success)
        val renameResult = tagAdmin.renameTag(old = "release", new = "ship")
        assertTrue(renameResult is TagAdminResult.Success)
        assertTrue(tagSyncCount >= 1)
        val taggedAfter = reader.notesTagged("ship")
        assertEquals(listOf(noteId), taggedAfter.map { it.id })

        // Delete note and folder cleanly.
        writer.delete(noteId)
        writer.deleteFolder("projects")
        assertFalse(reader.list().any { it.id == noteId })
        assertFalse(reader.folders().any { it.path == "projects" })
    }

    @Test
    fun hugeIconCatalogCompilesAndroidPathsAcrossChunkBoundaries() {
        val context = InstrumentationRegistry.getInstrumentation().targetContext
        HugeIconCatalog.clearCache()
        val allNames = HugeIconCatalog.allNames(context)
        assertEquals(5779, allNames.size)

        // Sample icons from first, middle, and last chunks through real Android PathParser.
        val samples = listOf(allNames.first(), "Home01Icon", allNames[allNames.size / 2], allNames.last())
        for (name in samples) {
            val compiled = HugeIconCatalog.compiledPrimitives(name, context)
            assertNotNull("Expected compiled primitives for $name", compiled)
            assertTrue("Expected non-empty primitives for $name", compiled!!.isNotEmpty())
        }
    }
}
