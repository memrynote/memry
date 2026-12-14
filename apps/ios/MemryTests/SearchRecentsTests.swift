import Foundation
import MemryCore
import Testing

@testable import Memry

// The search history (#4322) as Quick Open lists it, over a real scratch
// vault and the core's `SearchRecents`, so the cap, dedupe and liveness
// asserted here are the core's own rather than a fake's. The vault holds no
// notes, so the opened-notes half of the list is empty.

@MainActor
@Suite("Search recents")
struct SearchRecentsTests {
    private let vault: TasksTestVault
    private let project: String
    private let model: RecentNotesViewModel

    init() throws {
        vault = try TasksTestVault()
        project = try vault.project()
        let executor = CoreExecutor(label: "search-recents-tests")
        model = RecentNotesViewModel(
            opens: CoreNoteOpens(vault: vault.vault, executor: executor),
            searches: CoreSearchRecents(vault: vault.vault, executor: executor)
        )
    }

    private func hit(_ title: String) throws -> SearchResult {
        let id = try vault.task(title, project: project)
        return SearchResult(id: id, title: title, kind: "task", journalDate: nil, emoji: nil, folderPath: nil, score: -1, snippet: [], matchKind: .body, matchedName: nil)
    }

    private var listed: [String] {
        model.items.map { "\($0.result.title)|\($0.query ?? "")" }
    }

    @Test func anOpenedHitIsListedWithTheQueryThatFoundIt() async throws {
        let first = try hit("Pay rent")
        await model.recordSearch(first, query: "  rent ")
        await model.load()
        #expect(listed == ["Pay rent|rent"])
        #expect(model.items.first?.result.kind == "task")
        #expect(model.items.first?.result.id == first.id)
    }

    @Test func reopeningAnItemListsItOnceWithTheNewerQuery() async throws {
        let rent = try hit("Pay rent")
        let call = try hit("Call mom")
        await model.recordSearch(rent, query: "rent")
        await model.recordSearch(call, query: "mom")
        await model.recordSearch(rent, query: "pay")
        await model.load()
        #expect(listed == ["Pay rent|pay", "Call mom|mom"])
    }

    @Test func onlyTheTenNewestAreKept() async throws {
        for index in 0 ..< 12 {
            await model.recordSearch(try hit("Task \(index)"), query: "q")
            }
        await model.load()
        #expect(model.items.map(\.result.title) == (2 ..< 12).reversed().map { "Task \($0)" })
    }

    @Test func clearEmptiesTheList() async throws {
        await model.recordSearch(try hit("Pay rent"), query: "rent")
        await model.load()
        await model.clearSearchHistory()
        #expect(model.items.isEmpty)
        await model.load()
        #expect(model.items.isEmpty)
    }

    @Test func anItemDeletedSinceItWasOpenedIsSkipped() async throws {
        let kept = try hit("Pay rent")
        let gone = try hit("Call mom")
        await model.recordSearch(kept, query: "rent")
        await model.recordSearch(gone, query: "mom")
        await vault.store.perform(nil) { try $0.delete(id: gone.id, promoteSubtasks: false) }
        await model.load()
        #expect(listed == ["Pay rent|rent"])
    }
}
