import Foundation
import MemryCore
import SwiftUI
import Synchronization
import Testing

@testable import Memry

// Covers lazy `NoteRowDetailCache` invalidation, memoized `VaultOutline`
// browse/search row parity and invalidation, `CoreVaultSearch` deduplication,
// vault-switch teardown and background reindex executor routing.

private final class DynamicNotesReader: NotesReading, @unchecked Sendable {
    private let state = Mutex<(folders: [FolderSummary], notes: [NoteSummary], details: [NoteListDetail])>(([], [], []))

    init(
        folders: [FolderSummary] = [],
        notes: [NoteSummary] = [],
        details: [NoteListDetail] = []
    ) {
        state.withLock { $0 = (folders, notes, details) }
    }

    func set(folders: [FolderSummary]? = nil, notes: [NoteSummary]? = nil, details: [NoteListDetail]? = nil) {
        state.withLock { current in
            if let folders { current.folders = folders }
            if let notes { current.notes = notes }
            if let details { current.details = details }
        }
    }

    func folders() async throws -> [FolderSummary] { state.withLock { $0.folders } }
    func list() async throws -> [NoteSummary] { state.withLock { $0.notes } }
    func listDetails() async throws -> [NoteListDetail] { state.withLock { $0.details } }
    func read(id _: String) async throws -> NoteDetail? { nil }
}

private func makeFolder(_ path: String, parent: String? = nil) -> FolderSummary {
    FolderSummary(
        path: path,
        parentPath: parent,
        name: path.split(separator: "/").last.map(String.init) ?? path,
        icon: nil
    )
}

private func makeNote(
    _ id: String,
    _ title: String,
    folder: String? = nil,
    created: Int64? = nil,
    modified: Int64? = nil
) -> NoteSummary {
    NoteSummary(
        id: id,
        title: title,
        folderPath: folder,
        emoji: nil,
        createdAt: created,
        modifiedAt: modified,
        aliases: []
    )
}

private func makeDetail(_ id: String, text: String, tags: [String] = []) -> NoteListDetail {
    NoteListDetail(
        noteId: id,
        preview: [InlineRun(text: text, marks: [], markAttrs: [:], target: nil)],
        tags: tags
    )
}

/// Independent reference implementation mirroring pre-optimization `BrowseSort`
/// and `VaultOutline.browseRows` / `searchRows` for exact-parity assertions.
private enum ReferenceBrowse {
    static func sorted(_ notes: [NoteSummary], by sort: BrowseSort) -> [NoteSummary] {
        switch sort {
        case .nameAscending:
            return notes.sorted { $0.title.localizedStandardCompare($1.title) == .orderedAscending }
        case .nameDescending:
            return notes.sorted { $0.title.localizedStandardCompare($1.title) == .orderedDescending }
        case .modifiedNewest:
            return byInstant(notes, \.modifiedAt, newestFirst: true)
        case .modifiedOldest:
            return byInstant(notes, \.modifiedAt, newestFirst: false)
        case .createdNewest:
            return byInstant(notes, \.createdAt, newestFirst: true)
        case .createdOldest:
            return byInstant(notes, \.createdAt, newestFirst: false)
        }
    }

    private static func byInstant(
        _ notes: [NoteSummary],
        _ keyPath: KeyPath<NoteSummary, Int64?>,
        newestFirst: Bool
    ) -> [NoteSummary] {
        notes.sorted { lhs, rhs in
            switch (lhs[keyPath: keyPath], rhs[keyPath: keyPath]) {
            case let (a?, b?): newestFirst ? a > b : a < b
            case (.some, .none): true
            case (.none, _): false
            }
        }
    }

    static func browseRows(outline: VaultOutline, expanded: Set<String>, sort: BrowseSort) -> [BrowseRow] {
        let sortedRoots = sort == .nameDescending ? Array(outline.roots.reversed()) : outline.roots
        return rows(of: sortedRoots, depth: 0, expanded: expanded, sort: sort)
            + sorted(outline.rootNotes, by: sort).map { BrowseRow.note($0, depth: 0) }
    }

