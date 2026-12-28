package com.memrynote.app.features.notes

import com.memrynote.app.core.text.NameOrder
import com.memrynote.app.features.folders.FolderNode
import com.memrynote.app.features.folders.VaultOutline
import com.memrynote.core.FolderSummary
import com.memrynote.core.NoteSummary
import java.text.Collator
import java.util.Locale
import java.util.concurrent.Callable
import java.util.concurrent.CountDownLatch
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicInteger
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotSame
import org.junit.Assert.assertSame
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

    @Test
    fun cachedBrowseRowsMatchUncachedOrderAcrossAllSortModesIncludingTiesAndUnplaced() {
        val outline = parityOutline()
        val expandedStates = listOf(emptySet(), setOf("a"), setOf("a", "a/sub"), setOf("a", "a/sub", "b"))
        for (sort in BrowseSort.entries) {
            for (expanded in expandedStates) {
                val actual = outline.browseRows(expanded = expanded, sort = sort, nameComparator = cmp)
                val expected = referenceBrowseRows(outline, expanded, sort, cmp)
                assertEquals("Mismatch for $sort expanded=$expanded", expected, actual)
            }
            val actualUnplaced = outline.unplacedRows(sort = sort, nameComparator = cmp)
            val expectedUnplaced = sort.sorted(outline.unplacedNotes, cmp).map { BrowseRow.note(it, depth = 0) }
            assertEquals("Unplaced mismatch for $sort", expectedUnplaced, actualUnplaced)

            val alpha = outline.node("a")!!
            assertEquals(sort.sorted(alpha.notes, cmp), alpha.sortedNotes(sort = sort, nameComparator = cmp))
            val expectedSubtree = referenceFolderRows(alpha.children, setOf("a/sub"), sort, cmp)
            assertEquals(expectedSubtree, alpha.browseRows(setOf("a/sub"), sort, cmp))
        }
    }

    private fun parityOutline(): VaultOutline = VaultOutline(
        roots =
            listOf(
                FolderNode(
                    folder = folder("a", "Alpha"),
                    children =
                        listOf(
                            FolderNode(
                                folder = folder("a/sub", "Sub", parent = "a"),
                                children = emptyList(),
                                notes =
                                    listOf(
                                        note("s1", "Tie", folderPath = "a/sub", createdAt = 20, modifiedAt = 50),
                                        note("s2", "Tie", folderPath = "a/sub", createdAt = 20, modifiedAt = 50),
                                        note(
                                            "s3",
                                            "Note 10",
                                            folderPath = "a/sub",
                                            createdAt = null,
                                            modifiedAt = null
                                        ),
                                        note("s4", "Note 2", folderPath = "a/sub", createdAt = 90, modifiedAt = 10)
                                    )
                            )
                        ),
                    notes =
                        listOf(
                            note("a1", "Zebra", folderPath = "a", createdAt = 10, modifiedAt = 300),
                            note("a2", "alpha", folderPath = "a", createdAt = 40, modifiedAt = null),
                            note("a3", "Note 1", folderPath = "a", createdAt = 30, modifiedAt = 200)
                        )
                ),
                FolderNode(folder = folder("b", "Beta"), children = emptyList(), notes = emptyList())
            ),
        rootNotes =
            listOf(
                note("r1", "Root 10", createdAt = 5, modifiedAt = 100),
                note("r2", "Root 2", createdAt = 15, modifiedAt = 500),
                note("r3", "Root 2", createdAt = 15, modifiedAt = 500)
            ),
        unplacedNotes =
            listOf(
                note("u1", "Orphan 10", folderPath = "missing", createdAt = 1, modifiedAt = 40),
                note("u2", "Orphan 2", folderPath = "missing", createdAt = 2, modifiedAt = 10)
            ),
        noteCount = 12
    )

    @Test
    fun expandCollapseReusesCachedSortedSlicesWithoutResortingExpandedFolders() {
        val outline =
            VaultOutline.build(
                folders = listOf(folder("a", "Alpha"), folder("b", "Beta"), folder("c", "Gamma")),
                notes =
                    listOf(
                        note("r1", "Root 2", folderPath = null),
                        note("r2", "Root 1", folderPath = null),
                        note("a1", "Alpha 3", folderPath = "a"),
                        note("a2", "Alpha 1", folderPath = "a"),
                        note("a3", "Alpha 2", folderPath = "a"),
                        note("b1", "Beta 3", folderPath = "b"),
                        note("b2", "Beta 1", folderPath = "b"),
                        note("b3", "Beta 2", folderPath = "b"),
                        note("c1", "Gamma 2", folderPath = "c"),
                        note("c2", "Gamma 1", folderPath = "c")
                    ),
                nameComparator = cmp
            )
        val comparisons = AtomicInteger(0)
        val counting =
            Comparator<String> { left, right ->
                comparisons.incrementAndGet()
                cmp.compare(left, right)
            }

        outline.browseRows(expanded = setOf("a"), sort = BrowseSort.NAME_ASCENDING, nameComparator = counting)
        assertTrue("First expand must sort folder a and root notes", comparisons.get() > 0)

        comparisons.set(0)
        outline.browseRows(expanded = setOf("a", "b"), sort = BrowseSort.NAME_ASCENDING, nameComparator = counting)
        val sortedOnlyB = comparisons.get()
        val expectedBComparisons = AtomicInteger(0)
        val expectedCounting =
            Comparator<String> { left, right ->
                expectedBComparisons.incrementAndGet()
                cmp.compare(left, right)
            }
        BrowseSort.NAME_ASCENDING.sorted(outline.node("b")!!.notes, expectedCounting)
        assertEquals("Expanding b must only sort b, not a or rootNotes", expectedBComparisons.get(), sortedOnlyB)

        comparisons.set(0)
        outline.browseRows(expanded = setOf("a"), sort = BrowseSort.NAME_ASCENDING, nameComparator = counting)
        assertEquals("Collapsing b must perform zero comparisons", 0, comparisons.get())

        outline.browseRows(expanded = setOf("a", "b"), sort = BrowseSort.NAME_ASCENDING, nameComparator = counting)
        assertEquals("Re-expanding b must reuse cached slice", 0, comparisons.get())

        val nodeA = outline.node("a")!!
        nodeA.sortedNotes(sort = BrowseSort.NAME_ASCENDING, nameComparator = counting)
        assertEquals("FolderNode.sortedNotes must share cache with browseRows", 0, comparisons.get())

        outline.browseRows(expanded = setOf("a", "b"), sort = BrowseSort.NAME_DESCENDING, nameComparator = counting)
        assertTrue("Switching to NAME_DESCENDING must sort", comparisons.get() > 0)

        comparisons.set(0)
        outline.browseRows(expanded = setOf("a", "b"), sort = BrowseSort.NAME_ASCENDING, nameComparator = counting)
        assertEquals("Switching back to NAME_ASCENDING must hit cache", 0, comparisons.get())
    }

    @Test
    fun sortedNotesAndDepthTransitionsReuseSortedNotesWithoutResorting() {
        val outline =
            VaultOutline.build(
                folders = listOf(folder("work", "Work"), folder("work/q1", "Q1", parent = "work")),
                notes =
                    listOf(
                        note("n3", "Note 10", folderPath = "work/q1"),
                        note("n1", "Note 1", folderPath = "work/q1"),
                        note("n2", "Note 2", folderPath = "work/q1")
                    ),
                nameComparator = cmp
            )
        val comparisons = AtomicInteger(0)
        val counting =
            Comparator<String> { left, right ->
                comparisons.incrementAndGet()
                cmp.compare(left, right)
            }

        val work = outline.node("work")!!
        val q1 = outline.node("work/q1")!!
        assertEquals(
            listOf("n1", "n2", "n3"),
            q1.sortedNotes(BrowseSort.NAME_ASCENDING, counting).map { it.id }
        )
        assertTrue("Initial sortedNotes call must sort", comparisons.get() > 0)

        comparisons.set(0)
        val atDepthTwo = outline.browseRows(setOf("work", "work/q1"), BrowseSort.NAME_ASCENDING, counting)
        assertEquals("NO_DEPTH -> depth 2 must reuse sorted notes without re-sorting", 0, comparisons.get())
        val depthTwoNotes = atDepthTwo.filter { it.kind is BrowseRow.Kind.Note }
        assertEquals(listOf("note:n1", "note:n2", "note:n3"), depthTwoNotes.map { it.id })
        assertEquals(listOf(2, 2, 2), depthTwoNotes.map { it.depth })

        val atDepthOne = work.browseRows(setOf("work/q1"), BrowseSort.NAME_ASCENDING, counting)
        assertEquals("depth 2 -> depth 1 must reuse sorted notes without re-sorting", 0, comparisons.get())
        val depthOneNotes = atDepthOne.filter { it.kind is BrowseRow.Kind.Note }
        assertEquals(listOf("note:n1", "note:n2", "note:n3"), depthOneNotes.map { it.id })
        assertEquals(listOf(1, 1, 1), depthOneNotes.map { it.depth })

        val backToDepthTwo = outline.browseRows(setOf("work", "work/q1"), BrowseSort.NAME_ASCENDING, counting)
        assertEquals("depth 1 -> depth 2 must reuse sorted notes without re-sorting", 0, comparisons.get())
        val backNotes = backToDepthTwo.filter { it.kind is BrowseRow.Kind.Note }
        assertEquals(listOf("note:n1", "note:n2", "note:n3"), backNotes.map { it.id })
        assertEquals(listOf(2, 2, 2), backNotes.map { it.depth })
    }

    @Test
    fun nameOrderFinderForCachesPerLocaleWithoutEvictionAndOverridesDefaultLocale() {
        val builtLocales = ArrayList<Locale>()
        val cache =
            NameOrder.LocaleComparatorCache { locale ->
                builtLocales.add(locale)
                Comparator { left, right ->
                    val collator = Collator.getInstance(locale)
                    val primary = collator.compare(left, right)
                    if (primary != 0) primary else left.compareTo(right)
                }
            }
        val originalLocale = Locale.getDefault()
        try {
            Locale.setDefault(Locale.US)
            val usFirst = cache.forLocale(Locale.US)
            val svFirst = cache.forLocale(Locale.forLanguageTag("sv"))
            val usSecond = cache.forLocale(Locale.US)
            assertSame("Interleaved locale lookup must not evict prior locale", usFirst, usSecond)
            assertNotSame("Distinct locales must hold distinct comparators", usFirst, svFirst)
            assertEquals(listOf(Locale.US, Locale.forLanguageTag("sv")), builtLocales)

            assertTrue("Explicit sv comparator must override Locale.US default", svFirst.compare("zebra", "äpple") < 0)
            assertTrue("Explicit US comparator must preserve US order", usFirst.compare("äpple", "zebra") < 0)

            val sv = Locale.forLanguageTag("sv")
            assertSame(NameOrder.finderFor(sv), NameOrder.resolve(NameOrder.finder, sv))
            assertSame(cmp, NameOrder.resolve(cmp, sv))
        } finally {
            Locale.setDefault(originalLocale)
        }
    }

    @Test
    fun customComparatorAndRuntimeLocaleChangeNeverReturnStaleCachedOrder() {
        val outline =
            VaultOutline.build(
                folders = listOf(folder("work", "Work")),
                notes =
                    listOf(
                        note("n1", "äpple", folderPath = "work"),
                        note("n2", "zebra", folderPath = "work"),
                        note("n3", "apple", folderPath = "work")
                    ),
                nameComparator = cmp
            )
        val reverseCmp = Comparator<String> { left, right -> cmp.compare(right, left) }

        val ascIds =
            outline.browseRows(setOf("work"), BrowseSort.NAME_ASCENDING, cmp)
                .filter { it.kind is BrowseRow.Kind.Note }
                .map { it.id }
        val customIds =
            outline.browseRows(setOf("work"), BrowseSort.NAME_ASCENDING, reverseCmp)
                .filter { it.kind is BrowseRow.Kind.Note }
                .map { it.id }
        assertEquals(ascIds.reversed(), customIds)

        val localeSensitiveComparator =
            Comparator<String> { left, right ->
                val collator = Collator.getInstance(Locale.getDefault())
                val primary = collator.compare(left, right)
                if (primary != 0) primary else left.compareTo(right)
            }
        val originalLocale = Locale.getDefault()
        try {
            Locale.setDefault(Locale.US)
            val usOrder =
                outline.browseRows(setOf("work"), BrowseSort.NAME_ASCENDING, localeSensitiveComparator)
                    .filter { it.kind is BrowseRow.Kind.Note }
                    .map { it.id }
            assertEquals(listOf("note:n3", "note:n1", "note:n2"), usOrder)

            Locale.setDefault(Locale.forLanguageTag("sv"))
            val svOrder =
                outline.browseRows(setOf("work"), BrowseSort.NAME_ASCENDING, localeSensitiveComparator)
                    .filter { it.kind is BrowseRow.Kind.Note }
                    .map { it.id }
            assertEquals(listOf("note:n3", "note:n2", "note:n1"), svOrder)
        } finally {
            Locale.setDefault(originalLocale)
        }
    }

    @Test
    fun populatedCachePreservesDataClassEqualityAndFreshCopyCache() {
        val folders = listOf(folder("work", "Work"))
        val notes = listOf(note("n2", "B", folderPath = "work"), note("n1", "A", folderPath = "work"))
        val warmed = VaultOutline.build(folders, notes, nameComparator = cmp)
        val cold = VaultOutline.build(folders, notes, nameComparator = cmp)

        warmed.browseRows(setOf("work"), BrowseSort.NAME_ASCENDING, cmp)
        assertEquals(cold, warmed)
        assertEquals(cold.hashCode(), warmed.hashCode())

        val workNode = warmed.node("work")!!
        val copied =
            workNode.copy(
                notes =
                    listOf(
                        note("n3", "Z", folderPath = "work"),
                        note("n4", "C", folderPath = "work")
                    )
            )
        assertEquals(listOf("n4", "n3"), copied.sortedNotes(BrowseSort.NAME_ASCENDING, cmp).map { it.id })
    }

    @Test
    fun concurrentBrowseRowsCallsAreThreadSafeAndDeterministic() {
        val folders = (0 until 12).map { idx -> folder("f$idx", "Folder $idx") }
        val notes =
            (0 until 360).map { idx ->
                note(
                    id = "n$idx",
                    title = "Note ${(idx * 37) % 360}",
                    folderPath = if (idx % 13 == 0) null else "f${idx % 12}",
                    createdAt = (idx * 17L) % 500L,
                    modifiedAt = (idx * 29L) % 500L
                )
            }
        val outline = VaultOutline.build(folders, notes, nameComparator = cmp)
        val expandedSets =
            listOf(
                setOf("f0", "f2", "f4", "f6"),
                setOf("f1", "f3", "f5", "f7", "f9"),
                folders.map { it.path }.toSet()
            )
        val expectedByKey =
            BrowseSort.entries.flatMap { sort ->
                expandedSets.map { expanded -> (sort to expanded) to referenceBrowseRows(outline, expanded, sort, cmp) }
            }.toMap()

        val threadCount = 8
        val pool = Executors.newFixedThreadPool(threadCount)
        val startGate = CountDownLatch(1)
        try {
            val futures =
                (0 until threadCount).map { worker ->
                    pool.submit(
                        Callable {
                            startGate.await()
                            repeat(24) { step ->
                                val sort = BrowseSort.entries[(worker + step) % BrowseSort.entries.size]
                                val expanded = expandedSets[(worker + step) % expandedSets.size]
                                val actual = outline.browseRows(expanded = expanded, sort = sort, nameComparator = cmp)
                                assertEquals(expectedByKey.getValue(sort to expanded), actual)
                            }
                            true
                        }
                    )
                }
            startGate.countDown()
            for (future in futures) {
                assertTrue(future.get())
            }
        } finally {
            pool.shutdownNow()
        }
    }

    private fun referenceBrowseRows(
        outline: VaultOutline,
        expanded: Set<String>,
        sort: BrowseSort,
        nameComparator: Comparator<String>
    ): List<BrowseRow> {
        val out = ArrayList<BrowseRow>()
        appendReferenceRows(sort.sortedFolders(outline.roots), 0, expanded, sort, nameComparator, out)
        for (note in sort.sorted(outline.rootNotes, nameComparator)) {
            out.add(BrowseRow.note(note, depth = 0))
        }
        return out
    }

    private fun referenceFolderRows(
        children: List<FolderNode>,
        expanded: Set<String>,
        sort: BrowseSort,
        nameComparator: Comparator<String>
    ): List<BrowseRow> {
        val out = ArrayList<BrowseRow>()
        appendReferenceRows(sort.sortedFolders(children), 0, expanded, sort, nameComparator, out)
        return out
    }

    private fun appendReferenceRows(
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
            appendReferenceRows(sort.sortedFolders(node.children), depth + 1, expanded, sort, nameComparator, out)
            for (note in sort.sorted(node.notes, nameComparator)) {
                out.add(BrowseRow.note(note, depth = depth + 1))
            }
        }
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
