import Foundation
import MemryCore
import WidgetKit

// #4928. `notes.json`: what the Notes page lists, read through the core's
// Notes handle (read-only, no keychain) and laid out with the page's own
// rules: Recent is every live note in the page's "Modified: newest first"
// order (`BrowseSort.modifiedNewest`), a folder holds the notes the folder
// screen lists (`VaultOutline`) in the same order, a tag the notes of
// `notesTagged`, and Bookmarks the bookmarks a widget can open, in the user's
// order. Folder and tag lists are written only for the sources placed widgets
// are set to, because a vault can hold hundreds of each, and only with the
// content switch on, because a list's key names its folder or tag.

struct NotesWidgetExporter: WidgetSnapshotExporter {
    let kinds = [WidgetKind.notes, WidgetKind.note]

    /// Note titles, excerpts and folder and tag names, with the content
    /// switch on.
    let carriesContent = true

    func build(_ context: WidgetExportContext) throws -> NotesSnapshot {
        let reader = try context.vault.notes()
        let vaultId = context.vault.id()
        let showContent = context.device.showContent
        let limit = NotesSnapshot.rowLimit
        let order = BrowseSort.modifiedNewest

        let notes = try reader.list()
        let folders = VaultOutline.destinations(configured: try reader.folders(), notes: notes)
        let tags = try reader.tags()
        let favorites = try reader.bookmarks().compactMap(Self.favorite)
        let byId = Dictionary(notes.map { ($0.id, $0) }, uniquingKeysWith: { first, _ in first })
        let folderNames = Dictionary(folders.map { ($0.path, $0.name) }, uniquingKeysWith: { first, _ in first })

        let recent = order.sorted(notes)
        var referenced = Array(recent.prefix(limit))
        var file = NotesSnapshot(
            vaultId: vaultId, writtenAt: context.now,
            recent: NotesSnapshot.List(ids: referenced.map(\.id), count: recent.count),
            favorites: Array(favorites.prefix(limit).map(\.0)), favoriteCount: favorites.count,
            folders: showContent
                ? folders.map {
                    NotesSnapshot.Folder(
                        path: $0.path,
                        name: $0.name,
                        icon: Self.widgetIcon($0.icon),
                        iconColor: $0.iconColor
                    )
                }
                : nil,
            tags: showContent ? tags.map { NotesSnapshot.Tag(name: $0.name, color: $0.color) } : nil,
            lists: [:], gone: [], notes: [:]
        )
        // A bookmarked note the list does not hold still draws from the
        // bookmark's own title.
        var bookmarked: [String: NotesSnapshot.Note] = [:]
        for (favorite, entry) in favorites.prefix(limit) where favorite.kind == .note {
            if let note = byId[favorite.id] {
                referenced.append(note)
            } else {
                bookmarked[favorite.id] = NotesSnapshot.Note(
                    title: entry.title,
                    emoji: Self.widgetIcon(entry.emoji),
                    iconColor: entry.iconColor,
                    folder: nil,
                    modifiedAt: nil
                )
            }
        }

        for source in context.placed.noteSources where showContent {
            let listed: [NoteSummary]
            switch source {
            case .recent, .favorites: continue
            case let .folder(path):
                guard folderNames[path] != nil else { file.gone.append(source.id); continue }
                listed = notes.filter { $0.folderPath == path }
            case let .tag(name):
                // The core matches every spelling of the tag (`Work`, `work`),
                // and a tag is there while a live note carries one.
                listed = try reader.notesTagged(tag: name)
                guard !listed.isEmpty else { file.gone.append(source.id); continue }
            }
            let sorted = order.sorted(listed)
            referenced += sorted.prefix(limit)
            file.lists[source.id] = NotesSnapshot.List(ids: sorted.prefix(limit).map(\.id), count: sorted.count)
        }
        file.gone.sort()

        Self.fill(
            &file, referenced: referenced, bookmarked: bookmarked, folderNames: folderNames, showContent: showContent
        )
        if showContent { file.picker = Self.picker(recent: recent, favorites: favorites.map(\.0), byId: byId) }
        // Body reads last: the files before this one are written already.
        file.pinned = Self.pinned(
            context.placed.notes, reader: reader, byId: byId, folderNames: folderNames, showContent: showContent
        )
        return file
    }