    private static func rows(
        of nodes: [FolderNode],
        depth: Int,
        expanded: Set<String>,
        sort: BrowseSort
    ) -> [BrowseRow] {
        nodes.flatMap { node -> [BrowseRow] in
            let isExpanded = expanded.contains(node.folder.path)
            let row = BrowseRow(
                kind: .folder(
                    path: node.folder.path,
                    icon: node.folder.icon,
                    iconColor: node.folder.iconColor,
                    noteCount: node.notes.count,
                    hasContents: !node.children.isEmpty || !node.notes.isEmpty,
                    isExpanded: isExpanded
                ),
                title: node.title,
                isPlaceholderTitle: node.isPlaceholderTitle,
                depth: depth
            )
            guard isExpanded else { return [row] }
            let children = sort == .nameDescending ? Array(node.children.reversed()) : node.children
            return [row]
                + rows(of: children, depth: depth + 1, expanded: expanded, sort: sort)
                + sorted(node.notes, by: sort).map { BrowseRow.note($0, depth: depth + 1) }
        }
    }

    static func searchRows(outline: VaultOutline, query: String, sort: BrowseSort) -> [BrowseRow] {
        let needle = query.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !needle.isEmpty else { return [] }
        let matches = outline.allNotes.filter {
            $0.title.range(of: needle, options: [.caseInsensitive, .diacriticInsensitive]) != nil
        }
        return sorted(matches, by: sort).map { BrowseRow.note($0, depth: 0) }
    }
}

@MainActor
@Suite("Lazy NoteRowDetail cache", .serialized)
struct NoteRowDetailCacheTests {
    @Test("loadDetails formats zero rows eagerly and caches visible row lookups")
    func lazyFormatAndCacheHit() async throws {
        let details = (0 ..< 200).map { i in
            makeDetail("n\(i)", text: "Preview #ios [[Roadmap]] \(i)", tags: ["ios", "perf", "extra"])
        }
        let reader = DynamicNotesReader(details: details)
        let model = VaultBrowseViewModel(reader: reader)

        await model.loadDetails()
        #expect(model.detailsRevision == 1)
        #expect(model.detailCache.misses == 0, "loadDetails must not eagerly build AttributedStrings")
        #expect(model.detailCache.hits == 0)

        let first = try #require(model.detail(for: "n42"))
        #expect(String(first.preview.characters) == "Preview #ios Roadmap 42")
        #expect(first.tags == ["ios", "perf"])
        #expect(model.detailCache.misses == 1)
        #expect(model.detailCache.hits == 0)

        let second = try #require(model.detail(for: "n42"))
        #expect(String(second.preview.characters) == "Preview #ios Roadmap 42")
        #expect(model.detailCache.misses == 1)
        #expect(model.detailCache.hits == 1)
    }

    @Test("unchanged reindex keeps detailsRevision stable and preserves cache hits")
    func unchangedReindexDoesNotInvalidate() async {
        let reader = DynamicNotesReader(details: [makeDetail("n1", text: "Alpha", tags: ["work"])])
        let model = VaultBrowseViewModel(reader: reader)

        await model.loadDetails()
        _ = model.detail(for: "n1")
        let revisionAfterFirst = model.detailsRevision

        await model.loadDetails()
        #expect(model.detailsRevision == revisionAfterFirst)
        _ = model.detail(for: "n1")
        #expect(model.detailCache.misses == 1)
        #expect(model.detailCache.hits == 1)
    }

