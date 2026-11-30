import Foundation
import XCTest

@testable import Memry

// #4938. `EventActivityReconciler` against a fake ActivityKit: what reaches the
// system through a day of reconciles, edits, switches, a snapshot clear mid
// read and a failed read. The clock is the test's.

@MainActor
final class FakeActivityCenter: EventActivityCenter {
    var live: [EventActivityRecord] = []
    var requests: [EventActivityRequest] = []
    var ended: [String] = []
    var updates: [EventActivityUpdate] = []
    /// In the background ActivityKit refuses every request.
    var refusesRequests = false
    /// How many more requests it takes before it refuses the rest.
    var acceptsRequests: Int?
    private var count = 0

    func activities() -> [EventActivityRecord] { live }

    func end(_ ids: [String]) async {
        ended += ids
        live.removeAll { ids.contains($0.id) }
    }

    func update(_ update: EventActivityUpdate) async {
        updates.append(update)
        live = live.map { record in
            guard record.id == update.id else { return record }
            let event = EventActivityEvent(attributes: record.event.attributes, state: update.state)
            return EventActivityRecord(id: record.id, event: event, phase: record.phase)
        }
    }

    func request(_ request: EventActivityRequest, now: Date) throws {
        if refusesRequests || acceptsRequests == 0 { throw CocoaError(.featureUnsupported) }
        acceptsRequests = acceptsRequests.map { $0 - 1 }
        count += 1
        requests.append(request)
        let phase: EventActivityRecord.Phase = request.start > now ? .pending : .shown
        live.append(EventActivityRecord(id: "a\(count)", event: request.event, phase: phase))
    }
}

/// What the vault holds today, read at each reconcile.
@MainActor
private final class FakeToday {
    var events: [EventActivityEvent] = []
    var reads = 0
    var fail = false
    var duringRead: (() -> Void)?

    func read(at now: Date) throws -> EventActivityToday {
        reads += 1
        duringRead?()
        if fail { throw CocoaError(.fileReadUnknown) }
        let left = events.filter { $0.state.endAt > now }
        return EventActivityToday(
            running: left.filter { $0.state.startAt <= now },
            next: left.filter { $0.state.startAt > now }.min { $0.state.startAt < $1.state.startAt }
        )
    }
}

private final class Clock: @unchecked Sendable {
    var now: Date
    init(_ now: Date) { self.now = now }
}

@MainActor
final class EventActivityReconcilerTests: XCTestCase {
    private let start = Date(timeIntervalSince1970: 1_796_000_000)
    private var clock: Clock!
    private var center: FakeActivityCenter!
    private var settings = EventActivitySettings(isOn: true, lead: 5 * 60, allowed: true, calendarOn: true)
    private var vault: FakeToday!
    private var files: WidgetSnapshotStore!
    /// The background refresh times the reconciles asked for.
    private var wakes: [Date?] = []

    override func setUp() async throws {
        clock = Clock(start)
        center = FakeActivityCenter()
        vault = FakeToday()
        let root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        files = WidgetSnapshotStore(root: root)
    }

    private func event(_ id: String, _ minutes: Double, title: String = "Standup") -> EventActivityEvent {
        EventActivityEvent(
            attributes: EventActivityAttributes(vaultId: "v1", eventId: id),
            state: .init(
                title: title, startAt: start.addingTimeInterval(minutes * 60),
                endAt: start.addingTimeInterval((minutes + 30) * 60), colorHex: nil
            )
        )
    }

    private func reconciler(mayRequest: Bool = true) -> EventActivityReconciler {
        let clock = clock!
        let vault = vault!
        return EventActivityReconciler(
            read: { _, now in try await vault.read(at: now) },
            center: center,
            settings: { [unowned self] in settings },
            device: {
                WidgetDeviceSettings(
                    features: .init(inbox: true, journal: true, tasks: true, calendar: true), showContent: true
                )
            },
            now: { clock.now },
            files: files,
            mayRequest: mayRequest,
            wake: { [unowned self] in wakes.append($0) }
        )
    }

    func testOffRequestsNothingThroughADay() async {
        settings.isOn = false
        vault.events = [event("a", 6), event("b", 120), event("c", 600)]
        let reconciler = reconciler()
        for minutes in stride(from: 0.0, through: 1440, by: 30) {
            clock.now = start.addingTimeInterval(minutes * 60)
            await reconciler.request().value
        }
        XCTAssertEqual(center.requests, [])
        XCTAssertEqual(center.live, [])
        XCTAssertEqual(vault.reads, 0, "with the setting off the vault is not read")
    }

