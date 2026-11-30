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
    func aColdLaunchWithNoVaultCompletesWithNoPass() async {
        let task = FakeTaskRun()
        let asked = Mutex(0)
        await CalendarBackgroundRefresh().run(task) {
            asked.withLock { $0 += 1 }
            return nil
        }.value
        #expect(asked.withLock { $0 } == 1)
        #expect(task.completions == [true])
    }

    @Test(.timeLimit(.minutes(1)))
    func aColdLaunchRunsThePassOverTheHeadlessVault() async {
        let fixture = OpenerFixture()
        fixture.snapshot.vaultOpened(fixture.summary)
        let filler = PassFiller()
        let background = fixture.background(mint: FixedMint(made: filler))
        let task = FakeTaskRun()

        await CalendarBackgroundRefresh().run(task) { await background.open(state: .registered) }.value

        #expect(filler.passes >= 1)
        #expect(fixture.counting.calls == 1)
        #expect(task.completions == [true])
    }

    @Test(.timeLimit(.minutes(1)))
    func expiryDuringTheHeadlessOpenCompletesTheTaskOnce() async {
        let task = FakeTaskRun()
        let open = HeldPass()
        let work = CalendarBackgroundRefresh().run(task) {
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
}