    @Test("snippet, tags, removal, title and modifiedAt changes invalidate without stale output")
    func invalidatesOnSnippetTagsRemovalTitleAndModifiedAt() async throws {
        let reader = DynamicNotesReader(
            notes: [
                makeNote("n1", "Original title", modified: 1_700_000_000_000),
                makeNote("n2", "Sibling note", modified: 1_700_000_060_000),
            ],
            details: [
                makeDetail("n1", text: "Old snippet", tags: ["alpha"]),
                makeDetail("n2", text: "Sibling snippet", tags: ["beta"]),
            ]
        )
        let model = VaultBrowseViewModel(reader: reader)
        await model.loadIfNeeded()
        await model.loadDetails()

        let d1Before = try #require(model.detail(for: "n1"))
        let d2Before = try #require(model.detail(for: "n2"))
        #expect(String(d1Before.preview.characters) == "Old snippet")
        #expect(d1Before.tags == ["alpha"])
        #expect(String(d2Before.preview.characters) == "Sibling snippet")
        #expect(model.detailCache.misses == 2)

        // Snippet changes on n1 only; n2 stays cached.
        reader.set(details: [
            makeDetail("n1", text: "Updated snippet with [[Link]]", tags: ["alpha"]),
            makeDetail("n2", text: "Sibling snippet", tags: ["beta"]),
        ])
        await model.loadDetails()
        let d1Snippet = try #require(model.detail(for: "n1"))
        let d2After = try #require(model.detail(for: "n2"))
        #expect(String(d1Snippet.preview.characters) == "Updated snippet with Link")
        #expect(String(d2After.preview.characters) == "Sibling snippet")
        #expect(model.detailCache.misses == 3, "only changed note re-formatted")
        #expect(model.detailCache.hits == 1, "unchanged sibling hit cache")

        // Tags change on n1.
        reader.set(details: [
            makeDetail("n1", text: "Updated snippet with [[Link]]", tags: ["gamma", "delta"]),
            makeDetail("n2", text: "Sibling snippet", tags: ["beta"]),
        ])
        await model.loadDetails()
        let d1Tags = try #require(model.detail(for: "n1"))
        #expect(d1Tags.tags == ["gamma", "delta"])

        // Detail removed for n1.
        reader.set(details: [makeDetail("n2", text: "Sibling snippet", tags: ["beta"])])
        await model.loadDetails()
        #expect(model.detail(for: "n1") == nil)

        // Title and modifiedAt change on refresh.
        let newModified: Int64 = 1_735_000_000_000
        reader.set(notes: [
            makeNote("n1", "Renamed title", modified: newModified),
            makeNote("n2", "Sibling note", modified: 1_700_000_060_000),
        ])
        await model.refresh()
        let outline = try #require(model.outline)
        let n1Row = outline.browseRows(expanded: [], sort: .nameAscending).first { $0.id == "note:n1" }
        #expect(n1Row?.title == "Renamed title")
        if case let .note(summary) = n1Row?.kind {
            #expect(summary.modifiedAt == newModified)
            #expect(NoteRowDetail.date(summary.modifiedAt) != NoteRowDetail.date(1_700_000_000_000))
        } else {
            Issue.record("expected note row for n1")
        }
    }

    @Test("overlapping loadDetails calls drop stale out-of-order results")
    func overlappingLoadDetailsDropsStaleResult() async throws {
        final class GatedDetailsReader: NotesReading, @unchecked Sendable {
            private let callCount = Mutex(0)
            let firstEntered: AsyncStream<Void>
            private let firstEnteredCont: AsyncStream<Void>.Continuation
            private let firstRelease: AsyncStream<Void>
            private let firstReleaseCont: AsyncStream<Void>.Continuation

            init() {
                (firstEntered, firstEnteredCont) = AsyncStream<Void>.makeStream()
                (firstRelease, firstReleaseCont) = AsyncStream<Void>.makeStream()
            }

            func releaseFirst() {
                firstReleaseCont.yield()
                firstReleaseCont.finish()
            }

            func folders() async throws -> [FolderSummary] { [] }
            func list() async throws -> [NoteSummary] { [] }
            func read(id _: String) async throws -> NoteDetail? { nil }

            func listDetails() async throws -> [NoteListDetail] {
                let n = callCount.withLock { c -> Int in
                    c += 1
                    return c
                }
                if n == 1 {
                    firstEnteredCont.yield()
                    firstEnteredCont.finish()
                    for await _ in firstRelease { break }
                    return [
                        makeDetail("n1", text: "Stale snippet", tags: ["old"]),
                        makeDetail("n2", text: "Should be gone", tags: ["stale"]),
                    ]
                }
                return [
                    makeDetail("n1", text: "Fresh snippet", tags: ["new"]),
                ]
            }
        }

        let reader = GatedDetailsReader()
        let model = VaultBrowseViewModel(reader: reader)

        let older = Task { await model.loadDetails() }
        for await _ in reader.firstEntered { break }

        // Newer call finishes while older call is still suspended.
        await model.loadDetails()
        #expect(String(try #require(model.detail(for: "n1")).preview.characters) == "Fresh snippet")
        #expect(model.detail(for: "n2") == nil)

        // Older call now returns stale data and must be ignored.
        reader.releaseFirst()
        await older.value

        let current = try #require(model.detail(for: "n1"))
        #expect(String(current.preview.characters) == "Fresh snippet")
        #expect(current.tags == ["new"])
        #expect(model.detail(for: "n2") == nil)
    }