    func testOpeningAndLeavingSchedulesOnePendingActivity() async {
        vault.events = [event("a", 6), event("b", 120)]
        let reconciler = reconciler()
        await reconciler.request().value
        clock.now = start.addingTimeInterval(20)
        await reconciler.request().value
        let request = EventActivityRequest(event: event("a", 6), start: start.addingTimeInterval(60))
        XCTAssertEqual(center.requests, [request])
        XCTAssertEqual(center.live.map(\.phase), [.pending])
    }

    func testMovingTheEventReplacesItAndDeletingItEndsIt() async {
        vault.events = [event("a", 60)]
        let reconciler = reconciler()
        await reconciler.request().value
        vault.events = [event("a", 90)]
        await reconciler.request().value
        XCTAssertEqual(center.ended, ["a1"])
        XCTAssertEqual(center.live.map(\.event), [event("a", 90)])
        vault.events = []
        await reconciler.request().value
        XCTAssertEqual(center.ended, ["a1", "a2"])
        XCTAssertEqual(center.live, [])
    }

    func testTurningTheSettingOrCalendarOffEndsIt() async {
        vault.events = [event("a", 60)]
        let reconciler = reconciler()
        let switches: [(inout EventActivitySettings) -> Void] = [
            { $0.isOn = false }, { $0.calendarOn = false }, { $0.allowed = false }
        ]
        for turnOff in switches {
            settings = EventActivitySettings(isOn: true, lead: 300, allowed: true, calendarOn: true)
            await reconciler.request().value
            XCTAssertEqual(center.live.count, 1)
            turnOff(&settings)
            await reconciler.request().value
            XCTAssertEqual(center.live, [])
        }
    }

    /// A sign-out or vault switch clears the snapshot and ends every activity
    /// itself; a run that read before it requests nothing after it.
    func testAClearDuringTheReadRequestsNothing() async throws {
        vault.events = [event("a", 60)]
        let files = files!
        vault.duringRead = { try? files.clear() }
        await reconciler().request().value
        XCTAssertEqual(vault.reads, 1)
        XCTAssertEqual(center.requests, [])
    }

    func testARetiredReconcilerRequestsNothing() async {
        vault.events = [event("a", 60)]
        let reconciler = reconciler()
        reconciler.retire()
        await reconciler.request().value
        XCTAssertEqual(center.requests, [])
    }

    func testAFailedReadEndsEveryActivity() async {
        vault.events = [event("a", 60)]
        let reconciler = reconciler()
        await reconciler.request().value
        vault.fail = true
        await reconciler.request().value
        XCTAssertEqual(center.live, [])
        XCTAssertEqual(center.requests.count, 1)
    }

    func testANewLeadReschedulesThePendingActivity() async {
        vault.events = [event("a", 60)]
        let reconciler = reconciler()
        await reconciler.request().value
        settings.lead = 30 * 60
        await reconciler.request(replacePending: true).value
        XCTAssertEqual(center.ended, ["a1"])
        XCTAssertEqual(center.requests.last?.start, start.addingTimeInterval(30 * 60))
    }

    // MARK: REVIEW-6183

    /// Back to back: the next event's activity is scheduled for its lead
    /// time, a background refresh is asked for then, and the running event's
    /// activity stays shown until a reconcile at or after it.
    func testBackToBackEventsHandOverAtTheNextLeadTime() async {
        vault.events = [event("a", -20), event("b", 10)]
        center.live = [EventActivityRecord(id: "x", event: event("a", -20), phase: .shown)]
        await reconciler().request().value
        let lead = start.addingTimeInterval(5 * 60)
        XCTAssertEqual(center.requests, [EventActivityRequest(event: event("b", 10), start: lead)])
        XCTAssertEqual(center.ended, [])
        XCTAssertEqual(wakes, [lead])
        // A later run before the lead time keeps both as they are.
        clock.now = start.addingTimeInterval(2 * 60)
        await reconciler().request().value
        XCTAssertEqual(center.requests.count, 1)
        XCTAssertEqual(center.ended, [])
        // The first run after it ends the running one; the next one stays.
        clock.now = lead.addingTimeInterval(30)
        await reconciler(mayRequest: false).request().value
        XCTAssertEqual(center.ended, ["x"])
        XCTAssertEqual(center.live.map(\.event), [event("b", 10)])
        XCTAssertEqual(wakes.last, .some(nil))
    }

    /// Past the lead time with no next activity yet: it is requested first,
    /// and the running one ends after it.
    func testALeadPassedRequestsTheNextBeforeEndingTheRunningOne() async {
        center.live = [EventActivityRecord(id: "x", event: event("a", -20), phase: .shown)]
        vault.events = [event("a", -20), event("b", 3)]
        await reconciler().request().value
        XCTAssertEqual(center.requests, [EventActivityRequest(event: event("b", 3), start: start, replaces: ["x"])])
        XCTAssertEqual(center.ended, ["x"])
        XCTAssertEqual(center.live.map(\.event), [event("b", 3)])
    }