    /// Each referenced note's row, then the bookmarked notes the list does not
    /// hold; with content off, no title, emoji or folder.
    private static func fill(
        _ file: inout NotesSnapshot, referenced: [NoteSummary], bookmarked: [String: NotesSnapshot.Note],
        folderNames: [String: String], showContent: Bool
    ) {
        for note in referenced {
            file.notes[note.id] = NotesSnapshot.Note(
                title: showContent ? note.title : nil,
                emoji: showContent ? Self.widgetIcon(note.emoji) : nil,
                iconColor: showContent ? note.iconColor : nil,
                folder: showContent ? note.folderPath.flatMap { folderNames[$0] } : nil,
                modifiedAt: note.modifiedAt.map { Date(timeIntervalSince1970: TimeInterval($0) / 1000) }
            )
        }
        for (id, note) in bookmarked where file.notes[id] == nil {
            file.notes[id] = showContent ? note : NotesSnapshot.Note(title: nil, emoji: nil, folder: nil)
        }
        if !showContent {
            file.favorites = file.favorites.map { NotesSnapshot.Favorite(kind: $0.kind, id: $0.id, date: $0.date) }
        }
    }

    /// A bookmark a widget can open, with its entry.
    private static func favorite(_ entry: BookmarkEntry) -> (NotesSnapshot.Favorite, BookmarkEntry)? {
        guard let kind = NotesSnapshot.FavoriteKind(rawValue: entry.itemType) else { return nil }
        if kind == .journal, entry.journalDate == nil { return nil }
        let title = kind == .task ? entry.title : nil
        return (NotesSnapshot.Favorite(kind: kind, id: entry.itemId, title: title, date: entry.journalDate), entry)
    }

    static func widgetIcon(_ raw: String?) -> String? {
        switch StoredIconKind.parse(raw) {
        case .emoji, .hugeIcon: raw
        case .custom, .none: nil
        }
    }
}

/// #4928, #4929. What the app reads of the widgets a user placed.
enum WidgetPlacements {
    struct Placed: Equatable, Sendable {
        /// The sources the placed Notes widgets are set to.
        var noteSources: Set<NoteSource> = []
        /// The note ids the placed Note widgets are set to.
        var notes: Set<String> = []
    }

    /// What the placed Notes and Note widgets are set to. Nil when WidgetKit
    /// cannot say: the writer then keeps what the last file holds.
    static func read(
        _ read: @Sendable () async throws -> [WidgetInfo] = { try await WidgetCenter.shared.currentConfigurations() }
    ) async -> Placed? {
        do {
            let placed = try await read()
            return Placed(
                noteSources: Set(placed.filter { $0.kind == WidgetKind.notes }.compactMap {
                    $0.widgetConfigurationIntent(of: NotesConfigurationIntent.self)?.selection
                }),
                notes: Set(placed.filter { $0.kind == WidgetKind.note }.compactMap {
                    $0.widgetConfigurationIntent(of: NoteConfigurationIntent.self)?.noteId
                })
            )
        } catch {
            Log.storage.error("the placed widgets could not be read", .code(ErrorMapping.userFacing(error).code))
            return nil
        }
    }
}

extension WidgetPlacements.Placed {
    /// What the last file of `vaultId` was written for.
    init(_ last: NotesSnapshot?, vaultId: String) {
        guard let last, last.vaultId == vaultId else {
            self.init()
            return
        }
        self.init(noteSources: last.placedSources, notes: Set(last.pinned.map { Array($0.keys) } ?? []))
    }
}
