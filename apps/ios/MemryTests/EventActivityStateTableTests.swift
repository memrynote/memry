import Foundation
import XCTest

@testable import Memry

// #4938 (VERIFY-6183). One reconcile over every running event's activity
// (none, pending, shown, ended, an older event's ended, ended and then
// edited) and every next event (none, before its lead
// time, past it, moved later or deleted after a hand-over), in the
// foreground, with requests refused or in the headless pass. It never ends an
// activity it cannot replace, never keeps one of an event gone from today,
// and in the foreground with every request taken it leaves the right ones
// and is stable. No event whose activity the system ended, and that still
// shows it, gets a new one; an edited one's stale activity ends and it gets an
// up-to-date one, since a later reconcile no longer sees the stale one.

private final class Today: @unchecked Sendable {
    var value = EventActivityToday.none
}

@MainActor
final class EventActivityStateTableTests: XCTestCase {
    private let now = Date(timeIntervalSince1970: 1_796_000_000)
    private let lead: TimeInterval = 15 * 60
    private var center: FakeActivityCenter!
    private var today: Today!
    private var files: WidgetSnapshotStore!

    override func setUp() async throws {
        center = FakeActivityCenter()
        today = Today()
        files = WidgetSnapshotStore(
            root: FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        )
    }

    private func event(_ id: String, _ minutes: Double) -> EventActivityEvent {
        EventActivityEvent(
            attributes: EventActivityAttributes(vaultId: "v1", eventId: id),
            state: .init(
                title: id.uppercased(), startAt: now.addingTimeInterval(minutes * 60),
                endAt: now.addingTimeInterval((minutes + 60) * 60), colorHex: nil
            )
        )
    }

    private func record(
        _ id: String, _ event: EventActivityEvent, _ phase: EventActivityRecord.Phase
    ) -> EventActivityRecord {
        EventActivityRecord(id: id, event: event, phase: phase)
    }

    private func reconciler(mayRequest: Bool = true) -> EventActivityReconciler {
        let today = today!
        let now = now
        let lead = lead
        return EventActivityReconciler(
            read: { _, _ in today.value },
            center: center,
            settings: { EventActivitySettings(isOn: true, lead: lead, allowed: true, calendarOn: true) },
            device: {
                WidgetDeviceSettings(
                    features: .init(inbox: true, journal: true, tasks: true, calendar: true), showContent: true
                )
            },
            now: { now },
            files: files,
            mayRequest: mayRequest,
            wake: { _ in }
        )
    }

    private enum Mode: CaseIterable {
        case foreground, refused, refusedAfterOne, headless
    }

    private struct Case {
        let name: String
        let today: EventActivityToday
        let live: [EventActivityRecord]
    }

    private func row(
        _ name: String, _ running: [EventActivityEvent], _ next: EventActivityEvent?, _ live: [EventActivityRecord]
    ) -> Case {
        Case(name: name, today: EventActivityToday(running: running, next: next), live: live)
    }

    private var cases: [Case] {
        let running = event("r", -20)
        let older = event("o", -50)
        // The running event edited after the system ended its activity.
        var renamed = running, recoloured = running, moved = running, hidden = running
        renamed.state.title = "Renamed"
        recoloured.state.colorHex = "#ff0000"
        moved.state.endAt = now.addingTimeInterval(90 * 60)
        hidden.state.title = "Event"
        let early = event("n", 10)
        let later = event("n", 30)
        let nexts = [
            row("no next", [], nil, []),
            row("next deleted", [], nil, [record("n", early, .shown)]),
            row("before lead", [], later, []),
            row("before lead, pending", [], later, [record("n", later, .pending)]),
            row("past lead", [], early, []),
            row("past lead, pending", [], early, [record("n", early, .pending)]),
            row("past lead, shown", [], early, [record("n", early, .shown)]),
            row("moved", [], later, [record("n", early, .shown)]),
            row(
                "moved, rescheduled", [], later,
                [record("n", early, .shown), record("p", later, .pending)]
            )
        ]
        let runs = [
            row("nothing running", [], nil, []),
            row("running, none", [running], nil, []),
            row("running, pending", [running], nil, [record("r", running, .pending)]),
            row("running, shown", [running], nil, [record("r", running, .shown)]),
            row("running, ended", [running], nil, [record("r", running, .ended)]),
            row("older ended, latest none", [older, running], nil, [record("o", older, .ended)]),
            row("ended, renamed", [renamed], nil, [record("r", running, .ended)]),
            row("ended, recoloured", [recoloured], nil, [record("r", running, .ended)]),
            row("ended, end moved", [moved], nil, [record("r", running, .ended)]),
            row("ended, content off", [hidden], nil, [record("r", running, .ended)])
        ]
        return runs.flatMap { run in
            nexts.map { next in
                Case(
                    name: "\(run.name) / \(next.name)",
                    today: EventActivityToday(running: run.today.running, next: next.today.next),
                    live: run.live + next.live
                )
            }
        }
    }

