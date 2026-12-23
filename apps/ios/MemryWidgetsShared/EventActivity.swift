import ActivityKit
import Foundation

// #4938. The Live Activity for the next timed event of today. The app requests
// it (`EventActivityReconciler`), the extension draws it
// (`EventLiveActivity`). iOS keeps a running activity across an app update, so
// the field names of the attributes and the content state are final: a field
// is added optional, never renamed or removed. Static and dynamic data stay
// far under the 4 KB ActivityKit allows: two ids, a title cut to
// `titleLimit` characters, two dates and a colour.

struct EventActivityAttributes: ActivityAttributes, Hashable {
    struct ContentState: Codable, Hashable, Sendable {
        /// The event's title, or "Event" with "Show Content in Widgets" off.
        var title: String
        var startAt: Date
        var endAt: Date
        /// The event's own or its calendar's colour, `#rrggbb`.
        var colorHex: String?
    }

    var vaultId: String
    /// The event's `projectionId`, which the calendar link opens.
    var eventId: String

    /// Most characters of a title the activity carries.
    static let titleLimit = 120
}

/// One event as an activity shows it.
struct EventActivityEvent: Hashable, Sendable {
    var attributes: EventActivityAttributes
    var state: EventActivityAttributes.ContentState

    /// `row` of the Up Next agenda, whose title the app already left out
    /// with the content switch off.
    init?(_ row: UpNextRow, vaultId: String) {
        guard let endAt = row.item.endAt else { return nil }
        attributes = EventActivityAttributes(vaultId: vaultId, eventId: row.id)
        state = EventActivityAttributes.ContentState(
            title: String(row.item.displayTitle.prefix(EventActivityAttributes.titleLimit)),
            startAt: row.item.startAt,
            endAt: endAt,
            colorHex: row.item.color
        )
    }

    init(attributes: EventActivityAttributes, state: EventActivityAttributes.ContentState) {
        self.attributes = attributes
        self.state = state
    }

    /// Whether `other` shows the same event the same way. Times match to the
    /// second: ActivityKit stores the state encoded, and a date may come back
    /// a fraction off.
    func matches(_ other: EventActivityEvent) -> Bool {
        attributes == other.attributes
            && state.title == other.state.title
            && state.colorHex == other.state.colorHex
            && abs(state.startAt.timeIntervalSince(other.state.startAt)) < 1
            && abs(state.endAt.timeIntervalSince(other.state.endAt)) < 1
    }
}

extension EventActivityAttributes {
    /// The calendar link that opens the event on its day.
    func url(_ state: ContentState, zone: TimeZone = .current) -> URL {
        let day = TaskDates.key(state.startAt, zone: zone)
        return AppLink(destination: .calendar(date: day, event: eventId), vaultId: vaultId).url
    }
}

enum EventActivityCopy {
    static let ended = String(localized: "Ended", comment: "Label: the event has ended")
    static let starts = String(localized: "Starts", comment: "Label before the time the event starts")
}
