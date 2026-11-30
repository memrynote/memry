import Foundation
import XCTest

@testable import Memry

// #4938. `EventActivityReconciler` against a fake ActivityKit: what reaches the
// system through a day of reconciles, edits, switches, a snapshot clear mid
// read and a failed read. The clock is the test's.

@MainActor
private final class FakeActivityCenter: EventActivityCenter {
    var live: [EventActivityRecord] = []
    var requests: [EventActivityRequest] = []
    var ended: [String] = []
    private var count = 0

    func activities() -> [EventActivityRecord] { live }

    func end(_ ids: [String]) async {
        ended += ids
        live.removeAll { ids.contains($0.id) }
    }

    func request(_ request: EventActivityRequest, now: Date) throws {
        count += 1
        requests.append(request)
        live.append(EventActivityRecord(id: "a\(count)", event: request.event, isPending: request.start > now))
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

    private func reconciler() -> EventActivityReconciler {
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
            files: files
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
        XCTAssertEqual(center.live.map(\.isPending), [true])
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
}
