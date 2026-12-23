import Foundation
import MemryCore
import Observation
import SwiftUI

// Quick Open's list before anything is typed: the notes and journal days
// this device opened, merged with the search history (#4322). The core owns
// each list's rules (device-local in `data.db`, one row per item, deleted
// items skipped, the recently modified notes until anything is opened);
// `RecentNotesViewModel` owns the merge.

/// The opened-notes surface over one vault.
protocol NoteOpensStoring: Sendable {
    func record(id: String, title: String) async throws
    func list() async throws -> [NoteOpen]
}

/// The production store: the core's `NoteOpens`, over the core queue.
struct CoreNoteOpens: NoteOpensStoring {
    private let opens: NoteOpens
    private let executor: CoreExecutor

    init(vault: Vault, executor: CoreExecutor) {
        opens = vault.noteOpens()
        self.executor = executor
    }

    func record(id: String, title: String) async throws {
        let opens = opens
        try await executor.run { try opens.record(id: id, title: title) }
    }

    func list() async throws -> [NoteOpen] {
        let opens = opens
        return try await executor.run { try opens.list() }
    }
}

/// One row of Quick Open's empty list.
struct RecentItem: Equatable {
    let result: SearchResult
    /// The query that found it, when it came from the search history.
    let query: String?
    /// Epoch milliseconds: opened, visited from a search, or last modified.
    let stamp: Int64
}

/// What Quick Open lists while its field is empty: opened notes and the
/// search history as one list, one row per item, newest first.
@MainActor
@Observable
final class RecentNotesViewModel {
    private(set) var items: [RecentItem] = []

    private let opens: any NoteOpensStoring
    private let searches: (any SearchRecentsStoring)?

    init(opens: any NoteOpensStoring, searches: (any SearchRecentsStoring)? = nil) {
        self.opens = opens
        self.searches = searches
    }

    /// Whether any row came from the search history, which Clear forgets.
    private(set) var hasSearchHistory = false

    /// A failed read leaves that list out: the field still searches.
    func load() async {
        var opened: [NoteOpen] = []
        var searched: [SearchRecent] = []
        do {
            opened = try await opens.list()
        } catch {
            Log.storage.error("recently opened notes could not be read", .code(ErrorMapping.userFacing(error).code))
        }
        do {
            searched = try await searches?.list() ?? []
        } catch {
            Log.storage.error("recent searches could not be read", .code(ErrorMapping.userFacing(error).code))
        }
        hasSearchHistory = !searched.isEmpty
        items = Self.merged(opened: opened, searched: searched)
    }

    /// Both lists by (kind, id), the newer stamp winning, newest first.
    static func merged(opened: [NoteOpen], searched: [SearchRecent]) -> [RecentItem] {
        let all = opened.map { RecentItem(result: $0.result, query: nil, stamp: $0.openedAt) }
            + searched.map { RecentItem(result: $0.result, query: $0.query, stamp: $0.visitedAt) }
        var newest: [String: RecentItem] = [:]
        for item in all {
            let key = SearchRowKey.of(item.result)
            if let kept = newest[key], kept.stamp >= item.stamp { continue }
            newest[key] = item
        }
        return newest.values.sorted {
            $0.stamp != $1.stamp ? $0.stamp > $1.stamp : SearchRowKey.of($0.result) < SearchRowKey.of($1.result)
        }
    }

    /// Records that the note or journal day `id` was opened.
    func record(id: String, title: String) async {
        do {
            try await opens.record(id: id, title: title)
        } catch {
            Log.storage.error("an opened note could not be recorded", .code(ErrorMapping.userFacing(error).code))
        }
    }

    /// Records that `hit` was opened from a search for `query`.
    func recordSearch(_ hit: SearchResult, query: String) async {
        let trimmed = query.trimmingCharacters(in: .whitespacesAndNewlines)
        do {
            try await searches?.record(hit, query: trimmed)
        } catch {
            Log.storage.error("a recent search could not be saved", .code(ErrorMapping.userFacing(error).code))
        }
    }

    /// Forgets the search history; opened notes stay.
    func clearSearchHistory() async {
        do {
            try await searches?.clear()
            await load()
        } catch {
            Log.storage.error("recent searches could not be cleared", .code(ErrorMapping.userFacing(error).code))
        }
    }
}

extension View {
    /// Records the page `read` shows as opened once it has loaded, while
    /// `shown`: the note page and the shown journal day, not a prefetched
    /// neighbour.
    func recordsNoteOpen(_ read: NoteReadViewModel, shown: Bool = true) -> some View {
        modifier(NoteOpenRecorder(read: read, shown: shown))
    }
}

private struct NoteOpenRecorder: ViewModifier {
    let read: NoteReadViewModel
    let shown: Bool
    @Environment(\.vaultBrowse) private var browse

    private var isReady: Bool {
        if case .ready = read.phase { true } else { false }
    }

    func body(content: Content) -> some View {
        content.task(id: shown && isReady ? read.route.id : nil) {
            guard shown, isReady, let opens = browse?.opens else { return }
            await RecentNotesViewModel(opens: opens).record(id: read.route.id, title: read.title)
        }
    }
}
