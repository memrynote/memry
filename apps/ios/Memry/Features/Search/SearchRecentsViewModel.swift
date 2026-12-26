import Foundation
import MemryCore
import Observation

// The search history (#4322), desktop's recent reasons: what was opened from
// a search, and the query that found it. The core owns the rules
// (device-local in `data.db`, ten newest, one row per item, deleted items
// skipped); this is the shell's handle, and `RecentNotesViewModel` lists it.
// The query that found an item is private, so it is never logged.

/// The recents surface over one vault.
protocol SearchRecentsStoring: Sendable {
    func record(_ result: SearchResult, query: String) async throws
    func list() async throws -> [SearchRecent]
    func clear() async throws
}

/// The production store: the core's `SearchRecents`, over the core queue.
struct CoreSearchRecents: SearchRecentsStoring {
    private let recents: SearchRecents
    private let executor: CoreExecutor

    init(vault: Vault, executor: CoreExecutor) {
        recents = vault.searchRecents(cap: 10)
        self.executor = executor
    }

    func record(_ result: SearchResult, query: String) async throws {
        let recents = recents
        try await executor.run { try recents.record(result: result, query: query) }
    }

    func list() async throws -> [SearchRecent] {
        let recents = recents
        return try await executor.run { try recents.list() }
    }

    func clear() async throws {
        let recents = recents
        try await executor.run { try recents.clear() }
    }
}
