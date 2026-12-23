import Foundation
import WidgetKit

@testable import Memry

// #4926. The pages `WidgetRenderTests` draws the Month widget from: this
// month beside Up Next's render agenda with Monday and with Sunday as week
// start, a month of six rows with nothing left today, content hidden, and
// the states around them.

enum MonthRenderPages {
    typealias Pages = UpNextRenderPages

    /// Marks on a few days of the agenda's month, today among them.
    private static func marks(_ agenda: UpNextPage) -> [String: Int] {
        let first = String(agenda.today.prefix(7)) + "-01"
        var marks = Dictionary(uniqueKeysWithValues: [0, 3, 4, 10, 17, 18, 24].map {
            (CalendarDates.addDays(first, $0), 1)
        })
        marks[agenda.today] = 6
        return marks
    }

    static func page(weekStartsOn: Int = 1, showContent: Bool = true, todayLeft: Bool = true) -> MonthPage {
        let agenda = Pages.page(showContent: showContent, todayLeft: todayLeft)
        return MonthPage(agenda: agenda, marks: marks(agenda), weekStartsOn: weekStartsOn)
    }

    /// August 2026 from Monday, six rows; nothing on its 12th.
    static func sixRows() -> MonthPage {
        let file = CalendarSnapshot(
            vaultId: "vault-1", writtenAt: Pages.now, days: [CalendarSnapshot.Day(date: "2026-08-12", items: [])],
            items: [:]
        )
        let agenda = UpNextPage(
            file: file, at: CalendarDates.start(of: "2026-08-12"), today: "2026-08-12", showContent: true
        )
        return MonthPage(agenda: agenda, marks: ["2026-08-03": 1, "2026-08-31": 2], weekStartsOn: 1)
    }

    /// One render: a state's name, its entry and the families it is drawn in.
    struct Render {
        let state: String
        let entry: MonthEntry
        let families: [WidgetFamily]

        init(_ state: String, _ entry: MonthEntry, _ families: [WidgetFamily]) {
            (self.state, self.entry, self.families) = (state, entry, families)
        }
    }

    static func entry(_ state: WidgetState<MonthPage>) -> MonthEntry {
        MonthEntry(date: Pages.now, state: state)
    }
}
