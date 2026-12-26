import Foundation
import MemryCore
import Synchronization
import Testing

@testable import Memry

// Regression tests for Candidate #2: placement scoping in TasksWidgetExporter,
// safe fallback when WidgetKit discovery fails, no redundant cold-launch
// rewrite when placements match disk, and off-foreground background execution.

private struct ProbeFile: WidgetSnapshotFile, Equatable {
    static let fileName = "probe.json"
    static let supportedSchema = 1
    var schema = 1
    var vaultId: String
    var writtenAt: Date
    var value: Int
}

private final class GatedProbeExporter: WidgetSnapshotExporter, @unchecked Sendable {
    let kinds = ["memry.probe"]
    let carriesContent = false
    let builds = Mutex(0)
    let entered = DispatchSemaphore(value: 0)
    let gate = DispatchSemaphore(value: 0)

    func build(_ context: WidgetExportContext) throws -> ProbeFile {
        builds.withLock { $0 += 1 }
        entered.signal()
        gate.wait()
        return ProbeFile(vaultId: "vault-probe", writtenAt: context.now, value: builds.withLock { $0 })
    }

    func waitForEntry() async {
        await withCheckedContinuation { continuation in
            DispatchQueue.global().async {
                self.entered.wait()
                continuation.resume()
            }
        }
    }
}

private final class SpyExporter<Inner: WidgetSnapshotExporter>: WidgetSnapshotExporter, @unchecked Sendable {
    let inner: Inner
    let builds = Mutex(0)
    var kinds: [String] { inner.kinds }
    var carriesContent: Bool { inner.carriesContent }

    init(_ inner: Inner) { self.inner = inner }

    func build(_ context: WidgetExportContext) throws -> Inner.File {
        builds.withLock { $0 += 1 }
        return try inner.build(context)
    }
}

@MainActor
private func seedMultiProjectVault(_ vault: TasksTestVault) throws -> (projects: [String], filters: [String]) {
    var projects: [String] = []
    for index in 0 ..< 6 {
        let id = try vault.project("Project \(index)")
        projects.append(id)
        _ = try vault.task("Task \(index)a", project: id, due: "2026-01-14", priority: Int64((index % 4) + 1))
        _ = try vault.task("Task \(index)b", project: id, due: "2026-01-15", priority: 2)
    }
    var filters: [String] = []
    for index in 0 ..< 4 {
        var spec = TaskFilterSpec()
        spec.projectIds = [projects[index]]
        let config = SavedFilterConfig(filters: spec, sort: TaskSortSpec(), starred: nil)
        let id = try vault.tasks.createSavedFilter(name: "Filter \(index)", configJson: config.json, expressionJson: nil)
        filters.append(id)
    }
    return (projects, filters)
}

