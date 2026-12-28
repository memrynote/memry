package com.memrynote.app.features.notes

import com.memrynote.app.core.DevicePrefs
import com.memrynote.app.features.folders.FolderNoteGrouping
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow

interface NotesBrowsePreferences {
    val sort: StateFlow<BrowseSort>
    val rowStyle: StateFlow<NoteRowStyle>
    val grouping: StateFlow<FolderNoteGrouping>
    val collectionsCollapsed: StateFlow<Boolean>
    val bookmarksCollapsed: StateFlow<Boolean>
    val tagsCollapsed: StateFlow<Boolean>

    fun setSort(value: BrowseSort)

    fun setRowStyle(value: NoteRowStyle)

    fun setGrouping(value: FolderNoteGrouping)

    fun setCollectionsCollapsed(collapsed: Boolean)

    fun setBookmarksCollapsed(collapsed: Boolean)

    fun setTagsCollapsed(collapsed: Boolean)

    fun reload()
}

@Suppress("TooManyFunctions")
class DeviceNotesBrowsePreferences(private val prefs: DevicePrefs) : NotesBrowsePreferences {
    private val _sort = MutableStateFlow(readSort())
    override val sort: StateFlow<BrowseSort> = _sort.asStateFlow()

    private val _rowStyle = MutableStateFlow(readRowStyle())
    override val rowStyle: StateFlow<NoteRowStyle> = _rowStyle.asStateFlow()

    private val _grouping = MutableStateFlow(readGrouping())
    override val grouping: StateFlow<FolderNoteGrouping> = _grouping.asStateFlow()

    private val _collectionsCollapsed = MutableStateFlow(readCollectionsCollapsed())
    override val collectionsCollapsed: StateFlow<Boolean> = _collectionsCollapsed.asStateFlow()

    private val _bookmarksCollapsed = MutableStateFlow(readBookmarksCollapsed())
    override val bookmarksCollapsed: StateFlow<Boolean> = _bookmarksCollapsed.asStateFlow()

    private val _tagsCollapsed = MutableStateFlow(readTagsCollapsed())
    override val tagsCollapsed: StateFlow<Boolean> = _tagsCollapsed.asStateFlow()

    override fun setSort(value: BrowseSort) {
        _sort.value = value
        prefs.set(DevicePrefs.Keys.notesBrowseSort, value.raw)
    }

    override fun setRowStyle(value: NoteRowStyle) {
        _rowStyle.value = value
        prefs.set(DevicePrefs.Keys.notesRowStyle, value.raw)
    }

    override fun setGrouping(value: FolderNoteGrouping) {
        _grouping.value = value
        prefs.set(DevicePrefs.Keys.notesFolderGrouping, value.raw)
    }

    override fun setCollectionsCollapsed(collapsed: Boolean) {
        _collectionsCollapsed.value = collapsed
        prefs.set(DevicePrefs.Keys.notesSectionCollectionsCollapsed, collapsed)
    }

    override fun setBookmarksCollapsed(collapsed: Boolean) {
        _bookmarksCollapsed.value = collapsed
        prefs.set(DevicePrefs.Keys.notesSectionBookmarksCollapsed, collapsed)
    }

    override fun setTagsCollapsed(collapsed: Boolean) {
        _tagsCollapsed.value = collapsed
        prefs.set(DevicePrefs.Keys.notesSectionTagsCollapsed, collapsed)
    }

    override fun reload() {
        _sort.value = readSort()
        _rowStyle.value = readRowStyle()
        _grouping.value = readGrouping()
        _collectionsCollapsed.value = readCollectionsCollapsed()
        _bookmarksCollapsed.value = readBookmarksCollapsed()
        _tagsCollapsed.value = readTagsCollapsed()
    }

    private fun readSort(): BrowseSort = BrowseSort.fromRaw(prefs.get(DevicePrefs.Keys.notesBrowseSort))

    private fun readRowStyle(): NoteRowStyle = NoteRowStyle.fromRaw(prefs.get(DevicePrefs.Keys.notesRowStyle))

    private fun readGrouping(): FolderNoteGrouping =
        FolderNoteGrouping.fromRaw(prefs.get(DevicePrefs.Keys.notesFolderGrouping))

    private fun readCollectionsCollapsed(): Boolean =
        prefs.get(DevicePrefs.Keys.notesSectionCollectionsCollapsed) ?: false

    private fun readBookmarksCollapsed(): Boolean = prefs.get(DevicePrefs.Keys.notesSectionBookmarksCollapsed) ?: false

    private fun readTagsCollapsed(): Boolean = prefs.get(DevicePrefs.Keys.notesSectionTagsCollapsed) ?: false
}

class InMemoryNotesBrowsePreferences(
    initialSort: BrowseSort = BrowseSort.DEFAULT,
    initialRowStyle: NoteRowStyle = NoteRowStyle.DEFAULT,
    initialGrouping: FolderNoteGrouping = FolderNoteGrouping.DEFAULT,
    initialCollectionsCollapsed: Boolean = false,
    initialBookmarksCollapsed: Boolean = false,
    initialTagsCollapsed: Boolean = false
) : NotesBrowsePreferences {
    private val _sort = MutableStateFlow(initialSort)
    override val sort: StateFlow<BrowseSort> = _sort.asStateFlow()

    private val _rowStyle = MutableStateFlow(initialRowStyle)
    override val rowStyle: StateFlow<NoteRowStyle> = _rowStyle.asStateFlow()

    private val _grouping = MutableStateFlow(initialGrouping)
    override val grouping: StateFlow<FolderNoteGrouping> = _grouping.asStateFlow()

    private val _collectionsCollapsed = MutableStateFlow(initialCollectionsCollapsed)
    override val collectionsCollapsed: StateFlow<Boolean> = _collectionsCollapsed.asStateFlow()

    private val _bookmarksCollapsed = MutableStateFlow(initialBookmarksCollapsed)
    override val bookmarksCollapsed: StateFlow<Boolean> = _bookmarksCollapsed.asStateFlow()

    private val _tagsCollapsed = MutableStateFlow(initialTagsCollapsed)
    override val tagsCollapsed: StateFlow<Boolean> = _tagsCollapsed.asStateFlow()

    override fun setSort(value: BrowseSort) {
        _sort.value = value
    }

    override fun setRowStyle(value: NoteRowStyle) {
        _rowStyle.value = value
    }

    override fun setGrouping(value: FolderNoteGrouping) {
        _grouping.value = value
    }

    override fun setCollectionsCollapsed(collapsed: Boolean) {
        _collectionsCollapsed.value = collapsed
    }

    override fun setBookmarksCollapsed(collapsed: Boolean) {
        _bookmarksCollapsed.value = collapsed
    }

    override fun setTagsCollapsed(collapsed: Boolean) {
        _tagsCollapsed.value = collapsed
    }

    override fun reload() = Unit
}
