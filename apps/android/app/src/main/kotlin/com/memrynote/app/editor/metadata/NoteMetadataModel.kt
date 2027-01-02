package com.memrynote.app.editor.metadata

import androidx.compose.foundation.text.input.setTextAndPlaceCursorAtEnd
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.text.TextRange
import com.memrynote.app.core.LogDetail
import com.memrynote.app.core.UserFacingError
import com.memrynote.app.features.notes.cover.NoteCoverUpload
import com.memrynote.app.features.notes.cover.NoteCoverUploader
import com.memrynote.app.features.notes.page.NotePageStore
import com.memrynote.core.AppPhase
import com.memrynote.core.NoteMetadata
import com.memrynote.core.NoteProperty
import com.memrynote.core.ProjectItem
import com.memrynote.core.StorageException
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock

@Suppress("TooManyFunctions")
class NoteMetadataModel(
    private val page: NotePageStore,
    private val writer: NoteMetadataWriting?,
    private val onWrite: () -> Unit,
    phase: StateFlow<AppPhase>? = null
) : AutoCloseable,
    PropertyEditing {
    private val id = page.route.id
    private val writes = Mutex()
    private val _failure = MutableStateFlow<UserFacingError?>(null)
    val failure = _failure.asStateFlow()
    private val _kinds = MutableStateFlow<Map<String, NotePropertyKind>>(emptyMap())
    val kinds = _kinds.asStateFlow()
    private val _projects = MutableStateFlow<List<ProjectItem>>(emptyList())
    val projects = _projects.asStateFlow()
    val canEdit = writer != null
    private val drafts = mutableMapOf<String, MetadataDraft>()
    private val propertyKinds = mutableMapOf<String, NotePropertyKind>()
    val title by lazy { MetadataDraft(page.title) }

    private val lifecycle = phase?.let {
        page.scope.launch {
            it.collect { state -> if (state == AppPhase.BACKGROUND) flush(keepFocus = true) }
        }
    }

    override fun close() {
        lifecycle?.cancel()
        flush(keepFocus = false)
    }

    private fun flush(keepFocus: Boolean) {
        commitTitle(keepFocus)
        drafts.keys.toList().forEach { commitProperty(it, keepFocus) }
    }

    fun dismissFailure() {
        _failure.value = null
    }

    override fun propertyDraft(property: NoteProperty, kind: NotePropertyKind): MetadataDraft {
        propertyKinds[property.name] = kind
        return drafts.getOrPut(property.name) { MetadataDraft(NotePropertyJson.decode(property.valueJson)) }
    }

    fun rename(titleText: String) {
        if (titleText == title.text) return
        title.focus()
        title.field.edit { replace(0, length, titleText) }
        commitTitle()
    }

    private data class TitleReturn(val before: String, val after: String) {
        fun held(input: String): String? {
            val end = input.length - after.length
            if (end < before.length || !input.startsWith(before) || !input.endsWith(after)) return null
            return input.substring(before.length, end).removePrefix("\r\n").removePrefix("\n").removePrefix("\r")
        }
    }

    private var pendingReturn by mutableStateOf<TitleReturn?>(null)
    internal val returnPending: Boolean get() = pendingReturn != null

    fun pressReturn(input: CharSequence = title.field.text, split: TextRange = TextRange(title.field.selection.end)) {
        if (title.field.composition != null || returnPending) return
        pendingReturn = TitleReturn(input.substring(0, split.start), input.substring(split.end))
    }

    fun takeKeys(moved: Boolean): String {
        val pending = pendingReturn ?: return ""
        val held = if (moved) pending.held(title.text) else null
        if (held != null) title.field.setTextAndPlaceCursorAtEnd(pending.before + pending.after)
        commitTitle()
        return held.orEmpty()
    }

    fun commitTitle(keepFocus: Boolean = false) {
        pendingReturn = null
        val input = title.text
        if (input.any { it == '\n' || it == '\r' }) {
            title.field.setTextAndPlaceCursorAtEnd(input.replace(Regex("[\\r\\n]+"), " ").trimEnd())
        }
        val attempt = title.take(keepFocus) ?: return
        submit({ title.landed(attempt, it, page.title) }) {
            if (attempt == page.title) return@submit false
            rename(id, attempt)
            true
        }
    }

    override fun commitProperty(name: String, keepFocus: Boolean) {
        val draft = drafts[name] ?: return
        val attempt = draft.take(keepFocus) ?: return
        val kind = propertyKinds.getValue(name)
        submit({ ok ->
            val stored = page.metadata.value?.properties?.find { it.name == name }?.valueJson
            draft.landed(attempt, ok, stored?.let(NotePropertyJson::decode).orEmpty())
        }) {
            if (kind == NotePropertyKind.NUMBER && attempt.isBlank()) {
                clearProperty(id, name)
                rememberKind(name, kind)
            } else {
                val json = NotePropertyJson.encode(attempt, kind)
                if (json == null) {
                    _failure.value = page.mapping().invalidProperty()
                    return@submit false
                }
                setProperty(id, name, json)
            }
            true
        }
    }

    enum class CoverSheet { Picker, Reposition }

    private val _coverSheet = MutableStateFlow<CoverSheet?>(null)
    val coverSheet = _coverSheet.asStateFlow()
    private val _coverUnreadable = MutableStateFlow(false)
    val coverUnreadable = _coverUnreadable.asStateFlow()
    private val _pickingCover = MutableStateFlow(false)
    val pickingCover = _pickingCover.asStateFlow()

    fun showCoverPicker() {
        _coverUnreadable.value = false
        _coverSheet.value = CoverSheet.Picker
    }

    fun showCoverReposition() {
        _coverSheet.value = CoverSheet.Reposition
    }

    fun closeCoverSheet() {
        _coverSheet.value = null
    }

    fun setCover(ref: String?, offsetY: Double = 0.5) {
        closeCoverSheet()
        submit {
            setCover(id, ref, offsetY)
            true
        }
    }

    @Suppress("TooGenericExceptionCaught")
    fun pickCover(uploader: NoteCoverUploader, read: suspend () -> NoteCoverUpload.Prepared?) {
        if (!canEdit || !_pickingCover.compareAndSet(false, true)) return
        _coverUnreadable.value = false
        page.scope.launch {
            try {
                val prepared = read()
                if (prepared == null) {
                    _coverUnreadable.value = true
                } else {
                    val stored = uploader.upload(prepared) ?: return@launch
                    setCover(NoteCoverUpload.ref(id, stored))
                }
            } catch (cancelled: CancellationException) {
                throw cancelled
            } catch (error: Exception) {
                fail(error)
            } finally {
                _pickingCover.value = false
            }
        }
    }

    fun setIcon(icon: String?, color: String?) = submit {
        setIcon(id, icon, color)
        true
    }

    fun setTags(tags: List<String>) = submit {
        if (current().tags == tags) return@submit false
        setTags(id, tags)
        true
    }

    fun tag(name: String, add: Boolean) = submit {
        val tags = current().tags
        val trimmed = name.trim()
        if (trimmed.isEmpty() || (trimmed in tags) == add) return@submit false
        setTags(id, if (add) tags + trimmed else tags - trimmed)
        true
    }

    fun editName(old: String?, typed: String) = submit {
        val names = current().aliases
        val next = NoteNames.replacing(old, typed, names)
        if (next == names) return@submit false
        setAliases(id, next)
        true
    }

    fun addProperty(typed: String, kind: NotePropertyKind) = submit {
        val name = kind.newName(typed, current().properties.map { it.name }) ?: return@submit false
        if (kind.needsDefinition) ensurePropertyDefinition(name, kind.wire)
        setProperty(id, name, kind.defaultJson())
        rememberKind(name, kind)
        true
    }

    override fun renameProperty(name: String, typed: String) {
        val next = typed.trim()
        if (next.isEmpty() || next == name) return
        commitProperty(name)
        submit {
            if (current().properties.any { it.name == next }) {
                _failure.value = page.mapping().propertyNameTaken(next)
                return@submit false
            }
            renameProperty(id, name, next)
            _kinds.value[name]?.let { _kinds.value = (_kinds.value - name) + (next to it) }
            drafts.remove(name)?.let { drafts[next] = it }
            true
        }
    }

    override fun reorderProperties(order: List<String>) = submit {
        val names = current().properties.map { it.name }
        val next = order.filter { it in names } + (names - order.toSet())
        if (next == names) return@submit false
        reorderProperties(id, next)
        true
    }

    override fun clear(name: String, kind: NotePropertyKind) = submit {
        clearProperty(id, name)
        rememberKind(name, kind)
        drafts.remove(name)
        true
    }

    override fun choose(name: String, value: String) = submit {
        val json = NotePropertyJson.encode(value, NotePropertyKind.TEXT) ?: return@submit false
        if (current().properties.any { it.name == name && it.valueJson == json }) return@submit false
        setProperty(id, name, json)
        true
    }

    override fun toggleCheck(name: String) = submit {
        val checked = current().properties.find { it.name == name }?.valueJson == "true"
        setProperty(id, name, (!checked).toString())
        true
    }

    override fun changeList(name: String, kind: NotePropertyKind, value: String, add: Boolean?) = submit {
        val raw = current().properties.find { it.name == name }?.valueJson
        val values = raw?.let(NotePropertyJson::strings).orEmpty()
        val matches = { item: String -> item.equals(value, ignoreCase = kind == NotePropertyKind.PROJECT) }
        val present = values.any(matches)
        if (add == present) return@submit false
        val next = if (present) values.filterNot(matches) else values + value
        setProperty(id, name, NotePropertyJson.array(next.distinct()))
        rememberKind(name, kind)
        true
    }

    @Suppress("TooGenericExceptionCaught")
    suspend fun loadProjects() {
        try {
            _projects.value = writer?.projects().orEmpty()
        } catch (cancelled: CancellationException) {
            throw cancelled
        } catch (error: Exception) {
            fail(error)
        }
    }

    private suspend fun current(): NoteMetadata = page.reader.metadata(id) ?: throw StorageException.NotFound("note")

    private fun rememberKind(name: String, kind: NotePropertyKind) {
        _kinds.value += name to kind
    }

    @Suppress("TooGenericExceptionCaught")
    private fun submit(completed: (Boolean) -> Unit = {}, write: suspend NoteMetadataWriting.() -> Boolean) {
        val active = writer ?: return
        page.scope.launch {
            writes.withLock {
                val changed = try {
                    active.write()
                } catch (cancelled: CancellationException) {
                    throw cancelled
                } catch (error: Exception) {
                    fail(error)
                    page.reload()
                    completed(false)
                    return@withLock
                }
                if (changed) {
                    onWrite()
                    page.reload(refreshVault = true)
                }
                completed(changed)
            }
        }
    }

    private fun fail(error: Exception) {
        val mapped = page.mapping().userFacing(error)
        page.storageLog.error("a metadata write did not land", LogDetail.Code(mapped.code))
        _failure.value = mapped
    }
}