    func testEveryStateKeepsACardItCannotReplaceAndEndsInTheRightOnes() async {
        for test in cases {
            for mode in Mode.allCases {
                center = FakeActivityCenter()
                center.live = test.live
                center.refusesRequests = mode == .refused
                center.acceptsRequests = mode == .refusedAfterOne ? 1 : nil
                today.value = test.today
                await reconciler(mayRequest: mode != .headless).request().value
                check(test, mode, before: test.live, after: center.live)
                let events = test.today.running + [test.today.next].compactMap(\.self)
                let endedEvents = test.live.filter { record in
                    record.phase == .ended && events.contains(where: record.event.matches)
                }.map(\.event.attributes)
                XCTAssertFalse(
                    center.requests.contains { endedEvents.contains($0.event.attributes) },
                    "\(test.name) [\(mode)]: an event whose activity the system ended gets a new one"
                )
                guard mode == .foreground else { continue }
                let changes = { self.center.requests.count + self.center.ended.count + self.center.updates.count }
                let made = changes()
                await reconciler().request().value
                XCTAssertEqual(made, changes(), "\(test.name): a second reconcile changes nothing")
            }
        }
    }

    private func check(_ test: Case, _ mode: Mode, before: [EventActivityRecord], after: [EventActivityRecord]) {
        let name = "\(test.name) [\(mode)]"
        let events = test.today.running + [test.today.next].compactMap(\.self)
        let isToday = { (record: EventActivityRecord) in events.contains { $0.attributes == record.event.attributes } }
        let started = { (event: EventActivityEvent) in event.state.startAt.addingTimeInterval(-self.lead) <= self.now }
        // An ended activity of an edited event is stale and may end.
        let current = { (record: EventActivityRecord) in
            record.phase != .ended || events.contains(where: record.event.matches)
        }
        let onScreen = { (record: EventActivityRecord) in
            isToday(record) && current(record) && (record.phase != .pending || started(record.event))
        }
        let nextDue = test.today.next.map(started) ?? false
        let needed = !test.today.running.isEmpty || nextDue
        XCTAssertTrue(after.allSatisfy(isToday), "\(name): an activity of an event gone from today stays")
        if needed, before.contains(where: onScreen) {
            XCTAssertTrue(after.contains(where: onScreen), "\(name): an activity ended with none to replace it")
        }
        guard mode == .foreground else { return }
        XCTAssertTrue(after.allSatisfy(current), "\(name): a stale ended activity stays")
        let cards = after.filter { $0.phase != .ended }
        XCTAssertEqual(Set(cards.map(\.event.attributes)).count, cards.count, "\(name): one activity per event")
        XCTAssertTrue(cards.allSatisfy { card in events.contains(where: card.event.matches) }, "\(name): not updated")
        let ofNext = cards.filter { $0.event.attributes == test.today.next?.attributes }
        if nextDue {
            XCTAssertTrue(ofNext.contains(where: onScreen), "\(name): the next event's activity is not shown")
            XCTAssertEqual(ofNext.count, cards.count, "\(name): the running event's activity outlives the hand-off")
        } else {
            // The latest running event's activity, unless the system ended
            // its own.
            if let latest = test.today.running.max(by: { $0.state.startAt < $1.state.startAt }),
               !before.contains(where: { $0.phase == .ended && $0.event.matches(latest) }) {
                XCTAssertTrue(
                    cards.contains { $0.event.attributes == latest.attributes && onScreen($0) },
                    "\(name): the running event shows nothing"
                )
            }
            if test.today.next != nil {
                XCTAssertEqual(ofNext.map(\.phase), [.pending], "\(name): the next one is not scheduled for its lead")
            }
        }
    }

    // MARK: The verifier's repros

    /// Running R handed over to N past N's lead time.
    private func handedOver() async {
        center.live = [record("x", event("r", -20), .shown)]
        today.value = EventActivityToday(running: [event("r", -20)], next: event("n", 10))
        await reconciler().request().value
        XCTAssertEqual(center.live.map(\.event), [event("n", 10)])
    }

    /// N deleted after the hand-off: R's activity is requested again.
    func testTheNextEventDeletedAfterTheHandOffShowsTheRunningOneAgain() async {
        await handedOver()
        today.value = EventActivityToday(running: [event("r", -20)], next: nil)
        await reconciler().request().value
        XCTAssertEqual(center.live.map(\.event), [event("r", -20)])
        XCTAssertEqual(center.live.map(\.phase), [.shown])
    }

    /// N moved later after the hand-off: R's activity is requested again,
    /// and N's shown one is replaced by one scheduled for its new lead time.
    func testTheNextEventMovedLaterAfterTheHandOffIsScheduledAgain() async {
        await handedOver()
        today.value = EventActivityToday(running: [event("r", -20)], next: event("n", 30))
        await reconciler().request().value
        XCTAssertEqual(center.live.map(\.event), [event("r", -20), event("n", 30)])
        XCTAssertEqual(center.live.map(\.phase), [.shown, .pending])
        XCTAssertEqual(center.requests.last?.start, now.addingTimeInterval(15 * 60))
    }

    /// The same, with the second request refused: N's early activity stays.
    func testARefusedRescheduleKeepsTheEarlyActivity() async {
        await handedOver()
        center.acceptsRequests = 1
        today.value = EventActivityToday(running: [event("r", -20)], next: event("n", 30))
        await reconciler().request().value
        XCTAssertEqual(center.live.map(\.event), [event("n", 30), event("r", -20)])
    }

    /// A missed hand-off left two running events' activities: the one of the
    /// event that started last stays.
    func testAfterAMissedHandOffTheLatestRunningEventKeepsItsActivity() async {
        center.live = [record("x", event("a", -50), .shown), record("y", event("b", -5), .shown)]
        today.value = EventActivityToday(running: [event("a", -50), event("b", -5)], next: nil)
        await reconciler().request().value
        XCTAssertEqual(center.ended, ["x"])
        XCTAssertEqual(center.live.map(\.id), ["y"])
    }
}
