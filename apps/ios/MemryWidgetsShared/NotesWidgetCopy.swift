import Foundation

// #4928. The Notes widget's copy, and the gallery's sample page, which holds
// no vault text. Empty copy is desktop's (`common.json` widgets), and
// "Bookmarks" is the Notes root's name for desktop's bookmarks.

enum NotesWidgetCopy {
    static let name = "Notes"
    static let description = "Your recent notes, bookmarks, or the notes of a folder or a tag."
    static let recent = "Recent"
    static let bookmarks = "Bookmarks"
    static let foldersSection = "Folders"
    static let tagsSection = "Tags"
    /// A folder or a tag whose name the file does not hold.
    static let folderFallback = "Folder"
    static let tagFallback = "Tag"
    static let untitled = "Untitled"
    static let newNote = "New Note"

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
        source == .favorites ? "No bookmarks yet." : "No notes yet."
    }

    static func notLoaded(_ source: NoteSource) -> String {
        if case .tag = source { return "Open Memry to load this tag" }
        return "Open Memry to load this folder"
    }

    static func gone(_ source: NoteSource) -> String {
        if case .tag = source { return "This tag is no longer available" }
        return "This folder is no longer available"
    }

    static func contentHidden(_ source: NoteSource) -> String {
        if case .tag = source { return "Turn on Show Content in Widgets to see this tag" }
        return "Turn on Show Content in Widgets to see this folder"
    }

    /// What the count stands for, with the content switch off.
    static func count(_ count: Int, _ source: NoteSource) -> String {
        "\(count) " + unit(count, source)
    }

    /// The word under the count.
    static func unit(_ count: Int, _ source: NoteSource) -> String {
        if source == .favorites { return count == 1 ? "bookmark" : "bookmarks" }
        return count == 1 ? "note" : "notes"
    }

    /// What VoiceOver reads for a row whose title a locked device redacts.
    static func kind(_ target: NotesPage.Target) -> String {
        switch target {
        case .note: "Note"
        case .journal: "Journal day"
        case .task: "Task"
        }
    }
}

extension NotesPage {
    /// The gallery's preview and the placeholder.
    static func sample(_ source: NoteSource, now: Date = .now) -> NotesPage {
        // swiftlint:disable:next large_tuple
        let seeds: [(String, String?, String?, TimeInterval)] = [
            ("Weekly review", "🗓️", "Work", 20 * 60),
            ("Reading list", "📚", "Personal", 3 * 3600),
            ("Trip to Lisbon", "✈️", "Personal", 26 * 3600),
            ("Product ideas", nil, "Work", 2 * 86_400),
            ("Recipes", "🍝", nil, 4 * 86_400)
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
