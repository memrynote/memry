import Foundation
import MemryCore
import Synchronization
import Testing

@testable import Memry

// #4936. One background refresh wake: the sync pass, the widget outbox, a
// second pass for what it wrote, the snapshot, the Live Activity, then the
// task completes. `BGTaskScheduler` is not available on the simulator, so the
// wake is driven through `run(_:background:)` with a fake task.

/// Steps in the order they ran, across actors.
final class WakeLog: Sendable {
    private let steps = Mutex<[String]>([])
    var all: [String] { steps.withLock { $0 } }
    func add(_ step: String) { steps.withLock { $0.append(step) } }
}

/// A sync pass that logs itself and runs `pull` (what other devices changed).
final class LoggedPasses: VaultFilling, Sendable {
    let log: WakeLog
    private let name: String
    private let pull: Mutex<(@Sendable () throws -> Void)?> = Mutex(nil)
    private let firstSyncComplete: Bool
    private let firstSyncCheck = Mutex<HeldFirstSyncCheck?>(nil)

    init(log: WakeLog = WakeLog(), name: String = "pass", firstSyncComplete: Bool = true) {
        self.log = log
        self.name = name
        self.firstSyncComplete = firstSyncComplete
    }

    var passes: Int { log.all.count { $0 == name } }

    /// What the next passes bring.
    func bring(_ change: @escaping @Sendable () throws -> Void) { pull.withLock { $0 = change } }

    func syncNow() async throws -> SyncPassSummary {
        log.add(name)
        try pull.withLock { $0 }?()
        return SyncPassSummary(pulled: 0, deleted: 0, bodies: 0, pushed: 0, rejected: 0, pending: 0)
    }

    /// The next first-sync checks wait for `check`.
    func hold(_ check: HeldFirstSyncCheck) { firstSyncCheck.withLock { $0 = check } }

    func isFirstSyncComplete() async throws -> Bool {
        await firstSyncCheck.withLock { $0 }?.wait()
        return firstSyncComplete
    }
    func firstSync(
        progress: @escaping @MainActor @Sendable (SyncProgress) -> Void
    ) async throws -> FirstSyncSummary { .none }
    func pullNoteBody(noteId: String) async throws -> BodyFetchSummary {
        BodyFetchSummary(updates: 0, baselines: 0, stopped: false)
    }
}

/// A first-sync check that waits for `release()`.
final class HeldFirstSyncCheck: Sendable {
    private let state = Mutex<(entered: Bool, waiting: CheckedContinuation<Void, Never>?)>((false, nil))
    var entered: Bool { state.withLock { $0.entered } }

    func wait() async {
        await withCheckedContinuation { continuation in state.withLock { $0 = (true, continuation) } }
    }

    func release() {
        state.withLock {
            $0.waiting?.resume()
            $0.waiting = nil
        }
    }
}

struct AnyMint: VaultFillerMinting {
    let made: any VaultFilling
    func filler(for vault: Vault, named name: String) async throws -> any VaultFilling { made }
}

/// Parks the core queue inside its build until `release()`, then fails, so
/// the export stops between the files before it and those after it.
final class HeldExporter: WidgetSnapshotExporter, @unchecked Sendable {
    let kinds = ["memry.test"]
    let carriesContent = false
    private let entered = DispatchSemaphore(value: 0)
    private let gate = DispatchSemaphore(value: 0)

    struct Failed: Error {}

    func build(_ context: WidgetExportContext) throws -> TasksSnapshot {
        entered.signal()
        gate.wait()
        throw Failed()
    }

    func waitForBuild() async {
        await withCheckedContinuation { continuation in
            DispatchQueue.global().async {
                self.entered.wait()
                continuation.resume()
            }
        }
    }

    func release() { gate.signal() }
}

@MainActor
private final class WakeReloads {
    var kinds: [String] = []
}

let liveActivityOff = EventActivitySettings(isOn: false, lead: 15 * 60, allowed: true, calendarOn: true)

