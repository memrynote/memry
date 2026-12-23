import Foundation
import WidgetKit

@testable import Memry

// #4930. The pages `WidgetRenderTests` draws the Inbox widget from: a long
// Inbox with every type and long titles, one type, Inbox Zero and the content
// switch off. Ages count back from the render, so each render reads the same.

enum InboxWidgetRenderPages {
    /// Each capture's title and how long ago it was captured.
    private static let seeds: [InboxSnapshot.Item] = [
        seed("link", "How to build a second brain without losing the first one", 4 * 60),
        seed("voice", "Idea for the garden layout and the new shed", 50 * 60),
        seed("note", "Gift ideas for Ana", 3 * 3600),
        seed("image", "Whiteboard sketch from the planning session", 9 * 3600),
        seed("reminder", "Renew passport", 26 * 3600),
        seed("pdf", "Lease agreement 2026", 2 * 86_400),
        seed("social", "Thread on local-first software", 3 * 86_400),
        seed("clip", "Quote from chapter four", 4 * 86_400),
        seed("link", "The best pasta recipe", 6 * 86_400),
        seed("video", "Conference talk on CRDTs", 9 * 86_400),
        seed("note", "Packing list", 12 * 86_400),
        seed("link", "Notes on sleep", 40 * 86_400)
    ]

    /// `ago` is stored as `createdAt` seconds since 1970 and counted back
    /// from the render in `page`.
    private static func seed(_ type: String, _ title: String, _ ago: TimeInterval) -> InboxSnapshot.Item {
        InboxSnapshot.Item(type: type, title: title, createdAt: Date(timeIntervalSince1970: ago))
    }

    static func page(
        _ filter: InboxTypeFilter = .all, count: Int = 23, rows: Int = 12, showContent: Bool = true
    ) -> InboxPage {
        let now = Date()
        let shown = seeds.enumerated()
            .filter { filter.itemType == nil || $0.element.type == filter.itemType }
            .prefix(rows)
            .map { index, seed in
                let ago = seed.createdAt.timeIntervalSince1970
                let title = showContent ? seed.title : nil
                return InboxPage.Row(
                    id: "i\(index)",
                    item: InboxSnapshot.Item(type: seed.type, title: title, createdAt: now.addingTimeInterval(-ago))
                )
            }
        return InboxPage(
            filter: filter, waiting: count, rows: Array(shown), vaultId: "vault-1", showContent: showContent
        )
    }

    /// One render: a state's name, its entry and the families it is drawn in.
    struct Render {
        let state: String
        let entry: InboxEntry
        let families: [WidgetFamily]

        init(_ state: String, _ entry: InboxEntry, _ families: [WidgetFamily]) {
            (self.state, self.entry, self.families) = (state, entry, families)
        }
    }

    static func entry(_ state: WidgetState<InboxPage>, filter: InboxTypeFilter = .all) -> InboxEntry {
        InboxEntry(date: .now, filter: filter, state: state)
    }

    static let families: [WidgetFamily] = [
        .systemSmall, .systemMedium, .systemLarge, .accessoryCircular, .accessoryInline
    ]

    static var renders: [Render] {
        let system: [WidgetFamily] = [.systemSmall, .systemMedium, .systemLarge]
        return [
            Render("content", entry(.content(page())), families),
            Render("links", entry(.content(page(.link, count: 3))), families),
            Render("one", entry(.content(page(count: 1, rows: 1))), [.systemMedium, .systemLarge]),
            Render("zero", entry(.content(page(count: 0, rows: 0))), families),
            Render("hidden", entry(.content(page(showContent: false))), system),
            Render("no-snapshot", entry(.noSnapshot), [.systemMedium, .accessoryCircular]),
            Render("stale", entry(.stale), [.systemSmall]),
            Render("module-off", entry(.moduleOff(.inbox)), [.systemMedium]),
            Render("sample", entry(.content(.sample(.all))), [.systemMedium])
        ]
    }
}
