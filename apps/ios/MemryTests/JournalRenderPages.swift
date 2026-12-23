import Foundation
import WidgetKit

@testable import Memry

// #4927. The pages `WidgetRenderTests` draws the Journal widget from: a long
// streak with a preview that runs to the 100-character cut, today not
// written yet, today not on this device, the content switch off, a Sunday
// week start, and the states around them.

enum JournalRenderPages {
    /// 2026-11-18, a Wednesday mid-month, at 09:00.
    static let now = CalendarDates.start(of: "2026-11-18").addingTimeInterval(9 * 3600)
    static let today = CalendarDates.key(now)
    static let longPreview = "Slept badly, then a long walk by the water cleared it. "
        + "Called Ana about the trip; we land on Fri"

    /// Most days of the last six weeks written, today as `todayEntry` says.
    static func page(
        today todayEntry: JournalSnapshot.Entry? = .init(level: 4, preview: longPreview, body: .present),
        streak: Int = 16,
        showContent: Bool = true,
        weekStartsOn: Int = 1
    ) -> JournalWidgetPage {
        var entries: [String: JournalSnapshot.Entry] = [:]
        for offset in 1 ... 45 where ![17, 23, 24, 31, 38].contains(offset) {
            entries[CalendarDates.addDays(today, -offset)] = JournalSnapshot.Entry(
                level: [1, 2, 3, 4, 2, 3, 1][offset % 7], preview: nil, body: .present
            )
        }
        entries[today] = todayEntry
        return JournalWidgetPage(
            today: today, streak: streak, longest: 21, entries: entries, vaultId: "vault-1", showContent: showContent,
            weekStartsOn: weekStartsOn
        )
    }

    /// One render: a state's name, its entry and the families it is drawn in.
    struct Render {
        let state: String
        let entry: JournalWidgetEntry
        let families: [WidgetFamily]

        init(_ state: String, _ entry: JournalWidgetEntry, _ families: [WidgetFamily]) {
            (self.state, self.entry, self.families) = (state, entry, families)
        }
    }

    static func entry(_ state: WidgetState<JournalWidgetPage>) -> JournalWidgetEntry {
        JournalWidgetEntry(date: now, state: state)
    }

    static let home: [WidgetFamily] = [.systemSmall, .systemMedium, .systemLarge]
    static let all: [WidgetFamily] = home + [.accessoryCircular, .accessoryInline]

    static var renders: [Render] {
        [
            Render("content", entry(.content(page())), all),
            Render("unwritten", entry(.content(page(today: nil, streak: 15))), home),
            Render("not-pulled", entry(.content(page(
                today: JournalSnapshot.Entry(level: 2, preview: "", body: .notPulled)
            ))), home),
            Render("hidden", entry(.content(page(showContent: false))), home),
            Render("sunday", entry(.content(page(weekStartsOn: 0))), [.systemLarge]),
            Render("no-streak", entry(.content(page(today: nil, streak: 0))), [.systemSmall, .accessoryCircular]),
            Render("no-snapshot", entry(.noSnapshot), [.systemSmall, .accessoryCircular]),
            Render("stale", entry(.stale), [.systemMedium]),
            Render("module-off", entry(.moduleOff(.journal)), [.systemSmall]),
            Render("sample", entry(.content(.sample(now: now))), home)
        ]
    }
}
