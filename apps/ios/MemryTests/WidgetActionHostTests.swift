import Foundation
import MemryCore
import Testing

@testable import Memry

// #4932. The action host against taps that land while it works: a tap made
// while the replay before it waited for the core queue still applies, the
// host runs no sync pass when it has nothing to check, and a snapshot written
// before the host applies a tap still draws it.

/// Holds `executor`'s queue until the returned closure runs.
private func block(_ executor: CoreExecutor) async -> @Sendable () -> Void {
    let gate = DispatchSemaphore(value: 0)
    await withCheckedContinuation { (entered: CheckedContinuation<Void, Never>) in
        Task.detached { try? await executor.run { entered.resume(); gate.wait() } }
    }
    return { gate.signal() }
}

@MainActor
@Suite("Widget action host")
struct WidgetActionHostTests {
    /// Taps `first`, then `second` 300 ms later while the core queue holds
    /// the first replay, then frees the queue; returns whether the task ends
    /// done.
    private func race(_ first: WidgetAction.Kind, _ second: WidgetAction.Kind, startDone: Bool) async throws -> Bool {
        let vault = try TasksTestVault()
        let id = try vault.task("Call", project: vault.project())
        if startDone { _ = try vault.tasks.complete(id: id, localNow: tapLocalNow) }
        let group = try TemporaryGroup()
        let outbox = WidgetOutbox(group.store)
        let executor = CoreExecutor(label: "widget-action-host-tests")
        let host = actionHost(vault, group, executor: executor)
        await host.open()
        let release = await block(executor)

        try outbox.append(widgetTap(first, id))
        let firstRun = Task { await host.apply() }
        try await Task.sleep(for: .milliseconds(300))
        try outbox.append(widgetTap(second, id))
        let secondRun = Task { await host.apply() }
        release()
        _ = await (firstRun.value, secondRun.value)

        #expect(outbox.pending().isEmpty)
        return try #require(try vault.tasks.get(id: id)).isDone
    }

    @Test("a reopen tapped while the complete before it waited for the core queue leaves the task open")
    func reopenWhileCompleteWaits() async throws {
        #expect(try await race(.completeTask, .reopenTask, startDone: false) == false)
    }

    @Test("a complete tapped while the reopen before it waited for the core queue leaves the task done")
    func completeWhileReopenWaits() async throws {
        #expect(try await race(.reopenTask, .completeTask, startDone: true) == true)
    }

    @Test("the shell's host and a headless one drain in turn: a reopen tapped while the complete waited applies")
    func twoHostsShareOneQueue() async throws {
        let vault = try TasksTestVault()
        let id = try vault.task("Call", project: vault.project())
        let group = try TemporaryGroup()
        let outbox = WidgetOutbox(group.store)
        let executor = CoreExecutor(label: "widget-action-host-tests")
        let headless = actionHost(vault, group, executor: executor)
        let shell = actionHost(vault, group, executor: executor)
        await headless.open()
        await shell.open()
        let release = await block(executor)

        try outbox.append(widgetTap(.completeTask, id))
        let firstRun = Task { await headless.apply() }
        try await Task.sleep(for: .milliseconds(300))
        try outbox.append(widgetTap(.reopenTask, id))
        let secondRun = Task { await shell.apply() }
        release()
        _ = await (firstRun.value, secondRun.value)

        #expect(outbox.pending().isEmpty)
        #expect(try vault.tasks.get(id: id)?.isDone == false)
    }

    @Test("open runs no sync pass when no action of this vault is pending")
    func openWithNothingPending() async throws {
        let vault = try TasksTestVault()
        let id = try vault.task("Call", project: vault.project())
        let group = try TemporaryGroup()
        try WidgetOutbox(group.store).append(widgetTap(.completeTask, id, vaultId: "vault-other"))
        let passes = ScriptedPasses()

        let drained = await actionHost(vault, group, filler: passes).open()

        #expect(passes.passes == 0)
        #expect(drained == .init())
    }

    @Test("a snapshot written before the host applies a tap draws the tap; another vault's tap is not drawn")
    func snapshotDrawsPendingTaps() async throws {
        let vault = try TasksTestVault()
        let project = try vault.project()
        let mine = try vault.task("Call", project: project, due: "2026-01-14")
        let foreign = try vault.task("Draft", project: project, due: "2026-01-14")
        let group = try TemporaryGroup()
        let outbox = WidgetOutbox(group.store)
        try outbox.append(widgetTap(.completeTask, mine, vaultId: vault.vault.id()))
        try outbox.append(widgetTap(.completeTask, foreign, vaultId: "vault-other"))
        let writer = WidgetSnapshotWriter(
            vault: vault.vault,
            secureStore: TaskTestKeychain(),
            exporters: [WidgetMetaExporter(), TasksWidgetExporter(defaultsSuite: vault.defaultsSuite)],
            files: group.store,
            executor: CoreExecutor(label: "widget-action-host-tests"),
            device: { WidgetDeviceSettings(features: .allOn, showContent: true) },
            reload: { _ in },
            now: { TasksTestVault.referenceNow }
        )

        await writer.write()

        let file = try #require(group.store.read(TasksSnapshot.self).value)
        let all = try #require(file.lists[TaskListKey.all.rawValue])
        #expect(file.tasks[mine]?.isDone == true)
        #expect(all.done.contains(mine) && !all.rows.contains(mine))
        #expect(file.tasks[foreign]?.isDone == false)
        #expect(all.rows.contains(foreign))
        #expect(try vault.tasks.get(id: mine)?.isDone == false, "the vault is not written")
    }
}
