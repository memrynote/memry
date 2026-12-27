import Foundation
import MemryCore
import os

/// Per-`VaultOutline` memoization for sorted browse rows, folder note slices
/// and folded search entries. Owned by an immutable snapshot, so any outline
/// change allocates a fresh cache automatically.
final class VaultOutlineCache: Sendable {
    private struct FolderSortKey: Hashable, Sendable {
        let path: String
        let depth: Int
        let sort: BrowseSort
    }

    private struct FolderNotesKey: Hashable, Sendable {
        let path: String
        let sort: BrowseSort
    }

    struct FoldedNote: Sendable {
        let note: NoteSummary
        let foldedASCII: [UInt8]?
    }

    private struct LastBrowse: Sendable {
        let expanded: Set<String>
        let sort: BrowseSort
        let rows: [BrowseRow]
    }

    private struct LastSearch: Sendable {
        let needle: String
        let sort: BrowseSort
        let rows: [BrowseRow]
    }

    private struct State: Sendable {
        var sortedRootRows: [BrowseSort: [BrowseRow]] = [:]
        var sortedUnplacedRows: [BrowseSort: [BrowseRow]] = [:]
        var sortedFolderRows: [FolderSortKey: [BrowseRow]] = [:]
        var sortedFolderNotes: [FolderNotesKey: [NoteSummary]] = [:]
        var lastBrowse: LastBrowse?
        var allNotes: [NoteSummary]?
        var sortedSearchEntries: [BrowseSort: [FoldedNote]] = [:]
        var lastSearch: LastSearch?
        var browseHits = 0
        var browseMisses = 0
    }

    private let state = OSAllocatedUnfairLock(initialState: State())

    var browseHits: Int { state.withLock { $0.browseHits } }
    var browseMisses: Int { state.withLock { $0.browseMisses } }

    func cachedBrowseRows(expanded: Set<String>, sort: BrowseSort) -> [BrowseRow]? {
        state.withLock { box in
            if let last = box.lastBrowse, last.sort == sort, last.expanded == expanded {
                box.browseHits += 1
                return last.rows
            }
            box.browseMisses += 1
            return nil
        }
    }

    func storeBrowseRows(_ rows: [BrowseRow], expanded: Set<String>, sort: BrowseSort) {
        state.withLock { $0.lastBrowse = LastBrowse(expanded: expanded, sort: sort, rows: rows) }
    }

    func sortedRootRows(for sort: BrowseSort, build: () -> [BrowseRow]) -> [BrowseRow] {
        if let hit = state.withLock({ $0.sortedRootRows[sort] }) { return hit }
        let built = build()
        return state.withLock { box in
            if let existing = box.sortedRootRows[sort] { return existing }
            box.sortedRootRows[sort] = built
            return built
        }
    }

    func sortedUnplacedRows(for sort: BrowseSort, build: () -> [BrowseRow]) -> [BrowseRow] {
        if let hit = state.withLock({ $0.sortedUnplacedRows[sort] }) { return hit }
        let built = build()
        return state.withLock { box in
            if let existing = box.sortedUnplacedRows[sort] { return existing }
            box.sortedUnplacedRows[sort] = built
            return built
        }
    }

    func sortedFolderRows(path: String, depth: Int, sort: BrowseSort, build: () -> [BrowseRow]) -> [BrowseRow] {
        let key = FolderSortKey(path: path, depth: depth, sort: sort)
        if let hit = state.withLock({ $0.sortedFolderRows[key] }) { return hit }
        let built = build()
        return state.withLock { box in
            if let existing = box.sortedFolderRows[key] { return existing }
            box.sortedFolderRows[key] = built
            return built
        }
    }

    func sortedFolderNotes(path: String, sort: BrowseSort, build: () -> [NoteSummary]) -> [NoteSummary] {
        let key = FolderNotesKey(path: path, sort: sort)
        if let hit = state.withLock({ $0.sortedFolderNotes[key] }) { return hit }
        let built = build()
        return state.withLock { box in
            if let existing = box.sortedFolderNotes[key] { return existing }
            box.sortedFolderNotes[key] = built
            return built
        }
    }

    func cachedAllNotes(build: () -> [NoteSummary]) -> [NoteSummary] {
        if let hit = state.withLock({ $0.allNotes }) { return hit }
        let built = build()
        return state.withLock { box in
            if let existing = box.allNotes { return existing }
            box.allNotes = built
            return built
        }
    }

    func cachedSearch(needle: String, sort: BrowseSort) -> [BrowseRow]? {
        state.withLock { box in
            guard let last = box.lastSearch, last.sort == sort, last.needle == needle else { return nil }
            return last.rows
        }
    }

    func storeSearch(_ rows: [BrowseRow], needle: String, sort: BrowseSort) {
        state.withLock { $0.lastSearch = LastSearch(needle: needle, sort: sort, rows: rows) }
    }

    func sortedSearchEntries(for sort: BrowseSort, build: () -> [FoldedNote]) -> [FoldedNote] {
        if let hit = state.withLock({ $0.sortedSearchEntries[sort] }) { return hit }
        let built = build()
        return state.withLock { box in
            if let existing = box.sortedSearchEntries[sort] { return existing }
            box.sortedSearchEntries[sort] = built
            return built
        }
    }

    func cachedSortedRootNotes(for sort: BrowseSort) -> [NoteSummary]? {
        state.withLock { box in
            box.sortedRootRows[sort]?.compactMap { row -> NoteSummary? in
                if case let .note(note) = row.kind { return note }
                return nil
            }
        }
    }
}
