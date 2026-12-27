import Foundation
import MemryCore

// What the browse screen actually renders: one flat array of rows, derived
// from `VaultOutline` plus what the user has opened, sorted and filtered.
//
// **Flat, not recursive.** A SwiftUI view whose `body` contains itself does
// not compile, and the alternatives cost either laziness or the indentation
// that carries the hierarchy. `FolderTree.swift` already flattens folders for
// the same reason; this flattens folders *and* their notes into the one list
// the screen scrolls, so `List` recycles the rows of a vault holding
// thousands.
//
// **A pure function over a snapshot.** Nothing here reaches the core: the
// outline came from two FFI crossings at load, and expanding a folder must
// never cost a third. It is also what makes this testable without a database.
//
// **Search replaces the tree rather than pruning it.** A filtered tree either
// hides a match whose parent does not match, or keeps parents that match
// nothing — both lie about where the notes are. While there is a query, the
// screen is a flat list of matching notes, which is what every native list
// does under a search field.

/// One line of the browse list.
struct BrowseRow: Identifiable, Equatable, Sendable {
    enum Kind: Equatable, Sendable {
        /// A folder. `noteCount` is its own notes, never a subtree total — a
        /// count that silently included descendants would not match the rows
        /// it sits beside. `icon` is the stored `folder_config` icon;
        /// `hasContents` decides whether the row
        /// gets a disclosure chevron, as desktop's tree does.
        case folder(
            path: String,
            icon: String?,
            iconColor: String?,
            noteCount: Int,
            hasContents: Bool,
            isExpanded: Bool
        )
        case note(NoteSummary)
    }

    let kind: Kind
    let title: String
    /// Rendered as a placeholder rather than as the empty string: an untitled
    /// note and a blank folder name are facts, and the id is not a title.
    let isPlaceholderTitle: Bool
    /// 0 at the vault root. Indentation and the VoiceOver level both read it.
    let depth: Int

    var id: String {
        switch kind {
        case let .folder(path, _, _, _, _, _): "folder:\(path)"
        case let .note(note): "note:\(note.id)"
        }
    }
}

/// How the list is ordered: desktop's Collections sort modes
/// (`SIDEBAR_SORT_MODES.collections`) minus `manual`, whose stored positions
/// this device does not read. Raw values are desktop's mode ids.
enum BrowseSort: String, CaseIterable, Identifiable, Sendable {
    case nameAscending = "name-asc"
    case nameDescending = "name-desc"
    case modifiedNewest = "modified-desc"
    case modifiedOldest = "modified-asc"
    case createdNewest = "created-desc"
    case createdOldest = "created-asc"

    var id: String { rawValue }

    var label: String {
        switch self {
        case .nameAscending: String(localized: "Name A \u{2192} Z")
        case .nameDescending: String(localized: "Name Z \u{2192} A")
        case .modifiedNewest: String(localized: "Modified: newest first")
        case .modifiedOldest: String(localized: "Modified: oldest first")
        case .createdNewest: String(localized: "Created: newest first")
        case .createdOldest: String(localized: "Created: oldest first")
        }
    }

    /// A note with no instant goes last in either direction rather than being
    /// treated as 1970 (data-model §A.6).
    func sorted(_ notes: [NoteSummary]) -> [NoteSummary] {
        switch self {
        case .nameAscending: Self.byName(notes, ascending: true)
        case .nameDescending: Self.byName(notes, ascending: false)
        case .modifiedNewest: Self.byInstant(notes, \.modifiedAt, newestFirst: true)
        case .modifiedOldest: Self.byInstant(notes, \.modifiedAt, newestFirst: false)
        case .createdNewest: Self.byInstant(notes, \.createdAt, newestFirst: true)
        case .createdOldest: Self.byInstant(notes, \.createdAt, newestFirst: false)
        }
    }

    /// Folders carry no instant, so they stay A → Z under every mode except
    /// Name Z → A — desktop's `compareFolders`. The outline is built A → Z.
    fileprivate func sorted(_ folders: [FolderNode]) -> [FolderNode] {
        self == .nameDescending ? folders.reversed() : folders
    }

    private static let standardCompareFlags: CFStringCompareFlags = [
        .compareCaseInsensitive,
        .compareNumerically,
        .compareWidthInsensitive,
        .compareForcedOrdering,
        .compareLocalized,
    ]

