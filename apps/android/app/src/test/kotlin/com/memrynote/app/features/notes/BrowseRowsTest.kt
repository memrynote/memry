package com.memrynote.app.features.notes

import com.memrynote.app.core.text.NameOrder
import com.memrynote.app.features.folders.VaultOutline
import com.memrynote.core.FolderSummary
import com.memrynote.core.NoteSummary
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class BrowseRowsTest {
    private val cmp = NameOrder.naturalJvm

    @Test
    fun desktopRawIdsAndRowStyleFallbackMatchContract() {
        assertEquals(
            listOf("name-asc", "name-desc", "modified-desc", "modified-asc", "created-desc", "created-asc"),
            BrowseSort.entries.map { it.raw }
        )
        assertEquals(BrowseSort.MODIFIED_NEWEST, BrowseSort.fromRaw("unknown-sort"))
        assertEquals(BrowseSort.MODIFIED_NEWEST, BrowseSort.fromRaw(null))
        assertEquals(BrowseSort.NAME_ASCENDING, BrowseSort.fromRaw("name-asc"))

        assertEquals(NoteRowStyle.COMPACT, NoteRowStyle.fromRaw(null))
        assertEquals(NoteRowStyle.COMPACT, NoteRowStyle.fromRaw(""))
        assertEquals(NoteRowStyle.COMPACT, NoteRowStyle.fromRaw("cards"))
        assertEquals(NoteRowStyle.DETAILED, NoteRowStyle.fromRaw("detailed"))
    }

    @Test
    fun collapsedRootShowsTopFoldersAndRootNotesOnly() {
        val outline =
            VaultOutline.build(
                folders = listOf(folder("work", "Work"), folder("work/q1", "Q1", parent = "work")),
                notes =
                    listOf(
                        note("n1", "Root Note", folderPath = null, modifiedAt = 200),
                        note("n2", "Inside Work", folderPath = "work", modifiedAt = 300),
                        note("n3", "Inside Q1", folderPath = "work/q1", modifiedAt = 400)
                    ),
                nameComparator = cmp
            )
        val rows = outline.browseRows(expanded = emptySet(), sort = BrowseSort.MODIFIED_NEWEST, nameComparator = cmp)
        assertEquals(listOf("folder:work", "note:n1"), rows.map { it.id })
        val workKind = rows[0].kind as BrowseRow.Kind.Folder
        assertFalse(workKind.isExpanded)
        assertTrue(workKind.hasContents)
        assertEquals(1, workKind.noteCount)
    }

    @Test
    fun expandingFolderRevealsChildrenAndNotesAtIncrementedDepth() {
        val outline =
            VaultOutline.build(
                folders = listOf(folder("work", "Work"), folder("work/q1", "Q1", parent = "work")),
                notes =
                    listOf(
                        note("n1", "Root Note", folderPath = null),
                        note("n2", "Work Note", folderPath = "work"),
                        note("n3", "Q1 Note", folderPath = "work/q1")
                    ),
                nameComparator = cmp
            )
        val oneLevel = outline.browseRows(
            expanded = setOf("work"),
            sort = BrowseSort.NAME_ASCENDING,
            nameComparator = cmp
        )
        assertEquals(listOf("folder:work", "folder:work/q1", "note:n2", "note:n1"), oneLevel.map { it.id })
        assertEquals(listOf(0, 1, 1, 0), oneLevel.map { it.depth })

        val twoLevels =
            outline.browseRows(
                expanded = setOf("work", "work/q1"),
                sort = BrowseSort.NAME_ASCENDING,
                nameComparator = cmp
            )
        assertEquals(
            listOf("folder:work", "folder:work/q1", "note:n3", "note:n2", "note:n1"),
            twoLevels.map { it.id }
        )
        assertEquals(listOf(0, 1, 2, 1, 0), twoLevels.map { it.depth })
    }

    @Test
    fun nameSortUsesNaturalOrderAndNameDescReversesFoldersOnly() {
        val outline =
            VaultOutline.build(
                folders = listOf(folder("a", "Alpha"), folder("b", "Beta")),
                notes =
                    listOf(
                        note("n10", "Note 10", modifiedAt = 100, createdAt = 50),
                        note("n2", "Note 2", modifiedAt = 300, createdAt = 10),
                        note("n1", "note 1", modifiedAt = 200, createdAt = 90)
                    ),
                nameComparator = cmp
            )
        val asc = outline.browseRows(emptySet(), BrowseSort.NAME_ASCENDING, cmp)
        assertEquals(listOf("folder:a", "folder:b", "note:n1", "note:n2", "note:n10"), asc.map { it.id })

        val desc = outline.browseRows(emptySet(), BrowseSort.NAME_DESCENDING, cmp)
        assertEquals(listOf("folder:b", "folder:a", "note:n10", "note:n2", "note:n1"), desc.map { it.id })

        val modNewest = outline.browseRows(emptySet(), BrowseSort.MODIFIED_NEWEST, cmp)
        assertEquals(listOf("folder:a", "folder:b", "note:n2", "note:n1", "note:n10"), modNewest.map { it.id })

        val modOldest = outline.browseRows(emptySet(), BrowseSort.MODIFIED_OLDEST, cmp)
        assertEquals(listOf("folder:a", "folder:b", "note:n10", "note:n1", "note:n2"), modOldest.map { it.id })

        val createdNewest = outline.browseRows(emptySet(), BrowseSort.CREATED_NEWEST, cmp)
        assertEquals(listOf("folder:a", "folder:b", "note:n1", "note:n10", "note:n2"), createdNewest.map { it.id })

        val createdOldest = outline.browseRows(emptySet(), BrowseSort.CREATED_OLDEST, cmp)
        assertEquals(listOf("folder:a", "folder:b", "note:n2", "note:n10", "note:n1"), createdOldest.map { it.id })
    }

    @Test
    fun undatedNotesSortAfterDatedNotesUnderBothNewestAndOldest() {
        val notes =
            listOf(
                note("u", "Undated", modifiedAt = null),
                note("a", "Older", modifiedAt = 100),
                note("b", "Newer", modifiedAt = 200)
            )
        assertEquals(listOf("b", "a", "u"), BrowseSort.MODIFIED_NEWEST.sorted(notes, cmp).map { it.id })
        assertEquals(listOf("a", "b", "u"), BrowseSort.MODIFIED_OLDEST.sorted(notes, cmp).map { it.id })
    }

    @Test
    fun derivedFoldersSynthesizeMissingAncestorsAndPreserveConfiguredPaths() {
        val outline =
            VaultOutline.build(
                folders = emptyList(),
                notes = listOf(note("n1", "Deep", folderPath = "projects/2026/launch")),
                nameComparator = cmp
            )
        assertEquals(listOf("projects"), outline.roots.map { it.folder.path })
        assertNotNullNode(outline, "projects/2026/launch")
        assertFalse(outline.hasConfiguredFolder("projects"))
        assertTrue(outline.unplacedNotes.isEmpty())
    }

    @Test
    fun blankNoteTitleUsesPlaceholderFlag() {
        val row = BrowseRow.note(note("n1", ""))
        assertTrue(row.isPlaceholderTitle)
        assertEquals(BrowseRow.UNTITLED_NOTE_FALLBACK, row.title)
    }

    @Test
    fun folderNodeBrowseRowsFlattenNestedChildrenOnly() {
        val outline =
            VaultOutline.build(
                folders =
                    listOf(
                        folder("work", "Work"),
                        folder("work/a", "A", parent = "work"),
                        folder("work/a/sub", "Sub", parent = "work/a")
                    ),
                notes =
                    listOf(
                        note("direct", "Direct", folderPath = "work"),
                        note("nested", "Nested", folderPath = "work/a")
                    ),
                nameComparator = cmp
            )
        val work = outline.node("work")!!
        val rows = work.browseRows(expanded = setOf("work/a"), sort = BrowseSort.NAME_ASCENDING, nameComparator = cmp)
        assertEquals(listOf("folder:work/a", "folder:work/a/sub", "note:nested"), rows.map { it.id })
        assertEquals(listOf(0, 1, 1), rows.map { it.depth })
    }

    private fun assertNotNullNode(outline: VaultOutline, path: String) {
        assertTrue("Expected derived folder $path", outline.node(path) != null)
    }

    private fun folder(
        path: String,
        name: String,
        parent: String? = null,
        icon: String? = null,
        iconColor: String? = null
    ): FolderSummary = FolderSummary(
        path = path,
        parentPath = parent,
        name = name,
        icon = icon,
        iconColor = iconColor
    )

    private fun note(
        id: String,
        title: String,
        folderPath: String? = null,
        createdAt: Long? = 1_000L,
        modifiedAt: Long? = 1_000L
    ): NoteSummary = NoteSummary(
        id = id,
        title = title,
        folderPath = folderPath,
        emoji = null,
        iconColor = null,
        createdAt = createdAt,
        modifiedAt = modifiedAt,
        aliases = emptyList()
    )
}