    /// The headless background pass ends and updates, and requests nothing.
    func testABackgroundRunEndsAndUpdatesButRequestsNothing() async {
        center.live = [
            EventActivityRecord(id: "x", event: event("gone", 30), phase: .pending),
            EventActivityRecord(id: "y", event: event("a", -10, title: "Salary talk"), phase: .shown)
        ]
        vault.events = [event("a", -10, title: UpNextCopy.event), event("b", 60)]
        await reconciler(mayRequest: false).request().value
        XCTAssertEqual(center.ended, ["x"])
        XCTAssertEqual(center.requests, [])
        XCTAssertEqual(center.live.map(\.event.state.title), [UpNextCopy.event])
    }

    /// The content switch turned off during the event: its activity goes on,
    /// titled "Event".
    func testContentOffDuringTheEventKeepsItsActivityAsEvent() async {
        center.live = [EventActivityRecord(id: "x", event: event("a", -10, title: "Salary talk"), phase: .shown)]
        vault.events = [event("a", -10, title: UpNextCopy.event)]
        await reconciler().request().value
        XCTAssertEqual(center.live.map(\.id), ["x"])
        XCTAssertEqual(center.live.map(\.event.state.title), [UpNextCopy.event])
        XCTAssertEqual(center.live.map(\.phase), [.shown], "with no next activity the running one stays")
    }

    /// A sync pass in the background moves the event whose activity shows.
    /// ActivityKit refuses a request there: the activity is updated in place.
    func testAnEventMovedInTheBackgroundKeepsItsActivity() async {
        settings.lead = 15 * 60
        center.refusesRequests = true
        center.live = [EventActivityRecord(id: "x", event: event("a", 10), phase: .shown)]
        vault.events = [event("a", 12)]
        await reconciler().request().value
        XCTAssertEqual(center.live.map(\.id), ["x"])
        XCTAssertEqual(center.live.map(\.event), [event("a", 12)])
    }

    // MARK: VERIFY-6183

    /// The running event's activity, shown, with the next event's activity
    /// scheduled at its lead time.
    private func handedOver(_ title: String = "Salary talk") async {
        center.live = [EventActivityRecord(id: "x", event: event("a", -20, title: title), phase: .shown)]
        vault.events = [event("a", -20, title: title), event("b", 10)]
        await reconciler().request().value
    }

    private var running: EventActivityRecord? { center.live.first { $0.id == "x" } }

    /// The content switch turned off after the next activity was scheduled:
    /// the running one goes on, titled "Event".
    func testContentOffAfterTheHandOffKeepsTheRunningActivityAsEvent() async {
        await handedOver()
        vault.events = [event("a", -20, title: UpNextCopy.event), event("b", 10, title: UpNextCopy.event)]
        await reconciler().request().value
        XCTAssertEqual(running?.phase, .shown)
        XCTAssertEqual(running?.event.state.title, UpNextCopy.event)
    }

    func testTheNextEventDeletedAfterTheHandOffKeepsTheRunningActivity() async {
        await handedOver()
        vault.events = [event("a", -20, title: "Salary talk")]
        await reconciler().request().value
        XCTAssertEqual(running?.phase, .shown)
        XCTAssertEqual(center.live.map(\.id), ["x"])
    }

    /// Past the next event's lead time, in the headless pass: the next one
    /// cannot be requested, so the running one stays.
    func testALeadPassedInTheBackgroundKeepsTheRunningActivity() async {
        center.live = [EventActivityRecord(id: "x", event: event("a", -20), phase: .shown)]
        vault.events = [event("a", -20), event("b", 3)]
        await reconciler(mayRequest: false).request().value
        XCTAssertEqual(center.ended, [])
        XCTAssertEqual(running?.phase, .shown)
    }

    /// At the system's limit of activities the request is refused.
    func testALeadPassedWithARefusedRequestKeepsTheRunningActivity() async {
        center.refusesRequests = true
        center.live = [EventActivityRecord(id: "x", event: event("a", -20), phase: .shown)]
        vault.events = [event("a", -20), event("b", 3)]
        await reconciler().request().value
        XCTAssertEqual(center.ended, [])
        XCTAssertEqual(running?.phase, .shown)
    }

    func testAnEndedActivityNeverShadowsAnotherRunningEventsActivity() async {
        center.live = [
            EventActivityRecord(id: "e", event: event("a", -20), phase: .ended),
            EventActivityRecord(id: "x", event: event("c", -10), phase: .shown)
        ]
        vault.events = [event("a", -20), event("c", -10)]
        await reconciler().request().value
        XCTAssertFalse(center.ended.contains("x"))
        XCTAssertEqual(running?.phase, .shown)
    }
}