    /// Pre-bridges each title to `CFString` once instead of bridging on every
    /// comparator call. Uses the exact flags `NSString.localizedStandardCompare`
    /// uses, preserving Finder-style Unicode and numeric collation.
    private static func byName(_ notes: [NoteSummary], ascending: Bool) -> [NoteSummary] {
        guard notes.count > 1 else { return notes }
        let locale = CFLocaleCopyCurrent()
        let expected: CFComparisonResult = ascending ? .compareLessThan : .compareGreaterThan
        let keyed = notes.map { note -> (note: NoteSummary, cf: CFString, length: CFIndex) in
            let cf = note.title as CFString
            return (note, cf, CFStringGetLength(cf))
        }
        return keyed.sorted { lhs, rhs in
            let range = CFRange(location: 0, length: lhs.length)
            return CFStringCompareWithOptionsAndLocale(
                lhs.cf, rhs.cf, range, standardCompareFlags, locale
            ) == expected
        }.map(\.note)
    }

    private static func byInstant(
        _ notes: [NoteSummary],
        _ instant: KeyPath<NoteSummary, Int64?>,
        newestFirst: Bool
    ) -> [NoteSummary] {
        notes.sorted { first, second in
            switch (first[keyPath: instant], second[keyPath: instant]) {
            case let (lhs?, rhs?): newestFirst ? lhs > rhs : lhs < rhs
            case (.some, .none): true
            case (.none, _): false
            }
        }
    }
}

extension VaultOutline {
    /// The tree the screen draws, with `expanded` folders opened. Memoized per
    /// `(expanded, sort)` and backed by cached sorted note slices so folder
    /// taps and selection updates never re-sort the vault.
    func browseRows(expanded: Set<String>, sort: BrowseSort) -> [BrowseRow] {
        if let hit = rowCache.cachedBrowseRows(expanded: expanded, sort: sort) {
            return hit
        }
        let rootNoteRows = rowCache.sortedRootRows(for: sort) {
            sort.sorted(rootNotes).map { BrowseRow.note($0, depth: 0) }
        }
        var out: [BrowseRow] = []
        out.reserveCapacity(roots.count + rootNoteRows.count)
        Self.appendRows(of: sort.sorted(roots), depth: 0, expanded: expanded, sort: sort, cache: rowCache, into: &out)
        out.append(contentsOf: rootNoteRows)
        rowCache.storeBrowseRows(out, expanded: expanded, sort: sort)
        return out
    }

    /// The notes whose folder carries no `folder_config` row (spec-defect
    /// 124). Their own section, because the tree above cannot contain them and
    /// dropping them would hide real notes.
    func unplacedRows(sort: BrowseSort) -> [BrowseRow] {
        rowCache.sortedUnplacedRows(for: sort) {
            sort.sorted(unplacedNotes).map { BrowseRow.note($0, depth: 0) }
        }
    }

    /// Cached sorted notes for one folder screen.
    func sortedNotes(in node: FolderNode, sort: BrowseSort) -> [NoteSummary] {
        rowCache.sortedFolderNotes(path: node.folder.path, sort: sort) {
            sort.sorted(node.notes)
        }
    }

    /// Every note in the vault whose title matches, flat.
    ///
    /// Diacritic- and case-insensitive, because a user searching "torbel"
    /// means "Törbel". Folders are not searched: this screen opens notes, and
    /// a folder hit that expanded to nothing would be a dead row.
    func searchRows(query: String, sort: BrowseSort) -> [BrowseRow] {
        let needle = query.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !needle.isEmpty else { return [] }
        if let hit = rowCache.cachedSearch(needle: needle, sort: sort) {
            return hit
        }
        let entries = rowCache.sortedSearchEntries(for: sort) {
            let sorted: [NoteSummary]
            if roots.isEmpty, unplacedNotes.isEmpty, let cachedRoots = rowCache.cachedSortedRootNotes(for: sort) {
                sorted = cachedRoots
            } else {
                sorted = sort.sorted(allNotes)
            }
            return sorted.map { note in
                VaultOutlineCache.FoldedNote(note: note, foldedASCII: Self.foldedASCIIBytes(of: note.title))
            }
        }
        // Pure-ASCII queries scan pre-folded ASCII bytes directly; queries
        // containing non-ASCII characters defer to Foundation's exact
        // `range(of:options:)` over the pre-sorted entries.
        let needleASCII = Self.asciiLowercaseBytes(of: needle)
        var out: [BrowseRow] = []
        for entry in entries {
            let matched: Bool
            if let needleASCII, let titleASCII = entry.foldedASCII {
                matched = Self.asciiContains(titleASCII, needleASCII)
            } else {
                matched = entry.note.title.range(of: needle, options: [.caseInsensitive, .diacriticInsensitive]) != nil
            }
            if matched {
                out.append(BrowseRow.note(entry.note, depth: 0))
            }
        }
        rowCache.storeSearch(out, needle: needle, sort: sort)
        return out
    }

