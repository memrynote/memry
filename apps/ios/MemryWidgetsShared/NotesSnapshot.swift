import Foundation

// #4928. `notes.json`: the Notes widget's lists, written by the app from the
// core's Notes reads (`Notes.list`, `bookmarks`, `folders`, `tags`,
// `notesTagged`) with the Notes page's own rules: its sort by modified date
// (`BrowseSort.modifiedNewest`), its folder tree (`VaultOutline`) and its
// bookmark rows. The widget never filters, sorts or counts notes: it draws
// these lists.
//
// A shipped format (see `WidgetSnapshotStore`): fields are added
// optional-with-default; any other change bumps `schema`.

struct NotesSnapshot: WidgetSnapshotFile, Equatable {
    static let fileName = "notes.json"
    static let supportedSchema = 1
    /// Most rows a list carries.
    static let rowLimit = 12

    /// One list: its first ids in the page's order and how many it holds.
    struct List: Codable, Equatable, Sendable {
        /// At most `rowLimit`.
        var ids: [String]
        var count: Int

        static let empty = List(ids: [], count: 0)
    }

    /// One note a list refers to.
    struct Note: Codable, Equatable, Sendable {
        /// Absent with "Show Content in Widgets" off; empty for an untitled note.
        var title: String?
        /// A displayable emoji or HugeIcon, never a custom asset.
        /// Absent with the content switch off.
        var emoji: String?
        var iconColor: String?
        /// The name of the note's folder. Absent at the vault root and with
        /// the content switch off.
        var folder: String?
        var modifiedAt: Date?
    }

    /// The item a bookmark opens. Folder and tag bookmarks are left out:
    /// nothing opens them from a widget.
    enum FavoriteKind: String, Codable, Sendable {
        case note, journal, task
    }

    /// One bookmark, in the user's order.
    struct Favorite: Codable, Equatable, Sendable {
        var kind: FavoriteKind
        /// The note's or task's id; the journal record's id for a day.
        var id: String
        /// A task's title; a note's is in `notes`. Absent with the content
        /// switch off.
        var title: String?
        /// A journal day's `YYYY-MM-DD`.
        var date: String?
    }

    /// A folder the edit sheet offers, as the Notes tree shows it.
    struct Folder: Codable, Equatable, Sendable {
        var path: String
        var name: String
        /// The folder's emoji or `icon:<HugeIconsName>`.
        var icon: String?
        var iconColor: String?
    }

    /// A tag the edit sheet offers.
    struct Tag: Codable, Equatable, Sendable {
        var name: String
        var color: String?
    }

    var schema = NotesSnapshot.supportedSchema
    var vaultId: String
    var writtenAt: Date
    /// The notes changed last, newest first.
    var recent: List
    /// The first `rowLimit` bookmarks a widget can open.
    var favorites: [Favorite]
    /// How many bookmarks a widget can open.
    var favoriteCount: Int
    /// Every folder of the Notes tree. Absent with the content switch off.
    var folders: [Folder]?
    /// Every tag. Absent with the content switch off.
    var tags: [Tag]?
    /// The folder and tag sources placed Notes widgets are set to, keyed by
    /// `NoteSource.id`. Exported on demand: a source chosen since the app
    /// last ran has none. Empty with the content switch off, since an id
    /// names its folder or tag.
    var lists: [String: List]
    /// The ids of placed sources the vault no longer holds. Empty with the
    /// content switch off.
    var gone: [String]
    /// Keyed by note id: every note `recent`, `favorites` and `lists` name.
    var notes: [String: Note]
    /// #4929. The Note widget's edit sheet. Absent with the content switch
    /// off, and in a file an older build wrote.
    var picker: Picker?
    /// #4929. One entry per note a placed Note widget is set to, keyed by
    /// note id. Absent in a file an older build wrote.
    var pinned: [String: Pinned]?
    /// When true, this file's `gone` sources and `.missing` pins were
    /// verified in `vaultId`. Older files have no provenance; absence or
    /// false certifies nothing. No additional IDs are written.
    var removalsVerified: Bool?
}

extension NotesSnapshot {
    /// The folder and tag sources this file was written for.
    var placedSources: Set<NoteSource> {
        Set((Array(lists.keys) + gone).map { NoteSource($0) })
    }
}
