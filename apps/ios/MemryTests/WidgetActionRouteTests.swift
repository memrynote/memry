import Foundation
import MemryCore
import os
import Testing

@testable import Memry

// #4935. A widget checkbox's action applied in the app process: through the
// shell's host when there is one, otherwise through a vault opened with no
// shell, which pulls, replays, exports `tasks.json` and lets the vault go once
// the pass sending the write ends. Past the deadline the route returns and the
// action waits in the outbox for the next foreground. The deadline is a sleep
// the test controls: one that never ends, or one that has already passed.

private let daily = RepeatRule(
    frequency: "daily", interval: 1, daysOfWeek: nil, monthlyType: nil, dayOfMonth: nil, weekOfMonth: nil,
    dayOfWeekForMonth: nil, endType: "never", endDate: nil, endCount: nil, completedCount: 0, createdAt: nil
)

private let neverPasses: @Sendable (Duration) async throws -> Void = { _ in try await Task.sleep(for: .seconds(3600)) }
private let alreadyPassed: @Sendable (Duration) async throws -> Void = { _ in }

/// A headless session over a test vault that records what the route did.
@MainActor
private final class FakeSession: WidgetActionSession {
    let host: WidgetActionHost
    private(set) var events: [String] = []
    private let onExport: @MainActor () async -> Void
    private let ended = WidgetTestGate()

    init(host: WidgetActionHost, onExport: @escaping @MainActor () async -> Void = {}) {
        self.host = host
        self.onExport = onExport
    }

    func export() async {
        events.append("export")
        await onExport()
    }

    func end() {
        events.append("end")
        ended.release()
    }

    /// Returns once the route let the vault go.
    func letGo() async { await ended.wait() }
}

/// Counts the background tasks a host begins and ends.
private final class Holds: Sendable {
    private let counts = OSAllocatedUnfairLock(initialState: (begun: 0, ended: 0))
    var begun: Int { counts.withLock { $0.begun } }
    var ended: Int { counts.withLock { $0.ended } }

    var hold: ExchangeHold {
        ExchangeHold { [counts] in
            counts.withLock { $0.begun += 1 }
            return { counts.withLock { $0.ended += 1 } }
        }
    }
}

/// Writes `tasks.json` from `vault` into `group`.
@MainActor
private func tasksWriter(_ vault: TasksTestVault, _ group: TemporaryGroup) -> WidgetSnapshotWriter {
    WidgetSnapshotWriter(
        vault: vault.vault, secureStore: TaskTestKeychain(),
        exporters: [TasksWidgetExporter(defaultsSuite: vault.defaultsSuite)], files: group.store,
        executor: CoreExecutor(label: "widget-action-route-tests"),
        device: { WidgetDeviceSettings(features: .allOn, showContent: true) },
        reload: { _ in }, now: { TasksTestVault.referenceNow }
    )
}

@MainActor
@Suite("Widget action route")
struct WidgetActionRouteTests {
    @Test("with no shell, the session pulls, replays, exports the next occurrence, then lets go after the push")
    func headlessInOrder() async throws {
        let vault = try TasksTestVault()
        let id = try vault.task("Water plants", project: vault.project(), due: "2026-01-14")
        _ = try vault.tasks.setRepeat(id: id, rule: daily, repeatFrom: nil)
        let group = try TemporaryGroup()
        try WidgetOutbox(group.store).append(widgetTap(.completeTask, id))
        let passes = ScriptedPasses()
        let holds = Holds()
        var doneAtExport: Bool?
        let writer = tasksWriter(vault, group)
        let session = FakeSession(host: actionHost(vault, group, filler: passes, hold: holds.hold)) {
            doneAtExport = try? vault.tasks.get(id: id)?.isDone
            await writer.write()
        }
        let route = WidgetActionRoute(shell: { nil }, session: { session }, sleep: neverPasses)

        #expect(await route.run())
        #expect(session.host.pushing != nil, "the pass sending the write started before the route returned")
        await session.letGo()

        #expect(doneAtExport == true, "the export ran after the replay")
        #expect(session.events == ["export", "end"])
        #expect(passes.passes == 2, "one pull before the replay, one pass sending it")
        #expect((holds.begun, holds.ended) == (1, 1))
        #expect(WidgetOutbox(group.store).pending().isEmpty)
        let file = try #require(group.store.read(TasksSnapshot.self).value)
        #expect(file.tasks[id]?.isDone == true)
        let next = file.tasks.values.first { $0.title == "Water plants" && !$0.isDone }
        #expect(next?.dueDate == "2026-01-15")
    }

    @Test("a slow open returns at the deadline with the action pending, and the next open applies it")
    func slowOpen() async throws {
        let vault = try TasksTestVault()
        let id = try vault.task("Call", project: vault.project())
        let group = try TemporaryGroup()
        let outbox = WidgetOutbox(group.store)
        try outbox.append(widgetTap(.completeTask, id))
        let opening = WidgetTestGate()
        let session = FakeSession(host: actionHost(vault, group))
        let route = WidgetActionRoute(
            shell: { nil }, session: { await opening.wait(); return session }, sleep: alreadyPassed
        )

        #expect(await route.run() == false)
        #expect(outbox.pending().count == 1)
        opening.release()
        await session.letGo()

        #expect(session.events == ["end"], "a session opened past the deadline is let go unused")
        #expect(outbox.pending().count == 1)
        #expect(try vault.tasks.get(id: id)?.isDone == false)
        await actionHost(vault, group).open()
        #expect(outbox.pending().isEmpty)
        #expect(try vault.tasks.get(id: id)?.isDone == true)
    }

