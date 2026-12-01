import Foundation
import WidgetKit

@testable import Memry

// #4928. The pages `WidgetRenderTests` draws the Notes widget from: a long
// Recent list with emoji, glyphs, untitled notes and long titles and folder
// names, Bookmarks with a journal day and a task, a folder, the messages, and
// the content switch off. Ages count back from the render, so each render
// reads the same.

enum NotesWidgetRenderPages {
    /// Each note's title, emoji, folder and how long ago it changed.
    private static let seeds: [(String, String?, String?, TimeInterval)] = [ // swiftlint:disable:this large_tuple
        ("Quarterly planning with the whole design and engineering group", "🗓️", "Work", 4 * 60),
        ("Reading list", "📚", "Personal", 50 * 60),
        ("", nil, nil, 3 * 3600),
        ("Trip to Lisbon", "✈️", "A folder with a very long name indeed", 9 * 3600),
        ("Product ideas", nil, "Work", 26 * 3600),
        ("Recipes", "🍝", "Personal", 2 * 86_400),
        ("Meeting notes 2027-01-12", nil, "Work", 3 * 86_400),
        ("Garden layout", "🌱", "Home", 4 * 86_400),
        ("Gift ideas", "🎁", "Personal", 6 * 86_400),
        ("Running log", nil, "Health", 9 * 86_400),
        ("Books to lend", nil, nil, 12 * 86_400),
        ("Old drafts", nil, "Archive", 40 * 86_400)
    ]

    static func page(
        _ source: NoteSource = .recent, count: Int = 37, rows: Int = 12, name: String? = nil, emoji: String? = nil,
        availability: NotesPage.Availability = .listed, showContent: Bool = true
    ) -> NotesPage {
        let now = Date()
        var shown = seeds.prefix(rows).enumerated().map { index, seed in
            NotesPage.Row(
                id: "n\(index)", target: .note(id: "n\(index)"), title: seed.0, emoji: seed.1, folder: seed.2,
                modifiedAt: now.addingTimeInterval(-seed.3)
            )
        }
        if source == .favorites, shown.count > 2 {
            shown[1] = NotesPage.Row(
                id: "j", target: .journal(date: "2027-01-15"), title: BookmarkDisplay.journalTitle("2027-01-15"),
                emoji: nil, folder: nil, modifiedAt: nil
            )
            shown[2] = NotesPage.Row(
                id: "t", target: .task(id: "t"), title: "Renew passport", emoji: nil, folder: nil, modifiedAt: nil
            )
        }
        return NotesPage(
            source: source, name: name, emoji: emoji, availability: availability, count: count, rows: shown,
            vaultId: "vault-1", showContent: showContent
        )
    }

    /// One render: a state's name, its entry and the families it is drawn in.
    struct Render {
        let state: String
        let entry: NotesEntry
        let families: [WidgetFamily]

        init(_ state: String, _ entry: NotesEntry, _ families: [WidgetFamily]) {
            (self.state, self.entry, self.families) = (state, entry, families)
        }
    }

    static func entry(_ state: WidgetState<NotesPage>, source: NoteSource = .recent) -> NotesEntry {
        NotesEntry(date: .now, source: source, state: state)
    }

    static let families: [WidgetFamily] = [.systemSmall, .systemMedium, .systemLarge]

    static var renders: [Render] {
        let folder = NoteSource.folder(path: "Work")
        return [
            Render("content", entry(.content(page())), families),
            Render("bookmarks", entry(.content(page(.favorites, count: 5, rows: 5))), families),
            Render("folder", entry(.content(page(folder, count: 2, rows: 2, name: "Work", emoji: "💼"))), families),
            Render("empty", entry(.content(page(count: 0, rows: 0))), families),
            Render("empty-bookmarks", entry(.content(page(.favorites, count: 0, rows: 0))), [.systemMedium]),
            Render("not-loaded", entry(.content(page(folder, count: 0, rows: 0, availability: .notLoaded))), families),
            Render("gone", entry(.content(page(.tag(name: "x"), count: 0, rows: 0, availability: .gone))), families),
            Render("hidden", entry(.content(page(count: 12, showContent: false))), families),
            Render(
                "hidden-folder",
                entry(.content(page(folder, count: 0, rows: 0, availability: .contentHidden, showContent: false))),
                families
            ),
            Render("no-snapshot", entry(.noSnapshot), [.systemMedium]),
            Render("stale", entry(.stale), [.systemSmall]),
            Render("sample", entry(.content(.sample(.recent))), [.systemMedium])
        ]
    }
}
