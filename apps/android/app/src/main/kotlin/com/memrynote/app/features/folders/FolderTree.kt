package com.memrynote.app.features.folders

import com.memrynote.app.core.text.NameOrder
import com.memrynote.app.features.notes.NoteSliceCache
import com.memrynote.core.FolderSummary
import com.memrynote.core.NoteSummary

data class FolderNode(val folder: FolderSummary, val children: List<FolderNode>, val notes: List<NoteSummary>) {
    internal val noteCache: NoteSliceCache = NoteSliceCache(notes)
    val id: String
        get() = folder.path

    val title: String
        get() = folder.name.ifEmpty { BLANK_FOLDER_FALLBACK }

    val isPlaceholderTitle: Boolean
        get() = folder.name.isEmpty()

    val subtreeRows: List<FolderRow>
        get() = VaultOutline.rows(children, depth = 0)

    val subtreeNotes: List<NoteSummary>
        get() = notes + children.flatMap { it.subtreeNotes }

    val subtreePaths: List<String>
        get() = listOf(folder.path) + children.flatMap { it.subtreePaths }

    companion object {
        const val BLANK_FOLDER_FALLBACK = "Folder with a blank name"
    }
}

data class FolderRow(
    val path: String,
    val title: String,
    val isPlaceholderTitle: Boolean,
    val depth: Int,
    val noteCount: Int,
    val childFolderCount: Int
) {
    val id: String
        get() = path
}

