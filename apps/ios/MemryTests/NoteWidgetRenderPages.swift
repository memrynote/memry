import Foundation
import WidgetKit

@testable import Memry

// #4929. The cards `WidgetRenderTests` draws the Note widget from: a long
// title and a full 100-character excerpt with an emoji and a folder, an
// untitled note with no emoji, a body not on this device, a file note, the
// messages, and the content switch off.

enum NoteWidgetRenderPages {
    static let excerpt = "Agenda for the offsite: travel on Monday, workshops Tuesday and Wednesday, "
        + "then a retro on the last..."

    static func card(
        _ status: NoteCard.Status = .readable,
        title: String? = "Quarterly planning with the whole design and engineering group",
        emoji: String? = "🗓️", folder: String? = "A folder with a very long name indeed", excerpt: String? = excerpt,
        showContent: Bool = true
    ) -> NoteCard {
        // As `NoteTimeline.card` makes them: a card with a message names no
        // note's text.
        let named = status == .readable || status == .notPulled
        return NoteCard(
            noteId: status == .unchosen ? nil : "n1", status: status, title: named ? title : nil,
            emoji: named ? emoji : nil, folder: named ? folder : nil,
            modifiedAt: Date(timeIntervalSince1970: 1_800_000_000), excerpt: named ? excerpt : nil, vaultId: "vault-1",
            showContent: showContent
        )
    }

    struct Render {
        let state: String
        let entry: NoteEntry
        let families: [WidgetFamily]

        init(_ state: String, _ entry: NoteEntry, _ families: [WidgetFamily]) {
            (self.state, self.entry, self.families) = (state, entry, families)
        }
    }

    static func entry(_ state: WidgetState<NoteCard>) -> NoteEntry {
        NoteEntry(date: .now, noteId: "n1", state: state)
    }

    static let families: [WidgetFamily] = [.systemSmall, .systemMedium, .systemLarge]

    static var renders: [Render] {
        [
            Render("content", entry(.content(card())), families),
            Render("untitled", entry(.content(card(title: "", emoji: nil, folder: nil, excerpt: "Short."))), families),
            Render("not-pulled", entry(.content(card(.notPulled, title: "Trip to Lisbon", excerpt: nil))), families),
            Render("file", entry(.content(card(title: "Scan of the lease", emoji: nil, excerpt: nil))), families),
            Render("unchosen", entry(.content(card(.unchosen))), families),
            Render("not-loaded", entry(.content(card(.notLoaded))), [.systemSmall, .systemMedium]),
            Render("missing", entry(.content(card(.missing))), families),
            Render(
                "hidden",
                entry(.content(card(title: nil, emoji: nil, folder: nil, excerpt: nil, showContent: false))),
                families
            ),
            Render("unchosen-hidden", entry(.content(card(.unchosen, showContent: false))), [.systemSmall]),
            Render("no-snapshot", entry(.noSnapshot), [.systemSmall]),
            Render("stale", entry(.stale), [.systemSmall]),
            Render("sample", entry(.content(.sample)), [.systemSmall, .systemMedium])
        ]
    }
}