/// A task made on another device, as a pass applies it.
nonisolated func remoteTask(_ tasks: Tasks, _ title: String, project: String) throws {
    _ = try tasks.create(input: NewTaskInput(
        title: title, projectId: project, statusId: nil, parentId: nil, priority: 0, description: nil,
        dueDate: nil, dueTime: nil, startDate: nil, repeat: nil, repeatFrom: nil, tags: [],
        linkedNoteIds: [], linkedCanvasIds: [], sourceNoteId: nil, position: nil
    ))
}

/// `tasks.json`'s bytes, which hold each row's title.
func tasksFile(_ group: TemporaryGroup) -> String {
    let url = group.folder.appendingPathComponent(TasksSnapshot.fileName)
    return (try? String(contentsOf: url, encoding: .utf8)) ?? ""
}

@MainActor
@Suite("#4936 background refresh wake", .serialized)
struct BackgroundRefreshWakeTests {
    @Test("one wake: sync pass, replay, the pass sending it, snapshot, Live Activity, then the task completes")
    func order() async throws {
        let vault = try TasksTestVault()
        let id = try vault.task("Call", project: vault.project())
        let group = try TemporaryGroup()
        try WidgetOutbox(group.store).append(widgetTap(.completeTask, id))
        let log = WakeLog()
        let host = actionHost(vault, group, filler: LoggedPasses(log: log, name: "push"))
        let task = FakeTaskRun()
        let wake = RefreshWake(
            sync: { log.add("sync") },
            replay: RefreshWake.replay(host, opening: true),
            export: { log.add("export") },
            activities: { log.add("activities") }
        )

        await CalendarBackgroundRefresh.drive(task) { await wake.run() }.value

        #expect(log.all == ["sync", "push", "export", "activities"])
        #expect(task.completions == [true])
        #expect(try vault.tasks.get(id: id)?.isDone == true)
    }

    @Test("a wake that brings nothing new reloads no widget; one that brings a task reloads only its file's")
    func nothingNewReloadsNothing() async throws {
        let vault = try TasksTestVault()
        let project = try vault.project()
        _ = try vault.task("Call", project: project)
        let group = try TemporaryGroup()
        let passes = LoggedPasses()
        let reloads = WakeReloads()
        let tasks = TasksWidgetExporter(defaultsSuite: vault.defaultsSuite)
        let writer = WidgetSnapshotWriter(
            vault: vault.vault, secureStore: TaskTestKeychain(), exporters: [WidgetMetaExporter(), tasks],
            files: group.store, executor: CoreExecutor(label: "refresh-wake-tests"),
            reload: { reloads.kinds.append($0) }, discover: { nil }
        )
        let shell = RefreshShell(filler: passes, writer: writer, host: nil)
        let refresh = CalendarBackgroundRefresh(activities: FakeActivityCenter(), activitySettings: { liveActivityOff })
        refresh.shell = shell

        await refresh.run(FakeTaskRun()) { nil }.value
        #expect(!reloads.kinds.isEmpty)

        reloads.kinds = []
        await refresh.run(FakeTaskRun()) { nil }.value
        #expect(reloads.kinds.isEmpty)

        let core = vault.tasks
        passes.bring { try remoteTask(core, "From desktop", project: project) }
        await refresh.run(FakeTaskRun()) { nil }.value
        #expect(Set(reloads.kinds) == Set(tasks.kinds))
        #expect(tasksFile(group).contains("From desktop"))
    }

