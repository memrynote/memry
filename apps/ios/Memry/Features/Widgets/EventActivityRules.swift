import Foundation

// #4938. What the Live Activity for the next event should be, as a pure
// function of the time, the settings, today's events and the activities that
// exist; `EventActivityReconciler` performs the answer. Today's events are the
// Up Next agenda's (`CalendarWidgetExporter`, the Calendar's visible items),
// kept to timed events with an end after their start: no task, reminder,
// snooze, note or all-day item. The next one is Up Next's rule
// (`UpNextPage.first`) over those that start later today.
//
// One activity at a time. While an event runs, the activity it already has
// stays until the event ends, so its bar fills; the next event's activity is
// requested at the first reconcile after that.

/// Today's events an activity may show.
struct EventActivityToday: Equatable, Sendable {
    /// Timed events running now.
    var running: [EventActivityEvent]
    /// The event that starts next, later today.
    var next: EventActivityEvent?

    static let none = EventActivityToday(running: [], next: nil)
}

/// An activity of ours that is pending, active or stale.
struct EventActivityRecord: Equatable, Sendable {
    let id: String
    let event: EventActivityEvent
    /// Scheduled and not started yet.
    let isPending: Bool
}

/// What this device decides for the activity.
struct EventActivitySettings: Equatable, Sendable {
    /// "Live Activity for the next event".
    var isOn: Bool
    /// How long before the event the activity starts.
    var lead: TimeInterval
    /// Whether the system lets Memry show Live Activities.
    var allowed: Bool
    /// The Calendar module.
    var calendarOn: Bool

    var isActive: Bool { isOn && allowed && calendarOn }
}

/// A request for one activity.
struct EventActivityRequest: Equatable, Sendable {
    let event: EventActivityEvent
    /// When the system starts it; `now` or earlier starts it at once.
    let start: Date
}

/// The reconcile's answer.
struct EventActivityPlan: Equatable, Sendable {
    /// Activities to end at once.
    var end: [String]
    var request: EventActivityRequest?
}

enum EventActivityRules {
    /// The core's visual types of an event.
    static let eventKinds: Set<String> = ["event", "external_event"]

    /// Today's events in `file` at `now`: the day of the file that holds
    /// `now`, as the Up Next widget cuts it.
    static func today(in file: CalendarSnapshot, at now: Date, zone: TimeZone = .current) -> EventActivityToday {
        guard let key = UpNextTimeline.day(holding: now, in: file, zone: zone),
              let index = file.days.firstIndex(where: { $0.date == key }) else { return .none }
        let day = file.days[index]
        let dayStart = UpNextTimeline.dayBounds(file, zone: zone)[index]
        let rows = day.items.compactMap { id -> UpNextRow? in
            guard let item = file.items[id], !CalendarSnapshot.isStandIn(id), eventKinds.contains(item.kind),
                  !item.isAllDay, let end = item.endAt, end > item.startAt, end > now else { return nil }
            return UpNextRow(id: id, day: key, item: item)
        }
        let event = { (row: UpNextRow) in EventActivityEvent(row, vaultId: file.vaultId) }
        let upcoming = rows.filter { $0.item.startAt > now }
        return EventActivityToday(
            running: rows.filter { $0.item.startAt <= now }.compactMap(event),
            next: UpNextPage.first(upcoming, todayStart: dayStart).flatMap(event)
        )
    }

    /// - Parameter replacePending: the lead time changed, so a pending
    ///   activity, scheduled with the old one, is requested again.
    static func plan(
        now: Date,
        settings: EventActivitySettings,
        today: EventActivityToday,
        activities: [EventActivityRecord],
        replacePending: Bool = false
    ) -> EventActivityPlan {
        let endAll = EventActivityPlan(end: activities.map(\.id), request: nil)
        guard settings.isActive else { return endAll }
        // A running event keeps the activity it has.
        let running = activities.first { record in today.running.contains { record.event.matches($0) } }
        guard let candidate = running?.event ?? today.next else { return endAll }
        let keep = running ?? activities.first {
            $0.event.matches(candidate) && !(replacePending && $0.isPending)
        }
        let request = keep == nil
            ? EventActivityRequest(
                event: candidate, start: max(now, candidate.state.startAt.addingTimeInterval(-settings.lead))
            )
            : nil
        return EventActivityPlan(end: activities.filter { $0.id != keep?.id }.map(\.id), request: request)
    }
}
