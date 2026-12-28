package com.memrynote.app.features.notes

import androidx.annotation.StringRes
import com.memrynote.app.R
import com.memrynote.app.core.text.NameOrder
import com.memrynote.app.features.folders.FolderNode
import com.memrynote.app.features.folders.VaultOutline
import com.memrynote.core.NoteSummary
import java.util.Collections
import java.util.Locale
import java.util.concurrent.atomic.AtomicReferenceArray

data class BrowseRow(val kind: Kind, val title: String, val isPlaceholderTitle: Boolean, val depth: Int) {
    sealed interface Kind {
        data class Folder(
            val path: String,
            val icon: String?,
            val iconColor: String?,
            val noteCount: Int,
            val hasContents: Boolean,
            val isExpanded: Boolean
        ) : Kind

        data class Note(val note: NoteSummary) : Kind
    }

    val id: String
        get() =
            when (kind) {
                is Kind.Folder -> "folder:${kind.path}"
                is Kind.Note -> "note:${kind.note.id}"
            }

    companion object {
        const val UNTITLED_NOTE_FALLBACK = "Untitled note"

        fun note(note: NoteSummary, depth: Int = 0): BrowseRow = BrowseRow(
            kind = Kind.Note(note),
            title = note.title.ifEmpty { UNTITLED_NOTE_FALLBACK },
            isPlaceholderTitle = note.title.isEmpty(),
            depth = depth
        )
    }
}

enum class BrowseSort(val raw: String, @param:StringRes val labelRes: Int) {
    NAME_ASCENDING("name-asc", R.string.notes_sort_name_asc),
    NAME_DESCENDING("name-desc", R.string.notes_sort_name_desc),
    MODIFIED_NEWEST("modified-desc", R.string.notes_sort_modified_desc),
    MODIFIED_OLDEST("modified-asc", R.string.notes_sort_modified_asc),
    CREATED_NEWEST("created-desc", R.string.notes_sort_created_desc),
    CREATED_OLDEST("created-asc", R.string.notes_sort_created_asc);

    internal val usesNameComparator: Boolean
        get() = this == NAME_ASCENDING || this == NAME_DESCENDING

    fun sorted(notes: List<NoteSummary>, nameComparator: Comparator<String> = NameOrder.finder): List<NoteSummary> {
        if (notes.size <= 1) return notes.toList()
        return when (this) {
            NAME_ASCENDING -> {
                val cmp = NameOrder.resolve(nameComparator)
                notes.sortedWith { a, b -> cmp.compare(a.title, b.title) }
            }

            NAME_DESCENDING -> {
                val cmp = NameOrder.resolve(nameComparator)
                notes.sortedWith { a, b -> cmp.compare(b.title, a.title) }
            }

            MODIFIED_NEWEST -> sortByInstant(notes, newestFirst = true) { it.modifiedAt }

            MODIFIED_OLDEST -> sortByInstant(notes, newestFirst = false) { it.modifiedAt }

            CREATED_NEWEST -> sortByInstant(notes, newestFirst = true) { it.createdAt }

            CREATED_OLDEST -> sortByInstant(notes, newestFirst = false) { it.createdAt }
        }
    }

    internal fun sortedFolders(folders: List<FolderNode>): List<FolderNode> =
        if (this == NAME_DESCENDING) folders.asReversed() else folders

    companion object {
        val DEFAULT: BrowseSort = MODIFIED_NEWEST
        private val byRaw: Map<String, BrowseSort> = entries.associateBy { it.raw }

        fun fromRaw(raw: String?): BrowseSort = raw?.let { byRaw[it] } ?: DEFAULT

        private fun sortByInstant(
            notes: List<NoteSummary>,
            newestFirst: Boolean,
            instant: (NoteSummary) -> Long?
        ): List<NoteSummary> = notes.sortedWith { first, second ->
            val lhs = instant(first)
            val rhs = instant(second)
            when {
                lhs != null && rhs != null -> if (newestFirst) rhs.compareTo(lhs) else lhs.compareTo(rhs)
                lhs != null -> -1
                rhs != null -> 1
                else -> 0
            }
        }
    }
}

internal class NoteSliceCache(private val notes: List<NoteSummary>) {
    private class Entry(
        val comparator: Comparator<String>?,
        val locale: Locale?,
        val notes: List<NoteSummary>,
        val rowsDepth: Int,
        val rows: List<BrowseRow>?
    ) {
        fun matches(needsNameOrder: Boolean, nameComparator: Comparator<String>, locale: Locale?): Boolean =
            !needsNameOrder || (comparator === nameComparator && this.locale == locale)

        fun hasRowsFor(requiredDepth: Int): Boolean =
            requiredDepth == NO_DEPTH || (rowsDepth == requiredDepth && rows != null)
    }

    private val slots: AtomicReferenceArray<Entry?>? =
        if (notes.isEmpty()) null else AtomicReferenceArray(BrowseSort.entries.size)

    fun sortedNotes(sort: BrowseSort, nameComparator: Comparator<String>): List<NoteSummary> = if (notes.size <= 1) {
        notes
    } else {
        val array = slots
        if (array == null) {
            notes
        } else {
            resolve(array, sort, nameComparator, requiredDepth = NO_DEPTH).notes
        }
    }

    fun noteRows(sort: BrowseSort, depth: Int, nameComparator: Comparator<String>): List<BrowseRow> {
        val array = slots
        return if (array == null) {
            emptyList()
        } else {
            val entry = resolve(array, sort, nameComparator, requiredDepth = depth)
            entry.rows ?: buildNoteRows(entry.notes, depth)
        }
    }

