import Foundation

// #4926. The Month widget's own copy and the gallery's sample page, which
// holds no vault text.

enum MonthCopy {
    static let name = String(localized: "Month", comment: "Widget name: the month calendar")
    static let description = String(localized: "This month at a glance, beside today's events.")

    /// "November 2026".
    static func title(_ day: String) -> String {
        CalendarDates.start(of: day).formatted(.dateTime.month(.wide).year())
    }

    /// The weekday's initial over a column.
    static func initial(_ day: String) -> String {
        CalendarDates.start(of: day).formatted(.dateTime.weekday(.narrow))
    }

    /// The day's number in the cell.
    static func number(_ day: String) -> String {
        CalendarDates.start(of: day).formatted(.dateTime.day())
    }

    /// What VoiceOver reads for a cell: "Monday, November 3, 2 events".
    static func cell(_ day: String, count: Int) -> String {
        let date = CalendarDates.start(of: day).formatted(.dateTime.weekday(.wide).month(.wide).day())
        switch count {
        case 0: return date
        case 1: return String(localized: "\(date), 1 event")
        default: return String(localized: "\(date), \(count) events")
        }
    }
}

extension MonthPage {
    /// The gallery's preview and the placeholder: Up Next's sample morning in
    /// a month with a few busy days.
    static func sample(now: Date = .now, weekStartsOn: Int = 1) -> MonthPage {
        let agenda = UpNextPage.sample(now: now)
        let first = String(agenda.today.prefix(7)) + "-01"
        let busy = [2, 5, 9, 12, 16, 20, 23, 27].map { CalendarDates.addDays(first, $0) }
        var marks = Dictionary(uniqueKeysWithValues: busy.map { ($0, 1) })
        marks[agenda.today] = 3
        return MonthPage(agenda: agenda, marks: marks, weekStartsOn: weekStartsOn)
    }
}
