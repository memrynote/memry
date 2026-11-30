import Foundation
import XCTest

@testable import Memry

// #4938. `EventActivityRules`: which of today's items the Live Activity may
// show, and what a reconcile does with the activities that exist. Every date
// is pinned; no test reads the clock.

final class EventActivityRulesTests: XCTestCase {
    private let zone = TimeZone(identifier: "Europe/Istanbul") ?? .gmt
    /// 2026-11-30 10:00 in `zone`.
    private lazy var now: Date = {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = zone
        return calendar.date(from: DateComponents(year: 2026, month: 11, day: 30, hour: 10)) ?? .distantPast
    }()

    private let allOn = EventActivitySettings(isOn: true, lead: 15 * 60, allowed: true, calendarOn: true)

    private func at(_ minutes: Double) -> Date { now.addingTimeInterval(minutes * 60) }

    private func item(
        _ title: String?, _ start: Double, _ minutes: Double?, kind: String = "event", allDay: Bool = false
    ) -> CalendarSnapshot.Item {
        CalendarSnapshot.Item(
            title: title, startAt: at(start), endAt: minutes.map { at(start + $0) }, isAllDay: allDay,
            color: "#3366ff", kind: kind
        )
    }

    /// Today (2026-11-30) and tomorrow, each day listing `items` in order.
    private func file(
        _ items: [(String, CalendarSnapshot.Item)], tomorrow: [(String, CalendarSnapshot.Item)] = []
    ) -> CalendarSnapshot {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = zone
        let start = calendar.startOfDay(for: now)
        let next = calendar.date(byAdding: .day, value: 1, to: start) ?? start
        return CalendarSnapshot(
            vaultId: "v1", writtenAt: now,
            days: [
                CalendarSnapshot.Day(date: "2026-11-30", items: items.map(\.0), startAt: start),
                CalendarSnapshot.Day(date: "2026-12-01", items: tomorrow.map(\.0), startAt: next)
            ],
            items: Dictionary(uniqueKeysWithValues: items + tomorrow)
        )
    }

    private func event(_ id: String, _ title: String, _ start: Double, _ minutes: Double) -> EventActivityEvent {
        EventActivityEvent(
            attributes: EventActivityAttributes(vaultId: "v1", eventId: id),
            state: .init(title: title, startAt: at(start), endAt: at(start + minutes), colorHex: "#3366ff")
        )
    }

    private func record(
        _ id: String, _ event: EventActivityEvent, _ phase: EventActivityRecord.Phase = .shown
    ) -> EventActivityRecord {
        EventActivityRecord(id: id, event: event, phase: phase)
    }

    // MARK: Today's events

    func testTodayKeepsOnlyTimedEventsWithAnEndAfterTheStart() {
        let today = EventActivityRules.today(in: file([
            ("allday", item("Offsite", -600, 1440, allDay: true)),
            ("reminder", item("Call back", 5, nil, kind: "reminder")),
            ("snooze", item("Inbox", 6, nil, kind: "snooze")),
            ("note", item("Note", 7, 30, kind: "note")),
            ("noted", item("Due", 8, 30, kind: "note_date")),
            ("stand-in:0", item(nil, 9, 30)),
            ("empty", item("Zero", 10, 0)),
            ("ext", item("Ana", 40, 30, kind: "external_event")),
            ("design", item("Design", 20, 60))
        ]), at: now, zone: zone)
        XCTAssertEqual(today.running, [])
        XCTAssertEqual(today.next?.attributes.eventId, "design")
    }

    func testTodayNextIsTheEarliestThatStartsLaterAndRunningOnesStayApart() {
        let today = EventActivityRules.today(in: file([
            ("standup", item("Standup", -10, 30)),
            ("late", item("Late", 120, 30)),
            ("soon", item("Soon", 30, 30)),
            ("over", item("Over", -90, 30))
        ], tomorrow: [("dentist", item("Dentist", 1500, 45))]), at: now, zone: zone)
        XCTAssertEqual(today.running.map(\.attributes.eventId), ["standup"])
        XCTAssertEqual(today.next, event("soon", "Soon", 30, 30))
    }

    func testTodayHasNoNextFromALaterDay() {
        let today = EventActivityRules.today(
            in: file([], tomorrow: [("dentist", item("Dentist", 1500, 45))]), at: now, zone: zone
        )
        XCTAssertEqual(today, .none)
    }

