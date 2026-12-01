import Foundation
import MemryCore
import Synchronization
import Testing
@testable import Memry

/// A sync pass that runs until the test lets it finish, as a network round
/// trip does after its task is cancelled.
@MainActor
final class HeldPass {
    private var waiting: CheckedContinuation<Void, Never>?
    private(set) var started = false

    func run() async {
        started = true
        await withCheckedContinuation { waiting = $0 }
    }

    func finish() {
        waiting?.resume()
        waiting = nil
    }
}

@MainActor
struct CalendarBackgroundRefreshTests {
    /// iOS may kill an app that has not completed its task when the task's
    /// time runs out (`BGTask.setTaskCompleted`), so expiry completes it
    /// without waiting for the pass.
    @Test(.timeLimit(.minutes(1)))
    func expiryCompletesTheTaskWhileThePassIsStillRunning() async {
        let task = FakeTaskRun()
        let pass = HeldPass()
        let work = CalendarBackgroundRefresh.drive(task) { await pass.run() }
        while !pass.started { await Task.yield() }

        task.expirationHandler?()
        while task.completions.isEmpty { await Task.yield() }
        #expect(task.completions == [false])

        pass.finish()
        await work.value
        #expect(task.completions == [false])
    }

    /// #4938. The Live Activity's hand-over time pulls the next wake in, so
    /// a reconcile comes near it; a later or past one leaves the poll.
    @Test func theHandOverTimeBringsTheNextWakeForward() {
        let now = Date(timeIntervalSince1970: 1_796_000_000)
        let poll = now.addingTimeInterval(15 * 60)
        let soon = now.addingTimeInterval(5 * 60)
        #expect(CalendarBackgroundRefresh.earliestBegin(now: now, handOff: soon) == soon)
        #expect(CalendarBackgroundRefresh.earliestBegin(now: now, handOff: now.addingTimeInterval(3600)) == poll)
        #expect(CalendarBackgroundRefresh.earliestBegin(now: now, handOff: now.addingTimeInterval(-60)) == poll)
        #expect(CalendarBackgroundRefresh.earliestBegin(now: now, handOff: nil) == poll)
    }

    @Test(.timeLimit(.minutes(1)))
    func aFinishedPassCompletesTheTaskOnce() async {
        let task = FakeTaskRun()
        await CalendarBackgroundRefresh.drive(task) {}.value
        #expect(task.completions == [true])
    }
}

// #4934. `BGTaskScheduler` is not available on the simulator (#4933), so the
// cold background launch is driven through `run(_:background:)` itself with a
// fake task; the device run is Step 22 (#4946).
@MainActor
struct CalendarColdRefreshTests {
    @Test(.timeLimit(.minutes(1)))
    func aColdLaunchWithNoVaultCompletesWithNoPass() async throws {
        let task = FakeTaskRun()
        let asked = Mutex(0)
        await CalendarBackgroundRefresh(files: try TemporaryGroup().store).run(task) {
            asked.withLock { $0 += 1 }
            return nil
        }.value
        #expect(asked.withLock { $0 } == 1)
        #expect(task.completions == [true])
    }

    @Test(.timeLimit(.minutes(1)))
    func aColdLaunchRunsThePassOverTheHeadlessVault() async throws {
        let fixture = OpenerFixture()
        fixture.snapshot.vaultOpened(fixture.summary)
        let filler = PassFiller()
        let background = fixture.background(mint: FixedMint(made: filler))
        let task = FakeTaskRun()
        let group = try TemporaryGroup()

        await CalendarBackgroundRefresh(files: group.store, calendarOn: { true })
            .run(task) { await background.open(state: .registered) }.value

        #expect(filler.passes >= 1)
        #expect(fixture.counting.calls == 1)
        #expect(task.completions == [true])
    }

