package com.memrynote.app.editor.metadata

import android.net.Uri
import androidx.compose.runtime.Composable
import com.memrynote.app.core.ErrorMapping
import com.memrynote.app.core.ErrorStrings
import com.memrynote.app.core.Log
import com.memrynote.app.core.UserFacingError
import com.memrynote.app.features.notes.NoteRoute
import com.memrynote.app.features.notes.NotesReading
import com.memrynote.app.features.notes.cover.NoteCoverUpload
import com.memrynote.app.features.notes.cover.NoteCoverUploader
import com.memrynote.app.features.notes.page.NotePageStore
import com.memrynote.app.features.notes.page.VaultLinkIndexStore
import com.memrynote.core.FolderSummary
import com.memrynote.core.NoteBody
import com.memrynote.core.NoteDetail
import com.memrynote.core.NoteMetadata
import com.memrynote.core.NoteProperty
import com.memrynote.core.NoteSummary
import com.memrynote.core.ProjectItem
import com.memrynote.core.StorageException
import java.io.File
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Test

class NoteMetadataModelTest {
    private class Script :
        NotesReading,
        NoteMetadataWriting {
        val log = mutableListOf<String>()
        var saved = NoteMetadata(emptyList(), emptyList(), emptyList(), null, null, null, emptyList())
        var gate: CompletableDeferred<Unit>? = null
        var failure = false

        override suspend fun folders() = emptyList<FolderSummary>()
        override suspend fun list() = emptyList<NoteSummary>()
        override suspend fun read(id: String) = NoteDetail(
            NoteSummary(id, "Sample", null, null, null, null, null, emptyList()),
            NoteBody("", true)
        )
        override suspend fun metadata(id: String) = saved
        override suspend fun projects() = emptyList<ProjectItem>()
        override suspend fun rename(id: String, title: String) {
            log += "title $title"
        }
        override suspend fun setIcon(id: String, icon: String?, color: String?) {
            log += "icon $icon $color"
        }
        override suspend fun setTags(id: String, tags: List<String>) {
            gate?.await()
            log += "tags $tags"
            saved = saved.copy(tags = tags)
        }
        override suspend fun setAliases(id: String, aliases: List<String>) {
            log += "aliases $aliases"
        }
        override suspend fun setCover(id: String, url: String?, offsetY: Double) {
            log += "cover $url $offsetY"
        }
        override suspend fun setProperty(id: String, name: String, valueJson: String) {
            if (failure) throw StorageException.NotFound("note")
            log += "$name=$valueJson"
            val fields =
                saved.properties.filterNot { it.name == name } + NoteProperty(name, valueJson, null, null, null)
            saved = saved.copy(properties = fields)
        }
        override suspend fun clearProperty(id: String, name: String) {
            log += "clear $name"
        }
        override suspend fun renameProperty(id: String, from: String, to: String) {
            log += "$from->$to"
        }
        override suspend fun reorderProperties(id: String, names: List<String>) {
            log += "order $names"
        }
        override suspend fun ensurePropertyDefinition(name: String, type: String) {
            log += "define $name $type"
        }
    }

    private val script = Script()
    private var syncs = 0
    private val log = Log.capturing { _, _ -> }
    private fun TestScope.page() = NotePageStore(
        NoteRoute("n1"),
        reader = script,
        scope = this,
        storageLog = log,
        linkIndexStore = VaultLinkIndexStore(scope = this, buildDispatcher = StandardTestDispatcher(testScheduler)),
        mapping = { ErrorMapping(ErrorStrings { id, _ -> id.toString() }, log) }
    )

    @Test
    fun coverWaitsForStoredFilenameAndKeepsPickerOnFailure() = runTest {
        val model = NoteMetadataModel(page(), script, { syncs++ })
        val stored = CompletableDeferred<String?>()
        val uploader = object : NoteCoverUploader {
            override val busy = MutableStateFlow(false)
            override val failure = MutableStateFlow<UserFacingError?>(null)

            @Composable
            override fun rememberPhotoLauncher(onPicked: (Uri?) -> Unit): () -> Unit = error("not picking")

            @Composable
            override fun rememberFileLauncher(onPicked: (Uri?) -> Unit): () -> Unit = error("not picking")

            override suspend fun upload(prepared: NoteCoverUpload.Prepared): String? {
                script.log += "upload ${prepared.filename}"
                return if (prepared.filename == "bad.jpg") null else stored.await()
            }
        }
        val image = NoteCoverUpload.Prepared("a.jpg", "image/jpeg", File("a.jpg"))
        model.showCoverPicker()
        model.pickCover(uploader) { null }
        testScheduler.runCurrent()
        assertEquals(true, model.coverUnreadable.value)
        model.pickCover(uploader) { image.copy(filename = "bad.jpg") }
        testScheduler.runCurrent()
        assertFalse(model.coverUnreadable.value)
        assertEquals(NoteMetadataModel.CoverSheet.Picker, model.coverSheet.value)
        model.pickCover(uploader) { image }
        testScheduler.runCurrent()
        assertEquals(listOf("upload bad.jpg", "upload a.jpg"), script.log)
        assertEquals(0, syncs)
        stored.complete("prefix-a.jpg")
        testScheduler.advanceUntilIdle()
        assertEquals("cover attachments/n1/prefix-a.jpg 0.5", script.log.last())
        assertEquals(1, syncs)
        assertNull(model.coverSheet.value)
    }

