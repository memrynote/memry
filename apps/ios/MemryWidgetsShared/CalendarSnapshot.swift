import Foundation

// #4925. `calendar.json`: the agenda of seven local days, as the Calendar's
// day view shows each day minus tasks, written by the app from the core's
// range and the user's type and source switches. The widget never filters or
// sorts events: it picks from these days by the time of the entry.
//
// A shipped format (see `WidgetSnapshotStore`): fields are added
// optional-with-default; any other change bumps `schema`.

struct CalendarSnapshot: WidgetSnapshotFile, Equatable {
    static let fileName = "calendar.json"
    static let supportedSchema = 1
    /// Days the file covers, starting with the day it was written.
    static let dayCount = 7

    /// The agenda of one local day.
    struct Day: Codable, Equatable, Sendable {
        /// `YYYY-MM-DD`.
        var date: String
        /// Item ids (`projectionId`) in the day view's order: all-day first,
        /// then by start.
        var items: [String]
        /// The day's first instant where the app cut it. Absent in a file of
        /// a build before it.
        var startAt: Date?
        /// How many items the day had not over at the write, `items` the
        /// first of them. Absent in a file of a build before it, whose
        /// `items` were all the day's.
        var count: Int?
        /// Where `items` stop holding all the day's items: the start of the
        /// first one past them. Absent when `items` hold them all, and in a
        /// file of a build before it.
        var coveredUntil: Date?
    }

    /// One item a day refers to.
    struct Item: Codable, Equatable, Sendable {
        /// Absent with "Show Content in Widgets" off.
        var title: String?
        var startAt: Date
        /// Absent for a point in time, such as a reminder.
        var endAt: Date?
        var isAllDay: Bool
        /// The item's own or its calendar's colour, `#rrggbb`.
        var color: String?
        /// The core's visual type: `event`, `external_event`, `reminder`,
        /// `snooze`, `note`, `note_date`.
        var kind: String
    }

    var schema = CalendarSnapshot.supportedSchema
    var vaultId: String
    var writtenAt: Date
    /// Seven days from the day of the write. Empty with Calendar turned off.
    var days: [Day]
    /// Keyed by item id.
    var items: [String: Item]
    /// #4926. For each day of the write day's month and of the next month
    /// that has items, how many the Calendar shows on it, tasks left out;
    /// the Month widget dots those days. Absent with Calendar turned off and
    /// in a file of a build before it.
    var marks: [String: Int]?

    func day(_ date: String) -> Day? {
        days.first { $0.date == date }
    }

    /// With the content switch off a note property's projection id, which
    /// holds the property's name, is written as this prefix and a number;
    /// such an item links to its day alone.
    static let standInPrefix = "stand-in:"

    static func isStandIn(_ id: String) -> Bool {
        id.hasPrefix(standInPrefix)
    }
}

extension CalendarSnapshot.Item {
    /// What the widget calls the item: its title, or with the content switch
    /// off what it is.
    var displayTitle: String {
        title ?? (kind == "reminder" ? UpNextCopy.reminder : UpNextCopy.event)
    }

    /// Whether the item is over at `date`. An all-day item lasts the days
    /// that list it; a point in time is over once it is reached.
    func hasEnded(at date: Date) -> Bool {
        guard !isAllDay else { return false }
        return date >= (endAt ?? startAt)
    }

    /// Whether the item, listed on the day starting at `dayStart`, is a stay
    /// begun on an earlier day that lasts over a day, such as a hotel; a
    /// flight overnight lasts a day at most and is not.
    func isStay(on dayStart: Date) -> Bool {
        startAt < dayStart && (endAt ?? startAt).timeIntervalSince(startAt) > 86400
    }

    /// Whether the item runs at `date`: a timed item between its start and
    /// its end. A point in time never runs.
    func isRunning(at date: Date) -> Bool {
        guard !isAllDay, let endAt else { return false }
        return startAt <= date && date < endAt
    }
}