    @Test("an expiry between two files completes the task at once, and each file reads old or new")
    func expiryBetweenTwoFiles() async throws {
        let vault = try TasksTestVault()
        let project = try vault.project()
        _ = try vault.task("Call", project: project)
        let group = try TemporaryGroup()
        let executor = CoreExecutor(label: "refresh-wake-expiry-tests")
        let tasks = TasksWidgetExporter(defaultsSuite: vault.defaultsSuite)
        func writer(_ exporters: [any WidgetSnapshotExporter]) -> WidgetSnapshotWriter {
            WidgetSnapshotWriter(
                vault: vault.vault, secureStore: TaskTestKeychain(), exporters: exporters, files: group.store,
                executor: executor, reload: { _ in }, discover: { nil }
            )
        }
        await writer([WidgetMetaExporter(), tasks]).write()
        _ = try vault.task("From desktop", project: project)
        let held = HeldExporter()
        let shell = RefreshShell(filler: nil, writer: writer([WidgetMetaExporter(), held, tasks]), host: nil)
        let refresh = CalendarBackgroundRefresh(activities: FakeActivityCenter(), activitySettings: { liveActivityOff })
        refresh.shell = shell
        let task = FakeTaskRun()

        let work = refresh.run(task) { nil }
        await held.waitForBuild()
        task.expirationHandler?()
        while task.completions.isEmpty { await Task.yield() }

        #expect(task.completions == [false])
        #expect(group.store.read(WidgetMeta.self).value != nil)
        #expect(group.store.read(TasksSnapshot.self).value != nil)
        #expect(!tasksFile(group).contains("From desktop"))

        held.release()
        await work.value
        #expect(task.completions == [false])
        #expect(group.store.read(TasksSnapshot.self).value != nil)
    }

    @Test("the app asks for a wake as it leaves with a vault that syncs, or with the Calendar on")
    func asksForAWake() {
        #expect(CalendarBackgroundRefresh.asksForWake(syncs: true, calendarOn: false))
        // A local vault's subscribed feeds need no account.
        #expect(CalendarBackgroundRefresh.asksForWake(syncs: false, calendarOn: true))
        #expect(!CalendarBackgroundRefresh.asksForWake(syncs: false, calendarOn: false))
    }
}

@MainActor
@Suite("#4936 cold background refresh wake", .serialized)
struct ColdRefreshWakeTests {
    /// A vault opened through the fixture's shared opener; the test holds a
    /// lease so it can write, and the wake opens the same handle.
    @MainActor
    private struct Opened {
        let fixture: OpenerFixture
        let passes: LoggedPasses
        let group: TemporaryGroup
        let background: BackgroundVaultOpen
        let vault: BackgroundVault
        let tasks: Tasks
        let project: String

        init(firstSyncComplete: Bool = true) async throws {
            fixture = OpenerFixture()
            passes = LoggedPasses(firstSyncComplete: firstSyncComplete)
            group = try TemporaryGroup()
            fixture.snapshot.vaultOpened(fixture.summary)
            background = fixture.background(mint: AnyMint(made: passes))
            vault = try #require(await background.open(state: .registered))
            tasks = try vault.vault.tasks(store: vault.secureStore)
            project = try tasks.createProject(
                draft: ProjectDraft(name: "Wake", description: nil, color: nil, icon: nil, statuses: nil)
            )
        }

        func task(_ title: String) throws -> String {
            try tasks.create(input: NewTaskInput(
                title: title, projectId: project, statusId: nil, parentId: nil, priority: 0, description: nil,
                dueDate: nil, dueTime: nil, startDate: nil, repeat: nil, repeatFrom: nil, tags: [],
                linkedNoteIds: [], linkedCanvasIds: [], sourceNoteId: nil, position: nil
            )).created.first ?? ""
        }

        func wake(calendarOn: Bool, center: FakeActivityCenter = FakeActivityCenter()) async -> FakeTaskRun {
            let task = FakeTaskRun()
            await start(task, calendarOn: calendarOn, center: center).value
            return task
        }

        func start(_ task: FakeTaskRun, calendarOn: Bool, center: FakeActivityCenter) -> Task<Void, Never> {
            let refresh = CalendarBackgroundRefresh(
                activities: center, activitySettings: { liveActivityOff }, files: group.store,
                executor: CoreExecutor(label: "cold-wake-tests"),
                exporters: [WidgetMetaExporter(), TasksWidgetExporter(defaultsSuite: "cold-wake-\(UUID())")],
                calendarOn: { calendarOn }
            )
            let background = background
            return refresh.run(task) { await background.open(state: .registered) }
        }