    private fun resolve(
        array: AtomicReferenceArray<Entry?>,
        sort: BrowseSort,
        nameComparator: Comparator<String>,
        requiredDepth: Int
    ): Entry {
        val index = sort.ordinal
        val needsNameOrder = sort.usesNameComparator
        val locale = if (needsNameOrder) Locale.getDefault() else null
        val effectiveComparator =
            if (needsNameOrder && locale != null) NameOrder.resolve(nameComparator, locale) else nameComparator
        val existing = array.get(index)
        return if (existing != null && existing.matches(needsNameOrder, effectiveComparator, locale)) {
            if (existing.hasRowsFor(requiredDepth)) {
                existing
            } else {
                val updated =
                    Entry(
                        comparator = existing.comparator,
                        locale = existing.locale,
                        notes = existing.notes,
                        rowsDepth = requiredDepth,
                        rows = buildNoteRows(existing.notes, requiredDepth)
                    )
                array.set(index, updated)
                updated
            }
        } else {
            val sorted =
                if (notes.size <= 1) {
                    notes
                } else {
                    Collections.unmodifiableList(sort.sorted(notes, effectiveComparator))
                }
            val rows = if (requiredDepth == NO_DEPTH) null else buildNoteRows(sorted, requiredDepth)
            val created =
                Entry(
                    comparator = if (needsNameOrder) effectiveComparator else null,
                    locale = locale,
                    notes = sorted,
                    rowsDepth = requiredDepth,
                    rows = rows
                )
            if (!needsNameOrder || Locale.getDefault() == locale) {
                array.set(index, created)
            }
            created
        }
    }

    companion object {
        private const val NO_DEPTH = -1

        private fun buildNoteRows(sorted: List<NoteSummary>, depth: Int): List<BrowseRow> {
            val out = ArrayList<BrowseRow>(sorted.size)
            for (note in sorted) {
                out.add(BrowseRow.note(note, depth = depth))
            }
            return Collections.unmodifiableList(out)
        }
    }
}

fun VaultOutline.browseRows(
    expanded: Set<String>,
    sort: BrowseSort,
    nameComparator: Comparator<String> = NameOrder.finder
): List<BrowseRow> {
    val out = ArrayList<BrowseRow>(countVisibleRows(roots, expanded) + rootNotes.size)
    appendBrowseRows(
        nodes = sort.sortedFolders(roots),
        depth = 0,
        expanded = expanded,
        sort = sort,
        nameComparator = nameComparator,
        out = out
    )
    if (rootNotes.isNotEmpty()) {
        appendNoteRows(
            rootNoteCache.noteRows(sort = sort, depth = 0, nameComparator = nameComparator),
            out
        )
    }
    return out
}

fun VaultOutline.unplacedRows(
    sort: BrowseSort,
    nameComparator: Comparator<String> = NameOrder.finder
): List<BrowseRow> = unplacedNoteCache.noteRows(sort = sort, depth = 0, nameComparator = nameComparator)

fun FolderNode.browseRows(
    expanded: Set<String>,
    sort: BrowseSort,
    nameComparator: Comparator<String> = NameOrder.finder
): List<BrowseRow> {
    val out = ArrayList<BrowseRow>(countVisibleRows(children, expanded))
    appendBrowseRows(
        nodes = sort.sortedFolders(children),
        depth = 0,
        expanded = expanded,
        sort = sort,
        nameComparator = nameComparator,
        out = out
    )
    return out
}

fun FolderNode.sortedNotes(sort: BrowseSort, nameComparator: Comparator<String> = NameOrder.finder): List<NoteSummary> =
    noteCache.sortedNotes(sort = sort, nameComparator = nameComparator)

private fun countVisibleRows(nodes: List<FolderNode>, expanded: Set<String>): Int {
    if (expanded.isEmpty()) return nodes.size
    var count = nodes.size
    for (node in nodes) {
        if (node.folder.path in expanded) {
            count += countVisibleRows(node.children, expanded) + node.notes.size
        }
    }
    return count
}

private fun appendNoteRows(rows: List<BrowseRow>, out: MutableList<BrowseRow>) {
    for (i in rows.indices) {
        out.add(rows[i])
    }
}

@Suppress("LongParameterList")
private fun appendBrowseRows(
    nodes: List<FolderNode>,
    depth: Int,
    expanded: Set<String>,
    sort: BrowseSort,
    nameComparator: Comparator<String>,
    out: MutableList<BrowseRow>
) {
    for (node in nodes) {
        val isExpanded = node.folder.path in expanded
        out.add(
            BrowseRow(
                kind =
                    BrowseRow.Kind.Folder(
                        path = node.folder.path,
                        icon = node.folder.icon,
                        iconColor = node.folder.iconColor,
                        noteCount = node.notes.size,
                        hasContents = node.children.isNotEmpty() || node.notes.isNotEmpty(),
                        isExpanded = isExpanded
                    ),
                title = node.title,
                isPlaceholderTitle = node.isPlaceholderTitle,
                depth = depth
            )
        )
        if (!isExpanded) continue
        appendBrowseRows(
            nodes = sort.sortedFolders(node.children),
            depth = depth + 1,
            expanded = expanded,
            sort = sort,
            nameComparator = nameComparator,
            out = out
        )
        if (node.notes.isNotEmpty()) {
            appendNoteRows(
                node.noteCache.noteRows(sort = sort, depth = depth + 1, nameComparator = nameComparator),
                out
            )
        }
    }
}