@MainActor
@Suite("Tasks widget placement scoping and background export")
struct TasksWidgetPlacementScopingTests {
    @Test("scoping to installed lists exports only the four tabs plus placed projects and filters, keeping picker catalogs intact")
    func scopesExportedListsToInstalledPlacements() throws {
        let vault = try TasksTestVault()
        defer { try? FileManager.default.removeItem(at: vault.directory) }
        let seeded = try seedMultiProjectVault(vault)
        let exporter = TasksWidgetExporter(defaultsSuite: vault.defaultsSuite)

        // Fallback (unscoped): 22 tab lists + 6 projects + 4*7 filters = 56 lists.
        let fullContext = WidgetExportContext(
            vault: vault.vault,
            secureStore: TaskTestKeychain(),
            device: WidgetDeviceSettings(features: .allOn, showContent: true),
            now: TasksTestVault.referenceNow,
            installedTaskLists: [],
            scopeTaskListsToInstalled: false
        )
        let full = try exporter.build(fullContext)
        let fullCount = full.lists.count + full.days.reduce(0) { $0 + $1.lists.count }
        #expect(fullCount == 22 + 6 + 4 * TasksSnapshot.dayCount)

        // Scoped with no custom widgets placed: only the 22 tab lists (0 project/filter lists),
        // while `projects` and `filters` catalogs stay complete for the widget edit picker.
        let emptyScoped = try exporter.build(WidgetExportContext(
            vault: vault.vault,
            secureStore: TaskTestKeychain(),
            device: WidgetDeviceSettings(features: .allOn, showContent: true),
            now: TasksTestVault.referenceNow,
            installedTaskLists: [],
            scopeTaskListsToInstalled: true
        ))
        let emptyCount = emptyScoped.lists.count + emptyScoped.days.reduce(0) { $0 + $1.lists.count }
        #expect(emptyCount == 22)
        #expect(emptyScoped.projects == full.projects)
        #expect(emptyScoped.filters == full.filters)
        for day in full.days {
            for key in [TaskListKey.today, .tomorrow, .next7] {
                #expect(emptyScoped.list(key, on: day.date) == full.list(key, on: day.date))
            }
        }
        #expect(emptyScoped.list(.all, on: "2026-01-14") == full.list(.all, on: "2026-01-14"))
        #expect(emptyScoped.list(.project(id: seeded.projects[0]), on: "2026-01-14") == nil)
        #expect(emptyScoped.list(.filter(id: seeded.filters[0]), on: "2026-01-14") == nil)

        // Scoped with 1 project + 1 filter placed: 22 tabs + 1 project + 7 filter days = 30 lists,
        // and every exported list is identical to the unscoped build.
        let installed: Set<TaskListSelection> = [
            .project(id: seeded.projects[2]),
            .filter(id: seeded.filters[1])
        ]
        let subset = try exporter.build(WidgetExportContext(
            vault: vault.vault,
            secureStore: TaskTestKeychain(),
            device: WidgetDeviceSettings(features: .allOn, showContent: true),
            now: TasksTestVault.referenceNow,
            installedTaskLists: installed,
            scopeTaskListsToInstalled: true
        ))
        let subsetCount = subset.lists.count + subset.days.reduce(0) { $0 + $1.lists.count }
        #expect(subsetCount == 22 + 1 + TasksSnapshot.dayCount)
        #expect(subset.list(.project(id: seeded.projects[2]), on: "2026-01-14")
            == full.list(.project(id: seeded.projects[2]), on: "2026-01-14"))
        #expect(subset.list(.project(id: seeded.projects[0]), on: "2026-01-14") == nil)
        for day in full.days {
            #expect(subset.list(.filter(id: seeded.filters[1]), on: day.date)
                == full.list(.filter(id: seeded.filters[1]), on: day.date))
            #expect(subset.list(.filter(id: seeded.filters[0]), on: day.date) == nil)
        }
    }

    @Test("WidgetKit discovery failure falls back to exporting the bounded catalog")
    func discoveryFailureFallsBackSafely() async throws {
        let vault = try TasksTestVault()
        defer { try? FileManager.default.removeItem(at: vault.directory) }
        let seeded = try seedMultiProjectVault(vault)
        let group = try TemporaryGroup()
        let (discovered, signal) = AsyncStream<Void>.makeStream()
        defer { signal.finish() }

        // Seed a scoped snapshot on disk (as from a prior launch with 0 custom widgets).
        let empty = try TasksWidgetExporter(defaultsSuite: vault.defaultsSuite).build(WidgetExportContext(
            vault: vault.vault, secureStore: TaskTestKeychain(),
            device: WidgetDeviceSettings(features: .allOn, showContent: true),
            now: TasksTestVault.referenceNow, installedTaskLists: [], scopeTaskListsToInstalled: true
        ))
        try group.store.write(empty)
        #expect(group.store.read(TasksSnapshot.self).value?.list(.project(id: seeded.projects[0]), on: "2026-01-14") == nil)

        // When discovery returns nil (WidgetKit unavailable), the writer falls back
        // to the bounded catalog so placed widgets are never stranded.
        let writer = WidgetSnapshotWriter(
            vault: vault.vault,
            secureStore: TaskTestKeychain(),
            exporters: [TasksWidgetExporter(defaultsSuite: vault.defaultsSuite)],
            files: group.store,
            executor: CoreExecutor(label: "test-fallback", qos: .utility),
            device: { WidgetDeviceSettings(features: .allOn, showContent: true) },
            reload: { _ in
                if group.store.read(TasksSnapshot.self).value?
                    .list(.project(id: seeded.projects[0]), on: "2026-01-14") != nil {
                    signal.yield(())
                }
            },
            now: { TasksTestVault.referenceNow },
            discover: { nil }
        )
        await writer.write()
        var events = discovered.makeAsyncIterator()
        _ = await events.next()

        let written = try #require(group.store.read(TasksSnapshot.self).value)
        #expect(written.list(.project(id: seeded.projects[0]), on: "2026-01-14") != nil)
        #expect(written.list(.filter(id: seeded.filters[0]), on: "2026-01-14") != nil)
    }

    @Test("cold launch with only built-in Today widget does not trigger a second export pass")
    func builtInTabWidgetDoesNotTriggerSecondPass() async throws {
        let vault = try TasksTestVault()
        defer { try? FileManager.default.removeItem(at: vault.directory) }
        _ = try seedMultiProjectVault(vault)
        let group = try TemporaryGroup()
        let (done, signal) = AsyncStream<Void>.makeStream()
        defer { signal.finish() }

        let prior = try TasksWidgetExporter(defaultsSuite: vault.defaultsSuite).build(WidgetExportContext(
            vault: vault.vault, secureStore: TaskTestKeychain(),
            device: WidgetDeviceSettings(features: .allOn, showContent: true),
            now: TasksTestVault.referenceNow, installedTaskLists: [], scopeTaskListsToInstalled: true
        ))
        try group.store.write(prior)

        let spyMeta = SpyExporter(WidgetMetaExporter())
        let writer = WidgetSnapshotWriter(
            vault: vault.vault,
            secureStore: TaskTestKeychain(),
            exporters: [spyMeta, TasksWidgetExporter(defaultsSuite: vault.defaultsSuite)],
            files: group.store,
            executor: CoreExecutor(label: "test-no-double-write", qos: .utility),
            device: { WidgetDeviceSettings(features: .allOn, showContent: true) },
            reload: { _ in },
            now: { TasksTestVault.referenceNow },
            discover: {
                defer { signal.yield(()) }
                return WidgetPlacements(notes: .init(), taskLists: [.tab(.today)])
            }
        )
        await writer.write()
        var events = done.makeAsyncIterator()
        _ = await events.next()
        try await Task.sleep(for: .milliseconds(50))

        #expect(spyMeta.builds.withLock { $0 } == 1, "built-in Today widget must not trigger a second full export")
    }

    @Test("widget snapshot export runs off CoreExecutor.shared so foreground calls never stall")
    func widgetExportDoesNotStallForegroundExecutor() async throws {
        let group = try TemporaryGroup()
        let gated = GatedProbeExporter()
        let writer = WidgetSnapshotWriter(
            vault: Vault(noHandle: Vault.NoHandle()),
            secureStore: TaskTestKeychain(),
            exporters: [gated],
            files: group.store,
            device: { WidgetDeviceSettings(features: .allOn, showContent: true) },
            reload: { _ in },
            discover: { nil }
        )

        let exportTask = writer.request()
        await gated.waitForEntry()

        // While the widget export is parked inside `build`, a foreground call on
        // `CoreExecutor.shared` must run immediately without blocking.
        let fgResult = try await CoreExecutor.shared.run { 42 }
        #expect(fgResult == 42)

        gated.gate.signal()
        await exportTask.value
        #expect(group.store.read(ProbeFile.self).value?.value == 1)
    }

    @Test("concurrent foreground task completion on CoreExecutor.shared never produces a torn TasksSnapshot")
    func concurrentBackgroundExportRemainsConsistent() async throws {
        let vault = try TasksTestVault()
        defer { try? FileManager.default.removeItem(at: vault.directory) }
        let work = try vault.project("Work")
        let urgent = try vault.task("Urgent", project: work, due: "2026-01-14", priority: 4)
        for index in 0 ..< 5 {
            _ = try vault.task("Task \(index)", project: work, due: "2026-01-14")
        }
        let group = try TemporaryGroup()
        let writer = WidgetSnapshotWriter(
            vault: vault.vault,
            secureStore: TaskTestKeychain(),
            exporters: [TasksWidgetExporter(defaultsSuite: vault.defaultsSuite)],
            files: group.store,
            executor: CoreExecutor.background,
            device: { WidgetDeviceSettings(features: .allOn, showContent: true) },
            reload: { _ in },
            now: { TasksTestVault.referenceNow },
            discover: { WidgetPlacements(notes: .init(), taskLists: [.project(id: work)]) }
        )

        let tasks = vault.tasks
        async let written: Void = writer.write()
        try await CoreExecutor.shared.run {
            _ = try tasks.complete(id: urgent, localNow: "2026-01-14T12:00:00")
        }
        await written

        let file = try #require(group.store.read(TasksSnapshot.self).value)
        let row = try #require(file.tasks[urgent])
        let lists = file.days.flatMap { Array($0.lists.values) } + Array(file.lists.values)
        for list in lists {
            #expect(!(row.isDone && list.rows.contains(urgent)), "done in table, open in list")
            #expect(!(!row.isDone && list.done.contains(urgent)), "open in table, done in list")
        }
    }
}
