import AppIntents
import CryptoKit
import Foundation

// #4928. What a Notes widget lists: the recently changed notes, the bookmarks,
// or the notes of one folder or one tag. The `source` parameter stores `id`:
// `recent`, `favorites`, `folder:<path>` or `tag:<name>`. iOS keeps that
// string for every placed widget, so the forms never change, and a
// well-formed id names its source without a snapshot: a widget keeps its
// folder across a sign-out or a cleared snapshot.

enum NoteSource: Hashable, Sendable {
    case recent
    case favorites
    case folder(path: String)
    case tag(name: String)

    static let recentId = "recent"
    static let favoritesId = "favorites"
    static let folderPrefix = "folder:"
    static let tagPrefix = "tag:"

    /// The source a stored value names. Unset, unknown or malformed is Recent.
    init(_ value: String?) {
        guard let value else { self = .recent; return }
        if value == Self.favoritesId {
            self = .favorites
        } else if value.hasPrefix(Self.folderPrefix), value.count > Self.folderPrefix.count {
            self = .folder(path: String(value.dropFirst(Self.folderPrefix.count)))
        } else if value.hasPrefix(Self.tagPrefix), value.count > Self.tagPrefix.count {
            self = .tag(name: String(value.dropFirst(Self.tagPrefix.count)))
        } else {
            self = .recent
        }
    }

    /// The stored value.
    var id: String {
        switch self {
        case .recent: Self.recentId
        case .favorites: Self.favoritesId
        case let .folder(path): Self.folderPrefix + path
        case let .tag(name): Self.tagPrefix + name
        }
    }

    /// The key of a folder's or a tag's list in `notes.json`: a digest of the
    /// vault and the id, so the file never holds a folder or tag name, even
    /// with the content switch off. Nil for Recent and Bookmarks, which have
    /// fields of their own.
    func listKey(vaultId: String) -> String? {
        switch self {
        case .recent, .favorites: return nil
        case .folder, .tag:
            let digest = SHA256.hash(data: Data("\(vaultId)\n\(id)".utf8))
            return digest.map { String(format: "%02x", $0) }.joined()
        }
    }
}

/// The edit sheet's `source` picker: Recent and Bookmarks, then the folders
/// and tags of the last `notes.json`. With the content switch off the file
/// lists no folder and no tag, and the picker offers the two fixed sources.
struct NoteSourceOptions: DynamicOptionsProvider {
    var store = WidgetSnapshotStore.shared

    struct Section: Equatable {
        let title: String?
        let items: [Item]
    }

    struct Item: Equatable {
        let id: String
        let title: String
    }

    func results() async throws -> ItemCollection<String> {
        ItemCollection(sections: Self.sections(store.read(NotesSnapshot.self).value).map { section in
            let items = section.items.map { IntentItem($0.id, title: LocalizedStringResource(stringLiteral: $0.title)) }
            guard let title = section.title else { return ItemSection(items: items) }
            return ItemSection(LocalizedStringResource(stringLiteral: title), items: items)
        })
    }

    static func sections(_ file: NotesSnapshot?) -> [Section] {
        var sections = [Section(title: nil, items: [NoteSource.recent, .favorites].map {
            Item(id: $0.id, title: NotesWidgetCopy.fixedTitle($0))
        })]
        if let folders = file?.folders, !folders.isEmpty {
            sections.append(Section(title: NotesWidgetCopy.foldersSection, items: folders.map {
                Item(id: NoteSource.folder(path: $0.path).id, title: $0.path)
            }))
        }
        if let tags = file?.tags, !tags.isEmpty {
            sections.append(Section(title: NotesWidgetCopy.tagsSection, items: tags.map {
                Item(id: NoteSource.tag(name: $0.name).id, title: "#" + $0.name)
            }))
        }
        return sections
    }
}