        /// An activity of one of the vault's events, `endAt` from now.
        func activity(_ id: String, endsIn endAt: TimeInterval) -> EventActivityRecord {
            let state = EventActivityAttributes.ContentState(
                title: id, startAt: Date().addingTimeInterval(endAt - 3600), endAt: Date().addingTimeInterval(endAt),
                colorHex: nil
            )
            let attributes = EventActivityAttributes(vaultId: fixture.summary.id, eventId: id)
            let event = EventActivityEvent(attributes: attributes, state: state)
            return EventActivityRecord(id: id, event: event, phase: .shown)
        }
    }

    @Test(
        "with the app terminated, a wake writes tasks.json with what the pass brought; Calendar off syncs records only",
        arguments: [false, true]
    )
    func passBringsATask(calendarOn: Bool) async throws {
        let opened = try await Opened()
        defer { opened.vault.end() }
        let (core, project) = (opened.tasks, opened.project)
        opened.passes.bring { try remoteTask(core, "From desktop", project: project) }

        let task = await opened.wake(calendarOn: calendarOn)

        #expect(task.completions == [true])
        #expect(tasksFile(opened.group).contains("From desktop"))
        // The calendar's pass syncs again after the providers; records alone
        // are one pass.
        #expect(opened.passes.passes == (calendarOn ? 2 : 1))
    }

    @Test("with the app terminated, a pending widget action is applied, pushed and drawn")
    func pendingActionAppliedAndPushed() async throws {
        let opened = try await Opened()
        defer { opened.vault.end() }
        let id = try opened.task("Call")
        let outbox = WidgetOutbox(opened.group.store)
        try outbox.append(widgetTap(.completeTask, id, vaultId: opened.fixture.id))

        let task = await opened.wake(calendarOn: false)

        #expect(task.completions == [true])
        #expect(outbox.pending().isEmpty)
        #expect(try opened.tasks.get(id: id)?.isDone == true)
        // The wake's pass, then the one sending the action; no pull between.
        #expect(opened.passes.passes == 2)
        let file = try #require(opened.group.store.read(TasksSnapshot.self).value)
        #expect(file.vaultId == opened.fixture.id)
    }

    @Test("a vault whose first sync has not completed gets no pass, and its actions wait")
    func firstSyncIncomplete() async throws {
        let opened = try await Opened(firstSyncComplete: false)
        defer { opened.vault.end() }
        let id = try opened.task("Call")
        let outbox = WidgetOutbox(opened.group.store)
        try outbox.append(widgetTap(.completeTask, id, vaultId: opened.fixture.id))

        let task = await opened.wake(calendarOn: true)

        #expect(task.completions == [true])
        #expect(opened.passes.passes == 0)
        #expect(outbox.pending().count == 1)
        #expect(opened.group.store.read(TasksSnapshot.self).value == nil)
    }

    @Test("a vault whose first sync has not completed still has the activity of an event that is over ended")
    func firstSyncIncompleteStillEndsAnEndedActivity() async throws {
        let opened = try await Opened(firstSyncComplete: false)
        defer { opened.vault.end() }
        let center = FakeActivityCenter()
        center.live = [opened.activity("over", endsIn: -60), opened.activity("later", endsIn: 3600)]

        let task = await opened.wake(calendarOn: true, center: center)

        #expect(task.completions == [true])
        #expect(opened.passes.passes == 0)
        #expect(center.ended == ["over"])
        #expect(center.live.map(\.id) == ["later"])
    }

    @Test(.timeLimit(.minutes(1)))
    func expiryDuringFirstSyncCheckRunsNoPass() async throws {
        let opened = try await Opened()
        defer { opened.vault.end() }
        let check = HeldFirstSyncCheck()
        opened.passes.hold(check)
        let task = FakeTaskRun()

        let work = opened.start(task, calendarOn: false, center: FakeActivityCenter())
        while !check.entered { await Task.yield() }
        task.expirationHandler?()
        while task.completions.isEmpty { await Task.yield() }
        check.release()
        await work.value

        #expect(task.completions == [false])
        #expect(opened.passes.passes == 0)
        #expect(opened.group.store.read(TasksSnapshot.self).value == nil)
    }
}
