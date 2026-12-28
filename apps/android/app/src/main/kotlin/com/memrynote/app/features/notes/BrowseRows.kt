package com.memrynote.app.features.notes

import androidx.annotation.StringRes
import com.memrynote.app.R
import com.memrynote.app.core.text.NameOrder
import com.memrynote.app.features.folders.FolderNode
import com.memrynote.app.features.folders.VaultOutline
import com.memrynote.core.NoteSummary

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

    fun sorted(notes: List<NoteSummary>, nameComparator: Comparator<String> = NameOrder.finder): List<NoteSummary> =
        when (this) {
            NAME_ASCENDING -> notes.sortedWith { a, b -> nameComparator.compare(a.title, b.title) }
            NAME_DESCENDING -> notes.sortedWith { a, b -> nameComparator.compare(b.title, a.title) }
            MODIFIED_NEWEST -> sortByInstant(notes, newestFirst = true) { it.modifiedAt }
            MODIFIED_OLDEST -> sortByInstant(notes, newestFirst = false) { it.modifiedAt }
            CREATED_NEWEST -> sortByInstant(notes, newestFirst = true) { it.createdAt }
            CREATED_OLDEST -> sortByInstant(notes, newestFirst = false) { it.createdAt }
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

fun VaultOutline.browseRows(
    expanded: Set<String>,
    sort: BrowseSort,
    nameComparator: Comparator<String> = NameOrder.finder
): List<BrowseRow> {
    val out = ArrayList<BrowseRow>(roots.size + rootNotes.size)
    appendBrowseRows(
        nodes = sort.sortedFolders(roots),
        depth = 0,
        expanded = expanded,
        sort = sort,
        nameComparator = nameComparator,
        out = out
    )
    for (note in sort.sorted(rootNotes, nameComparator)) {
        out.add(BrowseRow.note(note, depth = 0))
    }
    return out
}

fun VaultOutline.unplacedRows(
    sort: BrowseSort,
    nameComparator: Comparator<String> = NameOrder.finder
): List<BrowseRow> = sort.sorted(unplacedNotes, nameComparator).map { BrowseRow.note(it, depth = 0) }

fun FolderNode.browseRows(
    expanded: Set<String>,
    sort: BrowseSort,
    nameComparator: Comparator<String> = NameOrder.finder
): List<BrowseRow> {
    val out = ArrayList<BrowseRow>(children.size)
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
        for (note in sort.sorted(node.notes, nameComparator)) {
            out.add(BrowseRow.note(note, depth = depth + 1))
        }
    }
}