data class VaultOutline(
    val roots: List<FolderNode>,
    val rootNotes: List<NoteSummary>,
    val unplacedNotes: List<NoteSummary>,
    val noteCount: Int,
    val configuredPaths: Set<String> = emptySet()
) {
    internal val rootNoteCache: NoteSliceCache = NoteSliceCache(rootNotes)
    internal val unplacedNoteCache: NoteSliceCache = NoteSliceCache(unplacedNotes)
    val isEmpty: Boolean
        get() = roots.isEmpty() && rootNotes.isEmpty() && unplacedNotes.isEmpty()

    val folderRows: List<FolderRow>
        get() = rows(roots, depth = 0)

    val allNotes: List<NoteSummary>
        get() =
            buildList(noteCount) {
                appendNotes(roots, this)
                addAll(rootNotes)
                addAll(unplacedNotes)
            }

    fun hasConfiguredFolder(within: String): Boolean = configuredPaths.any { it == within || it.startsWith("$within/") }

    fun node(at: String): FolderNode? = find(at, roots)

    companion object {
        fun build(
            folders: List<FolderSummary>,
            notes: List<NoteSummary>,
            nameComparator: Comparator<String> = NameOrder.finder
        ): VaultOutline {
            val resolvedComparator = NameOrder.resolve(nameComparator)
            val combined = folders + derivedFolders(configured = folders, notes = notes)
            val index = FolderIndex(combined)
            val placement = NotePlacement(notes = notes, configured = index.paths)
            val visited = HashSet<String>()
            val roots = ArrayList<FolderNode>()
            for (path in sortedByTitle(index.rootPaths, index, resolvedComparator)) {
                buildNode(path, index, placement, visited, resolvedComparator)?.let(roots::add)
            }
            for (path in index.order) {
                if (path !in visited) {
                    buildNode(path, index, placement, visited, resolvedComparator)?.let(roots::add)
                }
            }
            return VaultOutline(
                roots = roots,
                rootNotes = placement.rootNotes,
                unplacedNotes = placement.unplaced,
                noteCount = notes.size,
                configuredPaths = folders.mapTo(HashSet()) { it.path }
            )
        }

        fun destinations(configured: List<FolderSummary>, notes: List<NoteSummary>): List<FolderSummary> =
            (configured + derivedFolders(configured = configured, notes = notes)).sortedBy { it.path }

        fun derivedFolders(configured: List<FolderSummary>, notes: List<NoteSummary>): List<FolderSummary> {
            val known = configured.mapTo(HashSet()) { it.path }
            val derived = ArrayList<FolderSummary>()
            val paths = notes.mapNotNull { it.folderPath }.toSet().sorted()
            for (path in paths) {
                val segments = path.split('/').filter { it.isNotEmpty() }
                for (depth in segments.indices) {
                    val current = segments.subList(0, depth + 1).joinToString("/")
                    if (current.isEmpty() || !known.add(current)) continue
                    val parent = if (depth == 0) null else segments.subList(0, depth).joinToString("/")
                    derived.add(
                        FolderSummary(
                            path = current,
                            parentPath = parent,
                            name = segments[depth],
                            icon = null,
                            iconColor = null
                        )
                    )
                }
            }
            return derived
        }

        fun rows(nodes: List<FolderNode>, depth: Int): List<FolderRow> = buildList {
            for (node in nodes) {
                add(
                    FolderRow(
                        path = node.folder.path,
                        title = node.title,
                        isPlaceholderTitle = node.isPlaceholderTitle,
                        depth = depth,
                        noteCount = node.notes.size,
                        childFolderCount = node.children.size
                    )
                )
                addAll(rows(node.children, depth = depth + 1))
            }
        }

        private fun buildNode(
            path: String,
            index: FolderIndex,
            placement: NotePlacement,
            visited: MutableSet<String>,
            nameComparator: Comparator<String>
        ): FolderNode? {
            val folder = index.byPath[path]
            return if (folder == null || !visited.add(path)) {
                null
            } else {
                val childPaths = sortedByTitle(index.childrenOf[path].orEmpty(), index, nameComparator)
                val children = childPaths.mapNotNull { buildNode(it, index, placement, visited, nameComparator) }
                FolderNode(
                    folder = folder,
                    children = children,
                    notes = placement.byFolder[path].orEmpty()
                )
            }
        }

        private fun sortedByTitle(
            paths: List<String>,
            index: FolderIndex,
            nameComparator: Comparator<String>
        ): List<String> = paths.sortedWith { left, right ->
            val leftName = index.byPath[left]?.name ?: left
            val rightName = index.byPath[right]?.name ?: right
            nameComparator.compare(leftName, rightName)
        }

        private fun find(path: String, nodes: List<FolderNode>): FolderNode? {
            var found: FolderNode? = null
            for (node in nodes) {
                found = if (node.folder.path == path) node else find(path, node.children)
                if (found != null) break
            }
            return found
        }

        private fun appendNotes(nodes: List<FolderNode>, out: MutableList<NoteSummary>) {
            for (node in nodes) {
                out.addAll(node.notes)
                appendNotes(node.children, out)
            }
        }
    }
}

private class FolderIndex(folders: List<FolderSummary>) {
    val byPath = LinkedHashMap<String, FolderSummary>()
    val order = ArrayList<String>()
    val childrenOf = HashMap<String, MutableList<String>>()
    val rootPaths = ArrayList<String>()

    val paths: Set<String>
        get() = byPath.keys

    init {
        for (folder in folders) {
            if (!byPath.containsKey(folder.path)) {
                byPath[folder.path] = folder
                order.add(folder.path)
            }
        }
        for (path in order) {
            val folder = byPath[path] ?: continue
            val parent = folder.parentPath
            if (parent != null && parent != path && byPath.containsKey(parent)) {
                childrenOf.getOrPut(parent) { ArrayList() }.add(path)
            } else {
                rootPaths.add(path)
            }
        }
    }
}

private class NotePlacement(notes: List<NoteSummary>, configured: Set<String>) {
    val byFolder = HashMap<String, MutableList<NoteSummary>>()
    val rootNotes = ArrayList<NoteSummary>()
    val unplaced = ArrayList<NoteSummary>()

    init {
        for (note in notes) {
            val path = note.folderPath
            when {
                path == null -> rootNotes.add(note)
                path in configured -> byFolder.getOrPut(path) { ArrayList() }.add(note)
                else -> unplaced.add(note)
            }
        }
    }
}