    @Test
    fun queuedAddsReReadTheWholeListAndSkipNoOps() = runTest {
        val page = page()
        val model = NoteMetadataModel(page, script, { syncs++ })
        val gate = CompletableDeferred<Unit>()
        script.gate = gate
        model.tag(" first ", true)
        model.tag("second", true)
        model.tag("second", true)
        model.tag("first", false)
        model.tag("gone", false)
        testScheduler.runCurrent()
        assertEquals(0, syncs)
        gate.complete(Unit)
        testScheduler.advanceUntilIdle()
        assertEquals(listOf("tags [first]", "tags [first, second]", "tags [second]"), script.log)
        assertEquals(listOf("second"), page.metadata.value?.tags)
        assertEquals(3, syncs)
    }

    @Test
    fun typedDefaultsAndRetainedKindsSurviveRenameAndClear() = runTest {
        val model = NoteMetadataModel(page(), script, { syncs++ })
        model.addProperty("", NotePropertyKind.NUMBER)
        model.addProperty("State", NotePropertyKind.STATUS)
        model.addProperty("Owner", NotePropertyKind.PROJECT)
        model.addProperty("Owner", NotePropertyKind.PROJECT)
        model.renameProperty("State", "State")
        model.renameProperty("State", " ")
        model.renameProperty("State", "Number")
        model.reorderProperties(listOf("Number", "State", "project"))
        testScheduler.advanceUntilIdle()
        assertEquals(listOf("Number=0", "define State status", "State=null", "project=[]"), script.log)
        assertEquals("property.nameTaken", model.failure.value?.code?.text)
        model.dismissFailure()
        model.clear("Number", NotePropertyKind.NUMBER)
        model.renameProperty("Number", " Count ")
        model.reorderProperties(listOf("project", "State", "Number"))
        testScheduler.advanceUntilIdle()
        assertNull(model.failure.value)
        assertEquals(NotePropertyKind.NUMBER, model.kinds.value["Count"])
        assertEquals(listOf("clear Number", "Number->Count", "order [project, State, Number]"), script.log.takeLast(3))
        assertEquals(6, syncs)
    }

    @Test
    fun listChangesPreserveNamesWithCommasAndIgnoreDuplicateRelations() = runTest {
        val model = NoteMetadataModel(page(), script, { syncs++ })
        model.changeList("Related", NotePropertyKind.RELATION, "memry://note/a", true)
        model.changeList("Related", NotePropertyKind.RELATION, "memry://note/a", true)
        model.changeList("project", NotePropertyKind.PROJECT, "Planning, QA")
        model.changeList("project", NotePropertyKind.PROJECT, "planning, qa")
        testScheduler.advanceUntilIdle()
        assertEquals(listOf("Related=[\"memry://note/a\"]", "project=[\"Planning, QA\"]", "project=[]"), script.log)
        assertEquals(3, syncs)
    }

    @Test
    fun failuresReloadWithoutSyncAndReadOnlyPagesNeverWrite() = runTest {
        val page = page()
        val model = NoteMetadataModel(page, script, { syncs++ })
        val readOnly = NoteMetadataModel(page, null, { syncs++ })
        assertFalse(readOnly.canEdit)
        readOnly.tag("New", true)
        script.failure = true
        model.addProperty("Count", NotePropertyKind.NUMBER)
        testScheduler.advanceUntilIdle()
        assertEquals(script.saved, page.metadata.value)
        assertEquals("storage.notFound", model.failure.value?.code?.text)
        assertEquals(0, syncs)
        assertEquals(emptyList<String>(), script.log)
    }
}
