import Foundation

// #4938. What the Live Activity for the next event should be, as a pure
// function of the time, the settings, today's events and the activities that
// exist; `EventActivityReconciler` performs the answer. Today's events are the
// Up Next agenda's (`CalendarWidgetExporter`, the Calendar's visible items),
// kept to timed events with an end after their start: no task, reminder,
// snooze, note or all-day item. The next one is Up Next's rule
// (`UpNextPage.first`) over those that start later today.
//
// One activity at a time, but for the hand-over. While an event runs, its
// activity stays shown, so its bar fills, and is updated when the event
// changes, until the next event's lead time; with several running, the one
// that started last keeps its activity. With none, the one that started last
// (its activity ended at a hand-over the next event's deletion or move undid)
// is requested again at once, unless its own activity the system ended after
// eight hours still shows it. One the event changed since is stale: it ends,
// and the event gets an up-to-date one. The next event's activity is requested before
// then, scheduled to start at that lead time with a higher relevance. The
// running one ends at the first reconcile at or after the lead time, once the
// next one is pending or shown, or right after the next request succeeds:
// never before, so a refused request (the background, the system's limit)
// leaves it on screen. A next event's activity shown before its lead time (the
// event moved later after a hand-over) is requested again for its lead time,
// and ends once that request and the running event's succeed. A background
// refresh is asked for at the lead time so that reconcile comes near it
// (`plan.wake`). A changed event's activity is updated in place, which
// ActivityKit allows in the background too. A pending activity whose start,
// lead or title changed is requested again: the system starts it at the date,
// and alerts with the title, it was requested with.

/// Today's events an activity may show.
struct EventActivityToday: Equatable, Sendable {
    /// Timed events running now.
    var running: [EventActivityEvent]
    /// The event that starts next, later today.
    var next: EventActivityEvent?

    static let none = EventActivityToday(running: [], next: nil)
}

/// An activity of ours that is pending, active or stale, or ended and still
/// on the Lock Screen until the system removes it.
struct EventActivityRecord: Equatable, Sendable {
    enum Phase: Equatable, Sendable {
        /// Scheduled and not started yet.
        case pending
        /// Active or stale.
        case shown
        /// Ended and still on the Lock Screen: the system ended it after
        /// eight hours. It takes no update.
        case ended
    }

    let id: String
    let event: EventActivityEvent
    let phase: Phase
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
    /// Activities that end once this request succeeds; they stay when it is
    /// refused.
    var replaces: [String] = []
}

/// New content for an activity that stays.
struct EventActivityUpdate: Equatable, Sendable {
    let id: String
    let state: EventActivityAttributes.ContentState
}

/// The reconcile's answer.
struct EventActivityPlan: Equatable, Sendable {
    /// Activities to end and remove at once.
    var end: [String]
    /// Made in order: a refused one stops the rest, so nothing a later one
    /// replaces ends.
    var requests: [EventActivityRequest] = []
    var updates: [EventActivityUpdate] = []
    /// The next event's lead time while a running event's activity waits for
    /// it.
    var wake: Date?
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
        guard settings.isActive else { return EventActivityPlan(end: activities.map(\.id)) }
        let leadStart = { (event: EventActivityEvent) in event.state.startAt.addingTimeInterval(-settings.lead) }
        let live = { (event: EventActivityEvent) in
            activities.filter { $0.phase != .ended && $0.event.attributes == event.attributes }
        }
        let latest = { (one: EventActivityEvent, other: EventActivityEvent) in one.state.startAt < other.state.startAt }
        var plan = EventActivityPlan(end: [])
        var kept: Set<String> = []
        let keep = { (record: EventActivityRecord, event: EventActivityEvent) in
            kept.insert(record.id)
            guard !record.event.matches(event) else { return }
            plan.updates.append(EventActivityUpdate(id: record.id, state: event.state))
        }
        // An ended activity of an unchanged running event stays until the
        // system removes it, and never stands for a live one.
        let ended = activities.filter { $0.phase == .ended && today.running.contains(where: $0.event.matches) }
        kept.formUnion(ended.map(\.id))
        let nextDue = today.next.map { leadStart($0) <= now } ?? false
        var nextRequest: EventActivityRequest?
        var early: (EventActivityRecord, EventActivityEvent)?
        if let next = today.next {
            let (card, shown) = cards(of: next, in: live(next), due: nextDue, replacePending: replacePending)
            if let card {
                keep(card, next)
            } else {
                nextRequest = EventActivityRequest(event: next, start: max(now, leadStart(next)))
            }
            early = shown.map { ($0, next) }
        }
        let card = today.running.compactMap { event in live(event).first.map { (event, $0) } }
            .max { latest($0.0, $1.0) }
        var runningRequest: EventActivityRequest?
        if nextDue {
            if let (event, record) = card, nextRequest != nil {
                keep(record, event)
                nextRequest?.replaces.append(record.id)
            }
        } else if !today.running.isEmpty {
            if let (event, record) = card {
                keep(record, event)
            } else if let event = today.running.max(by: latest),
                      !ended.contains(where: { $0.event.attributes == event.attributes }) {
                runningRequest = EventActivityRequest(event: event, start: now)
            }
            plan.wake = today.next.map(leadStart)
        }
        plan.requests = [runningRequest, nextRequest].compactMap(\.self)
        // The early activity stays on screen until the requests before it
        // succeed: the running event's, and its own for its lead time.
        if let (record, event) = early, !plan.requests.isEmpty {
            keep(record, event)
            plan.requests[plan.requests.count - 1].replaces.append(record.id)
        }
        plan.end = activities.filter { !kept.contains($0.id) }.map(\.id)
        return plan
    }

    /// The next event's activity, shown past its lead time or pending as it
    /// was requested, and one shown before its lead time.
    private static func cards(
        of next: EventActivityEvent, in live: [EventActivityRecord], due: Bool, replacePending: Bool
    ) -> (card: EventActivityRecord?, early: EventActivityRecord?) {
        let shown = live.first { $0.phase == .shown }
        // A pending activity's start and alert are fixed when it is
        // requested: a new lead, start or title requests it again.
        let pending = live.first {
            $0.phase == .pending && !replacePending && sameStart($0.event, next)
                && $0.event.state.title == next.state.title
        }
        return due ? (shown ?? pending, nil) : (pending, shown)
    }

    /// The system shows the most relevant activity first: the next event's
    /// over the running one's.
    static func relevance(_ state: EventActivityAttributes.ContentState) -> Double {
        state.startAt.timeIntervalSince1970
    }

    /// Times match to the second: ActivityKit stores the state encoded, and
    /// a date may come back a fraction off.
    private static func sameStart(_ one: EventActivityEvent, _ other: EventActivityEvent) -> Bool {
        abs(one.state.startAt.timeIntervalSince(other.state.startAt)) < 1
    }
}