    @Test("changing accent palette invalidates cached wiki-link preview ink")
    func accentChangeInvalidatesCachedDetail() async throws {
        let original = AccentRuntime.palette
        defer { AccentRuntime.set(original) }

        AccentRuntime.set(AccentColor.palette(for: "#f97316"))
        let reader = DynamicNotesReader(details: [makeDetail("n1", text: "See [[Roadmap]]")])
        let model = VaultBrowseViewModel(reader: reader)
        await model.loadDetails()

        let first = try #require(model.detail(for: "n1"))
        #expect(model.detailCache.misses == 1)
        #expect(model.detailCache.hits == 0)

        // Same accent hits cache.
        _ = model.detail(for: "n1")
        #expect(model.detailCache.hits == 1)

        // Changing accent invalidates the cached entry immediately.
        AccentRuntime.set(AccentColor.palette(for: "#6366f1"))
        let updated = try #require(model.detail(for: "n1"))
        #expect(model.detailCache.misses == 2)
        #expect(String(updated.preview.characters) == String(first.preview.characters))
        let firstLink = first.preview.runs.first { String(first.preview[$0.range].characters) == "Roadmap" }
        let updatedLink = updated.preview.runs.first { String(updated.preview[$0.range].characters) == "Roadmap" }
        let firstColor = try #require(firstLink?.foregroundColor)
        let updatedColor = try #require(updatedLink?.foregroundColor)
        let expectedHex = AccentColor.hex(of: AccentColor.palette(for: "#6366f1").ink.color)
        #expect(AccentColor.hex(of: updatedColor) == expectedHex)
        #expect(AccentColor.hex(of: updatedColor) != AccentColor.hex(of: firstColor))
    }
}

@Suite("Memoized VaultOutline browse and search rows")
struct VaultOutlineMemoizationTests {
    private static func richOutline() -> VaultOutline {
        VaultOutline.build(
            folders: [
                makeFolder("Work"),
                makeFolder("Work/Specs", parent: "Work"),
                makeFolder("Archive"),
            ],
            notes: [
                makeNote("n1", "Note 2", created: 100, modified: 500),
                makeNote("n2", "Note 10", created: 200, modified: 400),
                makeNote("n3", "Note 1", created: 300, modified: nil),
                makeNote("n4", "Törbel field notes", folder: "Work", created: 400, modified: 700),
                makeNote("n5", "café menu", folder: "Work", created: nil, modified: 600),
                makeNote("n6", "cafe\u{0301} checklist", folder: "Work/Specs", created: 500, modified: 300),
                makeNote("n7", "straße map", folder: "Archive", created: 600, modified: 200),
                makeNote("n8", "a-b hyphen", created: 700, modified: 800),
                makeNote("n9", "a b space", created: 800, modified: 100),
                makeNote("n10", "ab compact", created: 900, modified: 900),
                makeNote("n11", "日本語メモ", folder: "Derived/Sub", created: 50, modified: 50),
                makeNote("n12", "", created: 25, modified: 25),
            ]
        )
    }

    @Test("browseRows matches baseline across every sort mode and folder expansion state")
    func browseRowsExactParityAcrossAllSortsAndExpansions() {
        let outline = Self.richOutline()
        let expansions: [Set<String>] = [
            [],
            ["Work"],
            ["Work", "Work/Specs"],
            ["Work", "Archive", "Derived", "Derived/Sub"],
        ]
        for sort in BrowseSort.allCases {
            for expanded in expansions {
                let actual = outline.browseRows(expanded: expanded, sort: sort)
                let expected = ReferenceBrowse.browseRows(outline: outline, expanded: expanded, sort: sort)
                #expect(actual == expected, "mismatch for sort=\(sort) expanded=\(expanded)")
            }
        }
    }

