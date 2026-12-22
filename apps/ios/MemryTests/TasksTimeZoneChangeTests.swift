import Foundation
import MemryCore
import Synchronization
import Testing

@testable import Memry

@MainActor
@Suite("Tasks time-zone changes")
struct TasksTimeZoneChangeTests {
    @Test("same-date zone switch refreshes Today and the widget without a sync pass")
    func refreshesAcrossSameDateSwitch() async throws {
        let berlin = try #require(TimeZone(identifier: "Europe/Berlin"))
        let newYork = try #require(TimeZone(identifier: "America/New_York"))
        let now = try Date("2026-01-14T12:00:00Z", strategy: .iso8601)
        let stamp = try Date("2026-01-14T01:00:00Z", strategy: .iso8601)
        let day = "2026-01-14"
        #expect(TaskDates.key(now, zone: berlin) == day)
        #expect(TaskDates.key(now, zone: newYork) == day)

        let vault = try TasksTestVault()
        defer { try? FileManager.default.removeItem(at: vault.directory) }
        let project = try vault.project()
        _ = try vault.task("Still open", project: project, due: day)
        let done = try vault.task("Done in Berlin", project: project)
        try vault.complete(done, at: stamp, zone: berlin)
        let zone = Mutex(berlin)
        vault.store.clock = { now }
        vault.store.timeZone = { zone.withLock { $0 } }
        await vault.store.load()
        await vault.store.selectTab(.today)
        #expect(vault.store.todayProgress?.done == 1)

        let group = try TemporaryGroup()
        var reloads: Set<String> = []
        let writer = WidgetSnapshotWriter(
            vault: vault.vault, secureStore: TaskTestKeychain(),
            exporters: [WidgetMetaExporter(), TasksWidgetExporter(defaultsSuite: vault.defaultsSuite)],
            files: group.store, executor: CoreExecutor(label: "tasks-zone-test"),
            device: { WidgetDeviceSettings(features: .allOn, showContent: true) },
            reload: { reloads.insert($0) }, now: { now }, timeZone: { zone.withLock { $0 } },
            discover: { WidgetPlacements() }
        )
        await writer.write()
        reloads.removeAll()
        func entry(in zone: TimeZone) -> TasksEntry {
            TasksTimeline.entry(
                .tab(.today), file: group.store.read(TasksSnapshot.self),
                meta: group.store.read(WidgetMeta.self), at: now, zone: zone
            )
        }
        if case let .content(page) = entry(in: berlin).state {
            #expect(page.list.done == [done])
        } else {
            Issue.record("Berlin export did not produce Today")
        }
        switch entry(in: newYork).state {
        case .stale: break
        default: Issue.record("New York accepted Berlin's counts for the same date")
        }

        zone.withLock { $0 = newYork }
        NotificationCenter.default.post(name: .NSSystemTimeZoneDidChange, object: nil)
        await waitUntil(timeoutIterations: 1_000) {
            vault.store.todayProgress?.done == 0 && reloads.contains(WidgetKind.taskProgress)
        }
        #expect(vault.store.todayProgress?.done == 0)
        #expect(vault.store.todayProgress?.total == 1)
        #expect(vault.store.syncPasses == 0)
        #expect(reloads.isSuperset(of: [WidgetKind.tasks, WidgetKind.taskProgress]))
        if case let .content(page) = entry(in: newYork).state {
            #expect(page.list.done.isEmpty)
            #expect(page.list.total == 1)
        } else {
            Issue.record("The new-zone export did not produce Today")
        }
        #expect(try vault.tasks.get(id: done)?.completedAt == TaskDates.iso(stamp))
    }
}