    @Test(.timeLimit(.minutes(1)))
    func expiryDuringTheHeadlessOpenCompletesTheTaskOnce() async throws {
        let task = FakeTaskRun()
        let open = HeldPass()
        let work = CalendarBackgroundRefresh(files: try TemporaryGroup().store).run(task) {
            await open.run()
            return nil
        }
        while !open.started { await Task.yield() }

        task.expirationHandler?()
        while task.completions.isEmpty { await Task.yield() }
        #expect(task.completions == [false])

        open.finish()
        await work.value
        #expect(task.completions == [false])
    }

    /// An event deleted on another device while its activity is pending: the
    /// headless pass ends the activity, and requests none.
    @Test(.timeLimit(.minutes(1)))
    func aColdLaunchEndsTheActivityOfAnEventNoLongerInTheVault() async throws {
        let fixture = OpenerFixture()
        fixture.snapshot.vaultOpened(fixture.summary)
        let background = fixture.background(mint: FixedMint(made: PassFiller()))
        let center = FakeActivityCenter()
        let gone = EventActivityEvent(
            attributes: EventActivityAttributes(vaultId: fixture.summary.id, eventId: "gone"),
            state: .init(
                title: "Gone", startAt: Date().addingTimeInterval(3600), endAt: Date().addingTimeInterval(5400),
                colorHex: nil
            )
        )
        center.live = [EventActivityRecord(id: "x", event: gone, phase: .pending)]
        let allOn = EventActivitySettings(isOn: true, lead: 15 * 60, allowed: true, calendarOn: true)

        let group = try TemporaryGroup()
        await CalendarBackgroundRefresh(activities: center, activitySettings: { allOn }, files: group.store)
            .run(FakeTaskRun()) { await background.open(state: .registered) }.value

        #expect(center.live.isEmpty)
        #expect(center.requests.isEmpty)
    }
    /// VERIFY-6183. A wake with the vault already open (the lead-time wake)
    /// reconciles before the task completes: the activity of an event gone
    /// from the vault ends, and none is requested.
    @Test(.timeLimit(.minutes(1)))
    func aWakeWithTheVaultOpenReconcilesBeforeTheTaskCompletes() async throws {
        let fixture = OpenerFixture()
        fixture.snapshot.vaultOpened(fixture.summary)
        let background = fixture.background(mint: FixedMint(made: PassFiller()))
        let opened = try #require(await background.open(state: .registered))
        defer { opened.end() }
        let calendar = try opened.vault.calendar(store: opened.secureStore)
        let store = CalendarStore(core: calendar, vaultId: opened.vault.id(), filler: opened.filler, tasks: nil)
        let allOn = EventActivitySettings(isOn: true, lead: 15 * 60, allowed: true, calendarOn: true)
        let scope = EventActivityReconciler(
            read: EventActivityReconciler.read(vault: opened.vault, secureStore: opened.secureStore),
            center: FakeActivityCenter(), settings: { allOn }, wake: { _ in }
        )
        let center = FakeActivityCenter()
        let gone = EventActivityEvent(
            attributes: EventActivityAttributes(vaultId: fixture.summary.id, eventId: "gone"),
            state: .init(
                title: "Gone", startAt: Date().addingTimeInterval(3600), endAt: Date().addingTimeInterval(5400),
                colorHex: nil
            )
        )
        center.live = [EventActivityRecord(id: "x", event: gone, phase: .pending)]
        let refresh = CalendarBackgroundRefresh(activities: center, activitySettings: { allOn })
        refresh.store = store
        refresh.reconciler = scope
        let group = try TemporaryGroup()
        let shell = RefreshShell(
            filler: opened.filler,
            writer: WidgetSnapshotWriter(
                vault: opened.vault, secureStore: opened.secureStore, exporters: [], files: group.store
            ),
            host: nil
        )
        refresh.shell = shell
        let task = FakeTaskRun()

        await refresh.run(task) { nil }.value

        #expect(center.live.isEmpty)
        #expect(center.requests.isEmpty)
        #expect(task.completions == [true])
    }
}
