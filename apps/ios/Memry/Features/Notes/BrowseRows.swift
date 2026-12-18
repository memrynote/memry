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
        /// it sits beside. `icon` is the stored `folder_config` icon, drawn
        /// only when it is an emoji; `hasContents` decides whether the row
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
        case .nameAscending:
            notes.sorted { $0.title.localizedStandardCompare($1.title) == .orderedAscending }
        case .nameDescending:
            notes.sorted { $0.title.localizedStandardCompare($1.title) == .orderedDescending }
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
    /// The tree the screen draws, with `expanded` folders opened.
    func browseRows(expanded: Set<String>, sort: BrowseSort) -> [BrowseRow] {
        Self.rows(of: sort.sorted(roots), depth: 0, expanded: expanded, sort: sort)
            + sort.sorted(rootNotes).map { BrowseRow.note($0, depth: 0) }
    }

    /// The notes whose folder carries no `folder_config` row (spec-defect
    /// 124). Their own section, because the tree above cannot contain them and
    /// dropping them would hide real notes.
    func unplacedRows(sort: BrowseSort) -> [BrowseRow] {
        sort.sorted(unplacedNotes).map { BrowseRow.note($0, depth: 0) }
    }

    /// Every note in the vault whose title matches, flat.
    ///
    /// Diacritic- and case-insensitive, because a user searching "torbel"
    /// means "Törbel". Folders are not searched: this screen opens notes, and
    /// a folder hit that expanded to nothing would be a dead row.
    func searchRows(query: String, sort: BrowseSort) -> [BrowseRow] {
        let needle = query.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !needle.isEmpty else { return [] }
        let matches = allNotes.filter { note in
            note.title.range(of: needle, options: [.caseInsensitive, .diacriticInsensitive]) != nil
        }
        return sort.sorted(matches).map { BrowseRow.note($0, depth: 0) }
    }

    /// Every note, however it was placed. The counts on screen must add up to
    /// `noteCount`, which is what this is checked against.
    var allNotes: [NoteSummary] {
        Self.notes(of: roots) + rootNotes + unplacedNotes
    }

    private static func notes(of nodes: [FolderNode]) -> [NoteSummary] {
        nodes.flatMap { $0.notes + notes(of: $0.children) }
    }

    fileprivate static func rows(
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
            // Child folders before notes, the order the tree reads in.
            return [row]
                + rows(of: sort.sorted(node.children), depth: depth + 1, expanded: expanded, sort: sort)
                + sort.sorted(node.notes).map { BrowseRow.note($0, depth: depth + 1) }
        }
    }
}

extension FolderNode {
    /// This folder's child folders as root-style rows, at depth 0.
    func browseRows(expanded: Set<String>, sort: BrowseSort) -> [BrowseRow] {
        VaultOutline.rows(of: sort.sorted(children), depth: 0, expanded: expanded, sort: sort)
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