    /// The exporter leaves the title out with the content switch off.
    func testAHiddenTitleIsEventAndALongTitleIsCut() {
        let long = String(repeating: "x", count: 500)
        let hidden = EventActivityRules.today(in: file([("a", item(nil, 30, 30))]), at: now, zone: zone)
        XCTAssertEqual(hidden.next?.state.title, "Event")
        let cut = EventActivityRules.today(in: file([("a", item(long, 30, 30))]), at: now, zone: zone)
        XCTAssertEqual(cut.next?.state.title.count, EventActivityAttributes.titleLimit)
    }

    /// ActivityKit refuses more than 4 KB of static and dynamic data.
    func testTheLargestActivityStaysUnderFourKilobytes() throws {
        let title = String(repeating: "\u{1F600}", count: 500)
        let today = EventActivityRules.today(
            in: file([(String(repeating: "i", count: 200), item(title, 30, 30))]), at: now, zone: zone
        )
        let next = try XCTUnwrap(today.next)
        let size = try JSONEncoder().encode(next.attributes).count + JSONEncoder().encode(next.state).count
        XCTAssertLessThan(size, 4096)
    }

    // MARK: Plan

    func testOffForbiddenModuleOffOrNothingNextEndEverything() {
        let today = EventActivityToday(running: [], next: event("a", "A", 30, 30))
        let existing = [record("x", event("a", "A", 30, 30)), record("y", event("b", "B", 60, 30))]
        var settings = [allOn, allOn, allOn]
        settings[0].isOn = false
        settings[1].allowed = false
        settings[2].calendarOn = false
        for setting in settings {
            XCTAssertEqual(
                EventActivityRules.plan(now: now, settings: setting, today: today, activities: existing),
                EventActivityPlan(end: ["x", "y"], request: nil)
            )
        }
        XCTAssertEqual(
            EventActivityRules.plan(now: now, settings: allOn, today: .none, activities: existing),
            EventActivityPlan(end: ["x", "y"], request: nil)
        )
        XCTAssertEqual(
            EventActivityRules.plan(now: now, settings: allOn, today: .none, activities: []),
            EventActivityPlan(end: [], request: nil)
        )
    }

    func testTheNextEventIsRequestedAtTheLeadBeforeItsStart() {
        let next = event("a", "A", 60, 30)
        let plan = EventActivityRules.plan(
            now: now, settings: allOn, today: EventActivityToday(running: [], next: next), activities: []
        )
        XCTAssertEqual(plan, EventActivityPlan(end: [], request: EventActivityRequest(event: next, start: at(45))))
    }

    func testALeadAlreadyPastStartsNow() {
        let next = event("a", "A", 5, 30)
        let plan = EventActivityRules.plan(
            now: now, settings: allOn, today: EventActivityToday(running: [], next: next), activities: []
        )
        XCTAssertEqual(plan.request, EventActivityRequest(event: next, start: now))
    }

    /// A date ActivityKit hands back a fraction off still matches.
    func testAMatchingActivityStays() {
        let next = event("a", "A", 60, 30)
        var stored = next
        stored.state.startAt = next.state.startAt.addingTimeInterval(0.0004)
        let plan = EventActivityRules.plan(
            now: now, settings: allOn, today: EventActivityToday(running: [], next: next),
            activities: [record("x", stored, .pending), record("dup", next)]
        )
        XCTAssertEqual(plan, EventActivityPlan(end: ["dup"], request: nil))
    }

    func testAnActivityForAnotherEventIsReplaced() {
        let next = event("a", "A", 60, 30)
        var otherVault = next
        otherVault.attributes.vaultId = "v2"
        for stale in [event("b", "B", 90, 30), otherVault] {
            XCTAssertEqual(
                EventActivityRules.plan(
                    now: now, settings: allOn, today: EventActivityToday(running: [], next: next),
                    activities: [record("x", stale)]
                ),
                EventActivityPlan(end: ["x"], request: EventActivityRequest(event: next, start: at(45)))
            )
        }
    }

    /// A shown activity takes the change in place, in the background too.
    func testAShownActivityOfAChangedEventIsUpdated() {
        let next = event("a", "A", 60, 30)
        var moved = next
        moved.state.startAt = at(120)
        moved.state.endAt = at(150)
        var renamed = next
        renamed.state.title = "Event"
        var recoloured = next
        recoloured.state.colorHex = "#ff0000"
        for shown in [moved, renamed, recoloured] {
            XCTAssertEqual(
                EventActivityRules.plan(
                    now: now, settings: allOn, today: EventActivityToday(running: [], next: next),
                    activities: [record("x", shown)]
                ),
                EventActivityPlan(end: [], update: EventActivityUpdate(id: "x", state: next.state))
            )
        }
    }

