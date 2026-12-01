import Foundation

// #4927. `journal.json`: the streak of seven local days from the day of the
// write, and the days with an entry in the month before, the month of and the
// month after the write, written by the app from the core's `month` and
// `streak` reads. The widget never counts a streak or measures an entry: it
// picks the day that holds the entry's date and draws what the file says.
//
// A shipped format (see `WidgetSnapshotStore`): fields are added
// optional-with-default; any other change, a new `Body` value among them,
// bumps `schema`.

struct JournalSnapshot: WidgetSnapshotFile, Equatable {
    static let fileName = "journal.json"
    static let supportedSchema = 1
    /// Days the file covers, starting with the day it was written.
    static let dayCount = 7

    /// One local day of the seven.
    struct Day: Codable, Equatable, Sendable {
        /// `YYYY-MM-DD`.
        var date: String
        /// The day's first instant where the app cut it.
        var startAt: Date
        /// The core's streak with this day as today (`streak(today:)`).
        var streak: Int
        var longest: Int
    }

    /// Where a day's body is (`JournalBody`).
    enum Body: String, Codable, Sendable {
        case present
        /// The day exists but its body has not reached this device.
        case notPulled
        case empty
    }

    /// A day that has an entry.
    struct Entry: Codable, Equatable, Sendable {
        /// The core's activity level, 0-4.
        var level: Int
        /// The core's preview, at most 100 characters. Absent with "Show
        /// Content in Widgets" off.
        var preview: String?
        var body: Body
    }

    var schema = JournalSnapshot.supportedSchema
    var vaultId: String
    var writtenAt: Date
    /// Seven days from the day of the write. Empty with Journal turned off.
    var days: [Day]
    /// Keyed by `YYYY-MM-DD`: every day with an entry from the first of the
    /// month before the write to the last of the month after it.
    var entries: [String: Entry]
}