    @Test("searchRows matches baseline across ASCII, diacritic and non-ASCII queries and all sort modes")
    func searchRowsExactParity() {
        let outline = Self.richOutline()
        let queries = ["note", "torbel", "törbel", "cafe", "café", "ß", "ss", "日本語", "a-b", "   ", "missing"]
        for sort in BrowseSort.allCases {
            for query in queries {
                let actual = outline.searchRows(query: query, sort: sort)
                let expected = ReferenceBrowse.searchRows(outline: outline, query: query, sort: sort)
                #expect(actual == expected, "search mismatch for query=\(query) sort=\(sort)")
            }
        }
    }

    @Test("searchRows rejects half-expansion false positives on multi-byte Unicode folds")
    func searchRowsRejectsMultiByteFoldHalfExpansions() {
        let outline = VaultOutline.build(
            folders: [],
            notes: [
                makeNote("strasse", "straße"),
                makeNote("asse", "aße"),
                makeNote("file", "ﬁle"),
                makeNote("stop", "ﬆop"),
                makeNote("torbel", "Törbel"),
                makeNote("cafe1", "café"),
                makeNote("cafe2", "cafe\u{0301}"),
            ]
        )
        let queries = ["as", "se", "s", "ss", "il", "fi", "top", "st", "torbel", "cafe"]
        for sort in BrowseSort.allCases {
            for query in queries {
                let actual = outline.searchRows(query: query, sort: sort)
                let expected = ReferenceBrowse.searchRows(outline: outline, query: query, sort: sort)
                #expect(actual == expected, "half-expansion mismatch for query=\(query) sort=\(sort)")
            }
        }
        #expect(outline.searchRows(query: "as", sort: .nameAscending).isEmpty)
        #expect(outline.searchRows(query: "se", sort: .nameAscending).isEmpty)
        #expect(outline.searchRows(query: "s", sort: .nameAscending).map(\.id).contains("note:asse") == false)
        #expect(outline.searchRows(query: "il", sort: .nameAscending).isEmpty)
        #expect(outline.searchRows(query: "top", sort: .nameAscending).isEmpty)
        #expect(outline.searchRows(query: "torbel", sort: .nameAscending).map(\.id) == ["note:torbel"])
        #expect(Set(outline.searchRows(query: "cafe", sort: .nameAscending).map(\.id)) == ["note:cafe1", "note:cafe2"])
    }

    @Test("browseRows hits cache on repeated renders and invalidates on insert, rename, delete and sort change")
    func memoizationHitAndInvalidation() {
        let initialNotes = [
            makeNote("n1", "Alpha", folder: "Work", modified: 100),
            makeNote("n2", "Beta", modified: 200),
        ]
        let outline = VaultOutline.build(folders: [makeFolder("Work")], notes: initialNotes)

        let first = outline.browseRows(expanded: ["Work"], sort: .nameAscending)
        let second = outline.browseRows(expanded: ["Work"], sort: .nameAscending)
        #expect(first == second)
        #expect(outline.rowCache.browseMisses == 1)
        #expect(outline.rowCache.browseHits == 1)

        // Sort change misses and reorders.
        let desc = outline.browseRows(expanded: ["Work"], sort: .nameDescending)
        #expect(desc == ReferenceBrowse.browseRows(outline: outline, expanded: ["Work"], sort: .nameDescending))
        #expect(outline.rowCache.browseMisses == 2)

        // Insert builds a new snapshot whose rows include the inserted note.
        let inserted = VaultOutline.build(
            folders: [makeFolder("Work")],
            notes: initialNotes + [makeNote("n3", "Aardvark", modified: 300)]
        )
        let afterInsert = inserted.browseRows(expanded: ["Work"], sort: .nameAscending)
        #expect(afterInsert.map(\.id) == ["folder:Work", "note:n1", "note:n3", "note:n2"])

        // Rename updates order.
        let renamed = VaultOutline.build(
            folders: [makeFolder("Work")],
            notes: [makeNote("n1", "Alpha", folder: "Work", modified: 100), makeNote("n2", "AAA", modified: 200)]
        )
        #expect(renamed.browseRows(expanded: ["Work"], sort: .nameAscending).map(\.id) == ["folder:Work", "note:n1", "note:n2"])
        #expect(renamed.browseRows(expanded: ["Work"], sort: .nameAscending).last?.title == "AAA")

        // Delete removes the note.
        let deleted = VaultOutline.build(
            folders: [makeFolder("Work")],
            notes: [makeNote("n1", "Alpha", folder: "Work", modified: 100)]
        )
        #expect(deleted.browseRows(expanded: ["Work"], sort: .nameAscending).map(\.id) == ["folder:Work", "note:n1"])
    }