    /// A pending activity alerts with the title it was requested with: a new
    /// title (the content switch turned off) requests it again; a new colour
    /// or end updates it.
    func testAPendingActivityIsRequestedAgainForANewTitleOnly() {
        let next = event("a", "A", 60, 30)
        let today = EventActivityToday(running: [], next: next)
        var renamed = next
        renamed.state.title = "Salary talk"
        XCTAssertEqual(
            EventActivityRules.plan(
                now: now, settings: allOn, today: today, activities: [record("x", renamed, .pending)]
            ),
            EventActivityPlan(end: ["x"], request: EventActivityRequest(event: next, start: at(45)))
        )
        var longer = next
        longer.state.endAt = at(120)
        longer.state.colorHex = nil
        XCTAssertEqual(
            EventActivityRules.plan(
                now: now, settings: allOn, today: today, activities: [record("x", longer, .pending)]
            ),
            EventActivityPlan(end: [], update: EventActivityUpdate(id: "x", state: next.state))
        )
    }

    /// An event edited to an earlier time: its new start is past the lead.
    func testAnEventEditedToAnotherTimeIsRequestedForTheNewTime() {
        let before = event("a", "A", 60, 30)
        let after = event("a", "A", 10, 30)
        let plan = EventActivityRules.plan(
            now: now, settings: allOn, today: EventActivityToday(running: [], next: after),
            activities: [record("x", before, .pending)]
        )
        XCTAssertEqual(plan, EventActivityPlan(end: ["x"], request: EventActivityRequest(event: after, start: now)))
    }

    func testARunningEventKeepsItsActivityUntilTheNextLeadTime() {
        let running = event("a", "A", -10, 30)
        let next = event("b", "B", 30, 30)
        let today = EventActivityToday(running: [running], next: next)
        // The running activity ends now and leaves at 15, when B's starts.
        XCTAssertEqual(
            EventActivityRules.plan(now: now, settings: allOn, today: today, activities: [record("x", running)]),
            EventActivityPlan(
                end: [], request: EventActivityRequest(event: next, start: at(15)),
                handOff: EventActivityHandOff(id: "x", state: running.state, date: at(15))
            )
        )
        // Handed over: both stay as they are until then.
        XCTAssertEqual(
            EventActivityRules.plan(
                now: at(5), settings: allOn, today: today,
                activities: [record("x", running, .ended), record("y", next, .pending)]
            ),
            EventActivityPlan(end: [])
        )
        // With no next event it stays until it ends, updated when it changes.
        var renamed = running
        renamed.state.title = "Event"
        XCTAssertEqual(
            EventActivityRules.plan(
                now: now, settings: allOn, today: EventActivityToday(running: [renamed], next: nil),
                activities: [record("x", running)]
            ),
            EventActivityPlan(end: [], update: EventActivityUpdate(id: "x", state: renamed.state))
        )
        // Over: the reconcile at its end no longer lists it.
        XCTAssertEqual(
            EventActivityRules.plan(
                now: at(21), settings: allOn, today: EventActivityToday(running: [], next: next),
                activities: [record("x", running)]
            ),
            EventActivityPlan(end: ["x"], request: EventActivityRequest(event: next, start: at(21)))
        )
        // A running event without an activity gets none: the next one does.
        XCTAssertEqual(
            EventActivityRules.plan(now: now, settings: allOn, today: today, activities: []).request?.event, next
        )
    }

    func testANewLeadReplacesAPendingActivityOnly() {
        let next = event("a", "A", 60, 30)
        let today = EventActivityToday(running: [], next: next)
        XCTAssertEqual(
            EventActivityRules.plan(
                now: now, settings: allOn, today: today, activities: [record("x", next, .pending)],
                replacePending: true
            ),
            EventActivityPlan(end: ["x"], request: EventActivityRequest(event: next, start: at(45)))
        )
        XCTAssertEqual(
            EventActivityRules.plan(
                now: now, settings: allOn, today: today, activities: [record("x", next)], replacePending: true
            ),
            EventActivityPlan(end: [], request: nil)
        )
    }

    /// Back to back (REVIEW-6183): at the next event's lead time the running
    /// event's activity gives way to it.
    func testTheNextEventTakesOverAtItsLeadTime() {
        let running = event("a", "A", -50, 60)
        let next = event("b", "B", 10, 30)
        XCTAssertEqual(
            EventActivityRules.plan(
                now: now, settings: allOn, today: EventActivityToday(running: [running], next: next),
                activities: [record("x", running)]
            ),
            EventActivityPlan(end: ["x"], request: EventActivityRequest(event: next, start: now))
        )
    }
}
