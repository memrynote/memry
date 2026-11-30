import Foundation
import WidgetKit

// #4926. The Month widget's timeline: the entries of Up Next's timeline from
// the same `calendar.json`, each drawing the month of its own day beside that
// day's agenda. Up Next has an entry at the start of each day of the file,
// never moved, so the grid turns to the next month on its first day; its
// entries at each start and end move the agenda's "Now" and drop the items
// that are over, and its last entry is the stale one. A file written before
// `marks` existed draws "Open Memry" until the app writes again. The kind is
// stored by iOS for every placed widget and never changes.

extension WidgetKind {
    static let month = "memry.month"
}

/// What one entry of the Month widget draws.
struct MonthPage: Equatable {
    /// Today's agenda as Up Next has it at the entry's date.
    let agenda: UpNextPage
    /// The month of today in whole weeks from the vault's week start, as the
    /// Calendar's month view lays it out.
    let grid: [String]
    /// The days of today's month the Calendar shows items on, with how many.
    let marks: [String: Int]

    init(agenda: UpNextPage, marks: [String: Int], weekStartsOn: Int) {
        self.agenda = agenda
        grid = CalendarDates.monthGrid(agenda.today, weekStartsOn: weekStartsOn)
        let month = String(agenda.today.prefix(7))
        self.marks = marks.filter { $0.key.hasPrefix(month) && $0.value > 0 }
    }

    var today: String { agenda.today }

    /// The weeks of the grid, seven days each.
    var weeks: [[String]] {
        stride(from: 0, to: grid.count, by: 7).map { Array(grid[$0 ..< min($0 + 7, grid.count)]) }
    }

    /// Whether `day` falls in today's month; the grid dims the others and
    /// marks none of them.
    func isInMonth(_ day: String) -> Bool {
        day.prefix(7) == today.prefix(7)
    }

    /// Today's rows, as many as Up Next keeps.
    var todayAgenda: UpNextDay {
        agenda.days.first { $0.date == today } ?? UpNextDay(date: today, rows: [], count: 0)
    }

    /// The Calendar on `day`, in this vault.
    func url(_ day: String) -> URL {
        AppLink(destination: .calendar(date: day, event: nil), vaultId: agenda.vaultId).url
    }
}

struct MonthEntry: TimelineEntry {
    let date: Date
    let state: WidgetState<MonthPage>
}

enum MonthTimeline {
    static func timeline(
        file: SnapshotRead<CalendarSnapshot>,
        meta: SnapshotRead<WidgetMeta>,
        now: Date,
        zone: TimeZone = .current
    ) -> Timeline<MonthEntry> {
        let agenda = UpNextTimeline.timeline(file: file, meta: meta, now: now, zone: zone)
        let entries = agenda.entries.map { month($0, file: file, meta: meta) }
        // Only content moves on; the other states wait for the app.
        guard let first = entries.first, case .content = first.state else {
            return Timeline(entries: Array(entries.prefix(1)), policy: .never)
        }
        return Timeline(entries: entries, policy: agenda.policy)
    }

    /// The entry for `date`: the month and agenda of the file's day that
    /// holds `date`.
    static func entry(
        file: SnapshotRead<CalendarSnapshot>,
        meta: SnapshotRead<WidgetMeta>,
        at date: Date,
        zone: TimeZone = .current
    ) -> MonthEntry {
        month(UpNextTimeline.entry(file: file, meta: meta, at: date, zone: zone), file: file, meta: meta)
    }

    private static func month(
        _ entry: UpNextEntry, file: SnapshotRead<CalendarSnapshot>, meta: SnapshotRead<WidgetMeta>
    ) -> MonthEntry {
        let state: WidgetState<MonthPage>
        switch entry.state {
        case let .content(agenda):
            if let marks = file.value?.marks, let meta = meta.value {
                state = .content(MonthPage(agenda: agenda, marks: marks, weekStartsOn: meta.calendarWeekStartsOn))
            } else {
                state = .noSnapshot
            }
        case .empty: state = .empty
        case .noSnapshot: state = .noSnapshot
        case .stale: state = .stale
        case let .moduleOff(module): state = .moduleOff(module)
        }
        return MonthEntry(date: entry.date, state: state)
    }
}