    @MainActor
    @Test("VaultBrowseViewModel.refresh preserves warm outline cache when vault snapshot is unchanged")
    func refreshPreservesCacheWhenUnchanged() async throws {
        let reader = DynamicNotesReader(
            folders: [makeFolder("Work")],
            notes: [makeNote("n1", "Alpha", modified: 100)]
        )
        let model = VaultBrowseViewModel(reader: reader)
        await model.loadIfNeeded()
        let before = try #require(model.outline)
        _ = before.browseRows(expanded: [], sort: .nameAscending)
        #expect(before.rowCache.browseMisses == 1)

        await model.refresh()
        let afterSame = try #require(model.outline)
        _ = afterSame.browseRows(expanded: [], sort: .nameAscending)
        #expect(afterSame.rowCache.browseHits == 1, "unchanged refresh keeps warm cache")

        reader.set(notes: [makeNote("n1", "Alpha", modified: 100), makeNote("n2", "Beta", modified: 200)])
        await model.refresh()
        let afterChange = try #require(model.outline)
        #expect(afterChange.browseRows(expanded: [], sort: .nameAscending).map(\.id) == ["folder:Work", "note:n1", "note:n2"])
    }
}

@MainActor
@Suite("CoreVaultSearch deduplication, teardown and background reindex", .serialized)
final class CoreVaultSearchLifecycleTests {
    private let hub = CoreEvents()
    private let root: URL
    private let files: VaultFiles
    private let opener: CoreVaultOpener
    private let executor = CoreExecutor(label: "search-lifecycle-tests")

    init() {
        root = URL(fileURLWithPath: NSTemporaryDirectory(), isDirectory: true)
            .appendingPathComponent("search-lifecycle-\(UUID().uuidString)", isDirectory: true)
        files = VaultFiles(emitter: hub.emitter, root: root)
        opener = CoreVaultOpener(files: files, executor: executor)
    }

    deinit {
        try? FileManager.default.removeItem(at: root)
    }

    @Test("VaultSearchSession opens CoreVaultSearch once per vault and shares it across scopes")
    func deduplicatesSearchAndBrowsePerVault() async throws {
        let vault = try await opener.open("dedup-0123456789abcd")
        let session = VaultSearchSession()

        let first = session.resolve(vault: vault, executor: executor, reindexExecutor: .background)
        let second = session.resolve(vault: vault, executor: executor, reindexExecutor: .background)

        let s1 = try #require(first.search)
        let s2 = try #require(second.search)
        #expect(session.searchOpenAttempts == 1)
        #expect(s1.search === s2.search)
        #expect(first.browse === second.browse)
        #expect((first.browse.searcher as? CoreVaultSearch)?.search === s1.search)

        // SharedVaultSearch.shared(nil) must never retry opening a failed index.
        #expect(SharedVaultSearch.shared(nil).resolve(vault: vault, executor: executor) == nil)
    }

    @Test("switching vaults or releasing session tears down previous CoreVaultSearch and browse model")
    func vaultSwitchReleasesPreviousSearchHandle() async throws {
        let vaultA = try await opener.open("switch-a-0123456789a")
        let vaultB = try await opener.open("switch-b-0123456789b")
        let session = VaultSearchSession()

        weak var weakSearchA: Search?
        weak var weakBrowseA: VaultBrowseViewModel?
        do {
            let resolvedA = session.resolve(vault: vaultA, executor: executor, reindexExecutor: .background)
            weakSearchA = try #require(resolvedA.search).search
            weakBrowseA = resolvedA.browse
            #expect(weakSearchA != nil)
            #expect(weakBrowseA != nil)
        }

        // Switching to vaultB must release vaultA's CoreVaultSearch and browse model immediately.
        weak var weakSearchB: Search?
        weak var weakBrowseB: VaultBrowseViewModel?
        do {
            let resolvedB = session.resolve(vault: vaultB, executor: executor, reindexExecutor: .background)
            weakSearchB = try #require(resolvedB.search).search
            weakBrowseB = resolvedB.browse
            #expect(session.searchOpenAttempts == 2)
        }
        #expect(weakSearchA == nil, "previous vault's Search handle must be released on vault switch")
        #expect(weakBrowseA == nil, "previous vault's browse model must be released on vault switch")
        #expect(weakSearchB != nil)

        session.release()
        #expect(weakSearchB == nil, "session.release must drop active Search handle")
        #expect(weakBrowseB == nil, "session.release must drop active browse model")
    }

