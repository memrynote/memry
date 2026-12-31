package com.memrynote.app.features.notes

import androidx.test.ext.junit.runners.AndroidJUnit4
import com.memrynote.app.core.CoreExecutor
import com.memrynote.app.editor.metadata.CoreNoteMetadataWriter
import com.memrynote.app.testing.ScratchVault
import com.memrynote.core.PropertyWriteException
import com.memrynote.core.StorageException
import kotlinx.coroutines.test.runTest
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith

@RunWith(AndroidJUnit4::class)
class NoteMetadataCoreTest {
    @get:Rule
    val scratch = ScratchVault()

    @Test
    fun metadataRoundTripsWithoutRetypingOrChangingOtherFields() = runTest {
        val executor = CoreExecutor()
        val vault = scratch.vault
        val store = scratch.secureStore
        val id = CoreNotesWriter(vault, store, executor).create("Atlas", null)
        val writer = CoreNoteMetadataWriter(vault, store, executor, NotesTelemetry(null))
        val reader = CoreNotesReader(vault, executor)
        suspend fun read() = requireNotNull(reader.metadata(id))

        writer.setProperty(id, "Count", "3")
        writer.setProperty(id, "Name", "\"A\"")
        assertTrue(
            runCatching {
                writer.setProperty(id, "Count", "\"4\"")
            }.exceptionOrNull() is PropertyWriteException.Retyped
        )
        assertEquals("3", read().properties.single { it.name == "Count" }.valueJson)
        assertTrue(
            runCatching {
                writer.renameProperty(id, "Count", "Name")
            }.exceptionOrNull() is StorageException.Invalid
        )
        writer.clearProperty(id, "Count")
        writer.renameProperty(id, "Name", "Label")
        writer.reorderProperties(id, listOf("Label", "Count"))
        writer.setAliases(id, listOf(" One ", "Atlas", "one", "Two"))
        writer.setIcon(id, "icon:Home01Icon", "coral")
        writer.setTags(id, listOf("Travel"))
        writer.rename(id, "New Atlas")
        val saved = read()
        assertEquals(listOf("One", "Two"), saved.aliases)
        assertEquals(listOf("Travel"), saved.tags)
        assertEquals("icon:Home01Icon", saved.icon)
        assertEquals("coral", saved.iconColor)
        assertEquals(listOf("Label", "Count"), saved.properties.map { it.name })
        assertEquals("null", saved.properties.last().valueJson)
        assertEquals("New Atlas", reader.list().single { it.id == id }.title)
        writer.setIcon(id, null, null)
        assertNull(read().icon)
        writer.setCover(id, "wash:morning", 0.4)
        assertFalse(JSONObject(read().coverJson!!).has("focus"))
        val ref = "attachments/$id/photo.png"
        writer.setCover(id, ref, 0.2)
        writer.setCover(id, ref, 0.8)
        assertEquals(ref, JSONObject(read().coverJson!!).getString("ref"))
        writer.setCover(id, null, 0.0)
        assertNull(read().coverJson)
    }
}