    @Test("a pull that ends past the deadline applies nothing over it")
    func slowPull() async throws {
        let vault = try TasksTestVault()
        let id = try vault.task("Call", project: vault.project())
        let group = try TemporaryGroup()
        let outbox = WidgetOutbox(group.store)
        try outbox.append(widgetTap(.completeTask, id))
        let pulling = WidgetTestGate()
        let passes = GatedPasses(gate: pulling)
        let session = FakeSession(host: actionHost(vault, group, filler: passes))
        let route = WidgetActionRoute(shell: { nil }, session: { session }, sleep: alreadyPassed)

        #expect(await route.run() == false)
        pulling.release()
        await session.letGo()

        #expect(passes.passes == 1)
        #expect(session.events == ["end"])
        #expect(outbox.pending().count == 1)
        #expect(try vault.tasks.get(id: id)?.isDone == false)
    }

    @Test("a deadline passing while the drain waits for the core queue still exports what it applied")
    func deadlineDuringDrain() async throws {
        let vault = try TasksTestVault()
        let id = try vault.task("Water plants", project: vault.project(), due: "2026-01-14")
        _ = try vault.tasks.setRepeat(id: id, rule: daily, repeatFrom: nil)
        let group = try TemporaryGroup()
        let outbox = WidgetOutbox(group.store)
        try outbox.append(widgetTap(.completeTask, id))
        let executor = CoreExecutor(label: "widget-action-route-tests")
        let release = await block(executor)
        let pulled = WidgetTestGate()
        pulled.release()
        let passes = GatedPasses(gate: pulled)
        let (deadline, pass) = AsyncStream<Void>.makeStream()
        // The drain reads the clock once it starts, after the pull: the
        // deadline passes there, while the replay waits for the held queue.
        let host = actionHost(vault, group, filler: passes, executor: executor) {
            if passes.passes > 0 { pass.yield() }
            return Date().addingTimeInterval(60)
        }
        let writer = tasksWriter(vault, group)
        let session = FakeSession(host: host) { await writer.write() }
        let route = WidgetActionRoute(
            shell: { nil }, session: { session }, sleep: { _ in for await _ in deadline { return } }
        )

        #expect(await route.run() == false)
        release()
        await session.letGo()

        #expect(session.events == ["export", "end"])
        #expect(outbox.pending().isEmpty)
        let file = try #require(group.store.read(TasksSnapshot.self).value)
        #expect(file.tasks[id]?.isDone == true)
        let next = file.tasks.values.first { $0.title == "Water plants" && !$0.isDone }
        #expect(next?.dueDate == "2026-01-15")
    }

    @Test("with no vault to open the outbox is left as it is")
    func noSession() async throws {
        let vault = try TasksTestVault()
        let id = try vault.task("Call", project: vault.project())
        let group = try TemporaryGroup()
        let outbox = WidgetOutbox(group.store)
        try outbox.append(widgetTap(.completeTask, id))
        let before = outbox.pending()
        let route = WidgetActionRoute(shell: { nil }, session: { nil }, sleep: neverPasses)

        #expect(await route.run())

        #expect(outbox.pending() == before)
        #expect(try vault.tasks.get(id: id)?.isDone == false)
    }

    @Test("the shell's host applies the action and asks for a write; no headless session opens")
    func shellHost() async throws {
        let vault = try TasksTestVault()
        let id = try vault.task("Call", project: vault.project())
        let group = try TemporaryGroup()
        let shell = actionHost(vault, group)
        var writes = 0
        shell.requestWrite = { writes += 1 }
        await shell.open()
        try WidgetOutbox(group.store).append(widgetTap(.completeTask, id))
        var opened = false
        let route = WidgetActionRoute(
            shell: { shell }, session: { opened = true; return nil }, sleep: neverPasses
        )

        #expect(await route.run())

        #expect(!opened)
        #expect(writes == 1)
        #expect(try vault.tasks.get(id: id)?.isDone == true)
    }

    @Test("a tap made while the shell's vault opens waits for the open's pull, then applies")
    func shellOpening() async throws {
        let vault = try TasksTestVault()
        let id = try vault.task("Call", project: vault.project())
        let group = try TemporaryGroup()
        try WidgetOutbox(group.store).append(widgetTap(.completeTask, id))
        let pulling = WidgetTestGate()
        let passes = GatedPasses(gate: pulling)
        let shell = actionHost(vault, group, filler: passes)
        let opening = Task { await shell.open() }
        await passes.entered.wait()
        let route = WidgetActionRoute(shell: { shell }, session: { nil }, sleep: neverPasses)
        let running = Task { await route.run() }
        await Task.yield()

        #expect(try vault.tasks.get(id: id)?.isDone == false, "nothing applies before the pull")
        pulling.release()
        #expect(await running.value)

        #expect(try vault.tasks.get(id: id)?.isDone == true)
        _ = await opening.value
    }
}
