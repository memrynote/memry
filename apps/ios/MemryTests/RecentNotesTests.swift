import Foundation
import MemryCore
import Testing

@testable import Memry

// Quick Open's empty list over a real scratch vault and the core's
// `NoteOpens` and `SearchRecents`, so the order, dedupe and fallback asserted
// here are the core's own, and the merge is the view model's.

@MainActor
@Suite("Recent notes")
struct RecentNotesTests {
    private let vault: TasksTestVault
    private let writer: NotesWriter
    private let model: RecentNotesViewModel

    init() throws {
        vault = try TasksTestVault()
        writer = try vault.vault.notesWriter(store: TaskTestKeychain())
        let executor = CoreExecutor(label: "recent-notes-tests")
        model = RecentNotesViewModel(
            opens: CoreNoteOpens(vault: vault.vault, executor: executor),
            searches: CoreSearchRecents(vault: vault.vault, executor: executor)
        )
    }

    private func note(_ title: String) throws -> String {
        try writer.create(title: title, folderPath: nil)
    }

    @Test func withNothingOpenedTheRecentlyModifiedNotesList() async throws {
        let first = try note("First")
        let second = try note("Second")
        await model.load()
        #expect(Set(model.items.map(\.result.id)) == [first, second])
        #expect(model.items.allSatisfy { $0.result.kind == "note" && $0.query == nil })
    }

    @Test func openedNotesListNewestFirstOnce() async throws {
        let first = try note("First")
        let second = try note("Second")
        _ = try note("Never opened")
        await model.record(id: first, title: "First")
        await model.record(id: second, title: "Second")
        await model.record(id: first, title: "First")
        await model.load()
        #expect(model.items.map(\.result.id) == [first, second])
        #expect(model.items.map(\.result.title) == ["First", "Second"])
    }

    @Test func searchHistoryMergesWithOpensOnceNewestFirst() async throws {
        let note1 = try note("First")
        let note2 = try note("Second")
        let project = try vault.project()
        let taskId = try vault.task("Pay rent", project: project)
        let task = SearchResult(id: taskId, title: "Pay rent", kind: "task", journalDate: nil, emoji: nil, folderPath: nil, score: -1, snippet: [], matchKind: .body, matchedName: nil)
        let found = SearchResult(id: note1, title: "First", kind: "note", journalDate: nil, emoji: nil, folderPath: nil, score: -1, snippet: [], matchKind: .body, matchedName: nil)
        await model.record(id: note1, title: "First")
        try await Task.sleep(for: .milliseconds(5))
        await model.recordSearch(task, query: "rent")
        try await Task.sleep(for: .milliseconds(5))
        await model.record(id: note2, title: "Second")
        try await Task.sleep(for: .milliseconds(5))
        await model.recordSearch(found, query: "fir")
        await model.load()
        #expect(model.items.map(\.result.id) == [note1, note2, taskId])
        #expect(model.items.map(\.query) == ["fir", nil, "rent"])
        #expect(model.hasSearchHistory)

        await model.clearSearchHistory()
        #expect(model.items.map(\.result.id) == [note2, note1])
        #expect(!model.hasSearchHistory)
    }

    @Test func theNewerStampWinsForOneItem() {
        let hit = SearchResult(id: "n1", title: "N", kind: "note", journalDate: nil, emoji: nil, folderPath: nil, score: 0, snippet: [], matchKind: .body, matchedName: nil)
        let merged = RecentNotesViewModel.merged(
            opened: [NoteOpen(result: hit, openedAt: 9)],
            searched: [SearchRecent(result: hit, query: "n", visitedAt: 4)]
        )
        #expect(merged == [RecentItem(result: hit, query: nil, stamp: 9)])
    }
}
