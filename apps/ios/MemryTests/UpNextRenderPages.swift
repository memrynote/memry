import Foundation
import WidgetKit

@testable import Memry

// #4925. The pages `WidgetRenderTests` draws the Up Next widget from: a day
// with a meeting running, a long agenda over three days, a today with nothing
// left, an empty week and the states around them. Times are relative to the
// render's own clock, because the relative time is a live `Text` that reads
// the real date.

enum UpNextRenderPages {
    /// The render's clock, on the minute.
    static let now = Date(timeIntervalSince1970: (Date().timeIntervalSince1970 / 60).rounded(.down) * 60)
    private static let today = TaskDates.key(now)
    private static let midnight = Calendar.current.startOfDay(for: now)

    private static func day(_ offset: Int) -> (key: String, start: Date) {
        let start = Calendar.current.date(byAdding: .day, value: offset, to: midnight) ?? midnight
        return (TaskDates.key(start), start)
    }

    private static func item(
        _ title: String, from minutes: Double, for length: Double?, kind: String = "event", color: String? = nil,
        showContent: Bool
    ) -> CalendarSnapshot.Item {
        CalendarSnapshot.Item(
            title: showContent ? title : nil, startAt: now.addingTimeInterval(minutes * 60),
            endAt: length.map { now.addingTimeInterval((minutes + $0) * 60) }, isAllDay: false, color: color, kind: kind
        )
    }

    private static func allDay(_ title: String, day offset: Int, showContent: Bool) -> CalendarSnapshot.Item {
        CalendarSnapshot.Item(
            title: showContent ? title : nil, startAt: day(offset).start, endAt: day(offset + 1).start,
            isAllDay: true, color: nil, kind: "event"
        )
    }

    /// Today: an all-day offsite, a standup running, then four more; then
    /// tomorrow and the day after.
    static func page(showContent: Bool = true, todayLeft: Bool = true) -> UpNextPage {
        let tomorrow = day(1).start.timeIntervalSince(now) / 60
        let later = day(2).start.timeIntervalSince(now) / 60
        var items: [String: CalendarSnapshot.Item] = [
            "offsite": allDay("Quarterly offsite planning", day: 0, showContent: showContent),
            "dentist": item("Dentist", from: tomorrow + 9 * 60, for: 45, showContent: showContent),
            "holiday": allDay("Holiday", day: 1, showContent: showContent),
            "lunch": item("Lunch with Ana", from: tomorrow + 12 * 60, for: 60, kind: "external_event",
                          showContent: showContent),
            "flight": item("Flight to Lisbon", from: later + 7 * 60, for: 180, color: "#039be5",
                           showContent: showContent),
            "pay": item("Pay rent", from: later + 10 * 60, for: nil, kind: "reminder", showContent: showContent)
        ]
        var todayIds = ["offsite"]
        if todayLeft {
            items["standup"] = item("Team standup", from: -10, for: 30, showContent: showContent)
            items["review"] = item("Design review with the whole product team", from: 45, for: 60,
                                   color: "#d50000", showContent: showContent)
            items["call"] = item("Call the bank", from: 120, for: nil, kind: "reminder", showContent: showContent)
            items["focus"] = item("Focus time", from: 180, for: 90, showContent: showContent)
            items["gym"] = item("Gym", from: 300, for: 60, kind: "external_event", showContent: showContent)
            todayIds += ["standup", "review", "call", "focus", "gym"]
        } else {
            items["offsite"] = nil
            todayIds = []
        }
        let file = CalendarSnapshot(
            vaultId: "vault-1", writtenAt: now,
            days: [
                CalendarSnapshot.Day(date: today, items: todayIds),
                CalendarSnapshot.Day(date: day(1).key, items: ["holiday", "dentist", "lunch"]),
                CalendarSnapshot.Day(date: day(2).key, items: ["flight", "pay"])
            ],
            items: items
        )
        return UpNextPage(file: file, at: now, today: today, showContent: showContent)
    }

    /// Nothing in the seven days.
    static func empty() -> UpNextPage {
        let file = CalendarSnapshot(
            vaultId: "vault-1", writtenAt: now, days: [CalendarSnapshot.Day(date: today, items: [])], items: [:]
        )
        return UpNextPage(file: file, at: now, today: today, showContent: true)
    }

    /// Only an all-day item left today.
    static func allDayNext() -> UpNextPage {
        let file = CalendarSnapshot(
            vaultId: "vault-1", writtenAt: now, days: [CalendarSnapshot.Day(date: today, items: ["offsite"])],
            items: ["offsite": allDay("Quarterly offsite planning", day: 0, showContent: true)]
        )
        return UpNextPage(file: file, at: now, today: today, showContent: true)
    }

    /// One render: a state's name, its entry and the families it is drawn in.
    struct Render {
        let state: String
        let entry: UpNextEntry
        let families: [WidgetFamily]

        init(_ state: String, _ entry: UpNextEntry, _ families: [WidgetFamily]) {
            (self.state, self.entry, self.families) = (state, entry, families)
        }
    }

    static func entry(_ state: WidgetState<UpNextPage>) -> UpNextEntry {
        UpNextEntry(date: now, state: state)
    }
}
