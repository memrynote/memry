import Foundation

// #4928. The Notes widget's copy, and the gallery's sample page, which holds
// no vault text. Empty copy is desktop's (`common.json` widgets), and
// "Bookmarks" is the Notes root's name for desktop's bookmarks.

enum NotesWidgetCopy {
    static let name = String(localized: "Notes")
    static let description = String(localized: "Your recent notes, bookmarks, or the notes of a folder or a tag.")
    static let recent = String(localized: "Recent", comment: "Notes source: recently edited notes")
    static let bookmarks = String(localized: "Bookmarks")
    static let foldersSection = String(localized: "Folders")
    static let tagsSection = String(localized: "Tags")
    /// A folder or a tag whose name the file does not hold.
    static let folderFallback = String(localized: "Folder")
    static let tagFallback = String(localized: "Tag", comment: "Noun: a note tag")
    static let untitled = String(localized: "Untitled")
    static let newNote = String(localized: "New Note")

    /// The picker's label for Recent and Bookmarks.
    static func fixedTitle(_ source: NoteSource) -> String {
        source == .favorites ? bookmarks : recent
    }

    /// The header's title.
    static func title(_ source: NoteSource, name: String?) -> String {
        switch source {
        case .recent, .favorites: fixedTitle(source)
        case .folder: name ?? folderFallback
        case .tag: name.map { "#" + $0 } ?? tagFallback
        }
    }

    static func empty(_ source: NoteSource) -> String {
        source == .favorites ? String(localized: "No bookmarks yet.") : String(localized: "No notes yet.")
    }

    static func notLoaded(_ source: NoteSource) -> String {
        if case .tag = source { return String(localized: "Open Memry to load this tag") }
        return String(localized: "Open Memry to load this folder")
    }

    static func gone(_ source: NoteSource) -> String {
        if case .tag = source { return String(localized: "This tag is no longer available") }
        return String(localized: "This folder is no longer available")
    }

    static func contentHidden(_ source: NoteSource) -> String {
        if case .tag = source { return String(localized: "Turn on Show Content in Widgets to see this tag") }
        return String(localized: "Turn on Show Content in Widgets to see this folder")
    }

    /// What the count stands for, with the content switch off.
    static func count(_ count: Int, _ source: NoteSource) -> String {
        if source == .favorites {
            return count == 1 ? String(localized: "\(count) bookmark") : String(localized: "\(count) bookmarks")
        }
        return count == 1 ? String(localized: "\(count) note") : String(localized: "\(count) notes")
    }

    /// The word under the count.
    static func unit(_ count: Int, _ source: NoteSource) -> String {
        if source == .favorites {
            return count == 1 ? String(localized: "bookmark", comment: "Under a count of bookmarks")
                : String(localized: "bookmarks", comment: "Under a count of bookmarks")
        }
        return count == 1 ? String(localized: "note", comment: "Under a count of notes")
            : String(localized: "notes", comment: "Under a count of notes")
    }

    /// What VoiceOver reads for a row whose title a locked device redacts.
    static func kind(_ target: NotesPage.Target) -> String {
        switch target {
        case .note: String(localized: "Note", comment: "Kind of a widget row: a note")
        case .journal: String(localized: "Journal day")
        case .task: String(localized: "Task")
        }
    }
}

extension NotesPage {
    /// The gallery's preview and the placeholder.
    static func sample(_ source: NoteSource, now: Date = .now) -> NotesPage {
        let work = String(localized: "Work", comment: "Sample folder name")
        let personal = String(localized: "Personal", comment: "Sample folder name")
        // swiftlint:disable:next large_tuple
        let seeds: [(String, String?, String?, TimeInterval)] = [
            (String(localized: "Weekly review"), "🗓️", work, 20 * 60),
            (String(localized: "Reading list"), "📚", personal, 3 * 3600),
            (String(localized: "Trip to Lisbon"), "✈️", personal, 26 * 3600),
            (String(localized: "Product ideas"), nil, work, 2 * 86_400),
            (String(localized: "Recipes"), "🍝", nil, 4 * 86_400)
        ]
        let rows = seeds.enumerated().map { index, seed in
            Row(
                id: "sample-\(index)", target: .note(id: "sample-\(index)"), title: seed.0, emoji: seed.1,
                folder: seed.2, modifiedAt: now - seed.3
            )
        }
        return NotesPage(
            source: source, name: nil, emoji: nil, availability: .listed, count: 9, rows: rows, vaultId: "sample",
            showContent: true
        )
    }
}