    /// Every note, however it was placed. The counts on screen must add up to
    /// `noteCount`, which is what this is checked against.
    var allNotes: [NoteSummary] {
        rowCache.cachedAllNotes {
            var out: [NoteSummary] = []
            out.reserveCapacity(noteCount)
            Self.appendNotes(of: roots, into: &out)
            out.append(contentsOf: rootNotes)
            out.append(contentsOf: unplacedNotes)
            return out
        }
    }

    private static func appendNotes(of nodes: [FolderNode], into out: inout [NoteSummary]) {
        for node in nodes {
            out.append(contentsOf: node.notes)
            appendNotes(of: node.children, into: &out)
        }
    }

    private static func asciiLowercaseBytes(of text: String) -> [UInt8]? {
        var out: [UInt8] = []
        out.reserveCapacity(text.utf8.count)
        for byte in text.utf8 {
            if byte >= 128 { return nil }
            out.append(byte >= 65 && byte <= 90 ? byte &+ 32 : byte)
        }
        return out
    }

    /// Folds `text` to lowercase ASCII bytes only when every grapheme maps 1:1
    /// to a single ASCII byte. Multi-byte expansions such as `ß` → `"ss"`,
    /// `ﬁ` → `"fi"`, or `ﬆ` → `"st"` return `nil` so callers fall back to
    /// Foundation's exact `range(of:options:)` and never match half-expansions.
    private static func foldedASCIIBytes(of text: String) -> [UInt8]? {
        if let ascii = asciiLowercaseBytes(of: text) {
            return ascii
        }
        var out: [UInt8] = []
        out.reserveCapacity(text.utf8.count)
        for char in text {
            let grapheme = String(char)
            if let ascii = asciiLowercaseBytes(of: grapheme), ascii.count == 1 {
                out.append(ascii[0])
                continue
            }
            let folded = grapheme.folding(options: [.caseInsensitive, .diacriticInsensitive], locale: nil)
            guard folded.utf8.count == 1, let byte = folded.utf8.first, byte < 128 else {
                return nil
            }
            out.append(byte)
        }
        return out
    }

    private static func asciiContains(_ haystack: [UInt8], _ needle: [UInt8]) -> Bool {
        guard !needle.isEmpty else { return true }
        guard haystack.count >= needle.count else { return false }
        let first = needle[0]
        let limit = haystack.count - needle.count
        for i in 0 ... limit where haystack[i] == first {
            var matched = true
            for j in 1 ..< needle.count where haystack[i + j] != needle[j] {
                matched = false
                break
            }
            if matched { return true }
        }
        return false
    }

    fileprivate static func appendRows(
        of nodes: [FolderNode],
        depth: Int,
        expanded: Set<String>,
        sort: BrowseSort,
        cache: VaultOutlineCache?,
        into out: inout [BrowseRow]
    ) {
        for node in nodes {
            let isExpanded = expanded.contains(node.folder.path)
            out.append(
                BrowseRow(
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
            )
            guard isExpanded else { continue }
            // Child folders before notes, the order the tree reads in.
            appendRows(of: sort.sorted(node.children), depth: depth + 1, expanded: expanded, sort: sort, cache: cache, into: &out)
            if !node.notes.isEmpty {
                let noteRows: [BrowseRow]
                if let cache {
                    noteRows = cache.sortedFolderRows(path: node.folder.path, depth: depth + 1, sort: sort) {
                        sort.sorted(node.notes).map { BrowseRow.note($0, depth: depth + 1) }
                    }
                } else {
                    noteRows = sort.sorted(node.notes).map { BrowseRow.note($0, depth: depth + 1) }
                }
                out.append(contentsOf: noteRows)
            }
        }
    }
}

extension FolderNode {
    /// This folder's child folders as root-style rows, at depth 0.
    func browseRows(expanded: Set<String>, sort: BrowseSort, cache: VaultOutlineCache? = nil) -> [BrowseRow] {
        var out: [BrowseRow] = []
        VaultOutline.appendRows(of: sort.sorted(children), depth: 0, expanded: expanded, sort: sort, cache: cache, into: &out)
        return out
    }
}

extension BrowseRow {
    /// One note as a row. `depth` is 0 wherever the note is not inside the
    /// tree — a folder screen, a search hit — because indentation there would
    /// claim a hierarchy the screen is not showing.
    static func note(_ note: NoteSummary, depth: Int = 0) -> BrowseRow {
        BrowseRow(
            kind: .note(note),
            title: note.title.isEmpty ? String(localized: "Untitled note") : note.title,
            isPlaceholderTitle: note.title.isEmpty,
            depth: depth
        )
    }
}
