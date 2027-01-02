package com.memrynote.app.features.tasks.detail

import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.memrynote.app.core.Log
import com.memrynote.app.editor.metadata.MetadataDraft
import com.memrynote.app.editor.metadata.NotePropertyJson
import com.memrynote.app.editor.metadata.NotePropertyKind
import com.memrynote.app.editor.metadata.PropertyContext
import com.memrynote.app.editor.metadata.PropertyEditing
import com.memrynote.app.editor.metadata.TagFields
import com.memrynote.app.features.tasks.store.TasksStore
import com.memrynote.core.NoteProperty
import com.memrynote.core.NoteSummary
import com.memrynote.core.TagFieldGroup
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock

@Composable
@Suppress("TooGenericExceptionCaught")
internal fun TaskDetailTagFields(store: TasksStore, id: String) {
    val data by store.data.collectAsStateWithLifecycle()
    val editor = remember(store, id) { TaskFields(store, id) }
    var groups by remember(editor) { mutableStateOf(emptyList<TagFieldGroup>()) }
    var notes by remember(editor) { mutableStateOf(emptyList<NoteSummary>()) }
    LaunchedEffect(editor, data.version) {
        store.read { it.tagFields(id) }?.let { groups = it }
    }
    val relations = groups.any { group ->
        group.fields.any { NotePropertyKind.of(it.property) == NotePropertyKind.RELATION }
    }
    LaunchedEffect(editor, relations) {
        if (relations) {
            try {
                notes = store.notesReader?.list().orEmpty()
            } catch (cancelled: CancellationException) {
                throw cancelled
            } catch (_: Exception) {
                Log.storage.error("the notes for a relation field did not load")
            }
        }
    }
    if (groups.isNotEmpty()) TagFields(groups, PropertyContext(editor, notes, emptyList(), emptyMap()))
}

private class TaskFields(val store: TasksStore, val id: String) : PropertyEditing {
    private val drafts = mutableMapOf<String, Pair<MetadataDraft, NotePropertyKind>>()
    private val writes = Mutex()

    override fun propertyDraft(property: NoteProperty, kind: NotePropertyKind): MetadataDraft =
        drafts.getOrPut(property.name) { MetadataDraft(NotePropertyJson.decode(property.valueJson)) to kind }.first

    override fun commitProperty(name: String, keepFocus: Boolean) {
        val (draft, kind) = drafts[name] ?: return
        val attempt = draft.take(keepFocus) ?: return
        write(name, { ok, stored -> draft.landed(attempt, ok, stored) }) {
            val json = NotePropertyJson.encode(attempt, kind)
            require(json != null || attempt.isBlank())
            json
        }
    }

    private fun write(name: String, landed: (Boolean, String) -> Unit = { _, _ -> }, value: (String) -> String?) {
        store.launchAction {
            writes.withLock {
                var stored = ""
                val success = perform(null) { tasks ->
                    val field = tasks.tagFields(id).flatMap { it.fields }.first { it.property.name == name }
                    val raw = field.property.valueJson
                    stored = NotePropertyJson.decode(raw)
                    val next = value(raw)
                    tasks.setFieldValue(id, name, next).also {
                        stored = next?.let(NotePropertyJson::decode).orEmpty()
                    }
                } != null
                landed(success, stored)
            }
        }
    }

    override fun choose(name: String, value: String) = write(name) {
        NotePropertyJson.encode(value, NotePropertyKind.TEXT)
    }

    override fun clear(name: String, kind: NotePropertyKind) = write(name) { null }

    override fun toggleCheck(name: String) = write(name) { (it != "true").toString() }

    override fun changeList(name: String, kind: NotePropertyKind, value: String, add: Boolean?) = write(name) { raw ->
        val values = NotePropertyJson.strings(raw)
        val adding = add ?: (value !in values)
        NotePropertyJson.array(if (adding) (values + value).distinct() else values - value)
    }

    override fun renameProperty(name: String, typed: String): Nothing = throw UnsupportedOperationException()

    override fun reorderProperties(order: List<String>): Nothing = throw UnsupportedOperationException()
}