    @Test("CoreVaultSearch.reindex routes through background executor and never blocks on foreground queue")
    func reindexRunsOnBackgroundExecutor() async throws {
        let vault = try await opener.open("bg-reindex-012345678")
        let defaultSearch = try CoreVaultSearch(vault: vault, executor: .shared)
        #expect(defaultSearch.reindexExecutor === CoreExecutor.background)

        let foreground = CoreExecutor(label: "test-foreground-blocked", qos: .userInitiated)
        let background = CoreExecutor(label: "test-background-reindex", qos: .utility)
        let search = try CoreVaultSearch(vault: vault, executor: foreground, reindexExecutor: background)

        let (enteredStream, enteredContinuation) = AsyncStream<Void>.makeStream()
        let release = DispatchSemaphore(value: 0)
        let blocker = Task {
            try await foreground.run {
                enteredContinuation.yield()
                enteredContinuation.finish()
                release.wait()
            }
        }
        // Wait until the foreground queue is genuinely occupied.
        for await _ in enteredStream { break }

        // If reindex() touched `foreground`, this would deadlock forever.
        try await search.reindex()

        release.signal()
        try await blocker.value
    }

    @Test("VaultSearchIndex.cancel stops an active reindex and releases its Search handle")
    func vaultSearchIndexCancelReleasesSearch() async throws {
        final class HeldReindexSearch: VaultSearching, @unchecked Sendable {
            let core: CoreVaultSearch
            let entered: AsyncStream<Void>
            private let enteredCont: AsyncStream<Void>.Continuation

            init(core: CoreVaultSearch) {
                self.core = core
                (entered, enteredCont) = AsyncStream<Void>.makeStream()
            }

            func search(query: String, filter: SearchFilter?, limit: UInt32) async throws -> SearchGroups {
                try await core.search(query: query, filter: filter, limit: limit)
            }
            func semanticModelLoaded() async -> Bool { await core.semanticModelLoaded() }
            func backlinks(noteId: String, order: BacklinkOrder) async throws -> [Backlink] {
                try await core.backlinks(noteId: noteId, order: order)
            }
            func linksTo(targetId: String, order: BacklinkOrder) async throws -> [BacklinkRow] {
                try await core.linksTo(targetId: targetId, order: order)
            }
            func unlinkedMentions(targetId: String) async throws -> [UnlinkedMention] {
                try await core.unlinkedMentions(targetId: targetId)
            }

            func reindex() async throws {
                enteredCont.yield()
                enteredCont.finish()
                try await Task.sleep(for: .seconds(30))
            }
        }

        let vault = try await opener.open("cancel-reindex-0123456")
        weak var weakSearch: Search?
        var index: VaultSearchIndex?
        let entered: AsyncStream<Void>
        do {
            let core = try CoreVaultSearch(vault: vault, executor: executor, reindexExecutor: .background)
            weakSearch = core.search
            let held = HeldReindexSearch(core: core)
            entered = held.entered
            index = VaultSearchIndex(search: held, debounce: .zero)
        }

        let cancel = Task { [weak index] in
            for await _ in entered { break }
            index?.cancel()
        }
        index?.schedule()
        // Join the scheduled task before cancel clears the index's task handles.
        await index?.settle()
        await cancel.value
        #expect(index?.failure == nil, "cancelled reindex must not record a user-facing failure")
        #expect(index?.completed == 0)

        index = nil
        #expect(weakSearch == nil, "cancelling and dropping VaultSearchIndex must release CoreVaultSearch")
    }
}
