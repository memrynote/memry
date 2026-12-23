import Foundation
import MemryCore
import Testing

@testable import Memry

// #4935. The vault opened with no shell for a widget action: it opens only a
// vault whose first sync completed, and writes `tasks.json` only while the
// snapshot is the one it opened under.

private let neverPasses: @Sendable (Duration) async throws -> Void = { _ in
    try await Task.sleep(for: .seconds(3600))
}

@MainActor
private func headless(
    _ vault: TasksTestVault,
    _ group: TemporaryGroup,
    filler: any VaultFilling,
    generation: UInt64,
    ended: WidgetTestGate
) async -> HeadlessWidgetActions? {
    await HeadlessWidgetActions.open(
        vault.vault, filler: filler, secureStore: TaskTestKeychain(), generation: generation,
        release: { ended.release() }, files: group.store,
        executor: CoreExecutor(label: "widget-action-headless-tests"),
        exporters: [TasksWidgetExporter(defaultsSuite: vault.defaultsSuite)]
    )
}

@MainActor
@Suite("Headless widget actions")
struct WidgetActionHeadlessTests {
    @Test("a vault whose first sync has not completed is let go unopened; the action waits in the outbox")
    func firstSyncIncomplete() async throws {
        let vault = try TasksTestVault()
        let id = try vault.task("Call", project: vault.project())
        let group = try TemporaryGroup()
        let outbox = WidgetOutbox(group.store)
        try outbox.append(widgetTap(.completeTask, id))
        let passes = ScriptedPasses(firstSyncComplete: false)
        let ended = WidgetTestGate()
        let generation = group.store.generation
        let route = WidgetActionRoute(
            shell: { nil },
            session: { await headless(vault, group, filler: passes, generation: generation, ended: ended) },
            sleep: neverPasses
        )

        #expect(await route.run())
        await ended.wait()

        #expect(passes.passes == 0)
        #expect(outbox.pending().count == 1)
        #expect(try vault.tasks.get(id: id)?.isDone == false)
    }

    @Test("a snapshot cleared while the pull runs is not written again", arguments: [false, true])
    func clearDuringPull(cleared: Bool) async throws {
        let vault = try TasksTestVault()
        let id = try vault.task("Call", project: vault.project())
        let group = try TemporaryGroup()
        let outbox = WidgetOutbox(group.store)
        try outbox.append(widgetTap(.completeTask, id))
        let pulling = WidgetTestGate()
        let passes = GatedPasses(gate: pulling)
        let ended = WidgetTestGate()
        let generation = group.store.generation
        let route = WidgetActionRoute(
            shell: { nil },
            session: { await headless(vault, group, filler: passes, generation: generation, ended: ended) },
            sleep: neverPasses
        )
        let running = Task { await route.run() }
        await passes.entered.wait()
        if cleared {
            // A sign-out while the pull runs, then a tap on the widget before
            // its reload draws the cleared state.
            try group.store.clear()
            try outbox.append(widgetTap(.completeTask, id))
        }
        pulling.release()

        #expect(await running.value)
        await ended.wait()

        #expect(outbox.pending().isEmpty)
        #expect((group.store.read(TasksSnapshot.self).value != nil) == !cleared)
    }
}
