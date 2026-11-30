import Foundation
import MemryCore
import Testing

@testable import Memry

// #4923. The Tasks exporter through a real vault and the real core: its rows
// are the rows the Tasks page draws for the same day, and with the content
// switch off no byte of the app group holds a title or a path.

@MainActor
private func seed(_ vault: TasksTestVault) throws -> [String: String] {
    let work = try vault.project("Widget Work")
    var ids: [String: String] = [:]
    ids["overdue"] = try vault.task("Overdue report", project: work, due: "2026-01-12", priority: 3)
    ids["urgent"] = try vault.task("Urgent call", project: work, due: "2026-01-14", priority: 4)
    ids["draft"] = try vault.task("Review draft", project: work, due: "2026-01-14", priority: 2)
    let trip = try vault.task("Plan trip", project: work, due: "2026-01-14", priority: 2)
    ids["trip"] = trip
    ids["flight"] = try vault.task("Book flight", project: work, due: "2026-01-14", parent: trip)
    ids["errand"] = try vault.task("Tomorrow errand", project: work, due: "2026-01-15", priority: 1)
    ids["later"] = try vault.task("Weekend chores", project: work, due: "2026-01-17")
    ids["undated"] = try vault.task("Someday idea", project: work)
    let done = try vault.task("Done today", project: work, due: "2026-01-14")
    _ = try vault.tasks.complete(id: done, localNow: "2026-01-14T09:00:00")
    ids["done"] = done
    return ids
}

/// The seeded titles and project name: none may reach the app group with the
/// content switch off.
private let secrets = ["Overdue report", "Urgent call", "Plan trip", "Book flight", "Widget Work", "Done today"]

/// A locked keychain: every core handle made from it fails to open.
private final class LockedKeychain: SecureStore, Sendable {
    func get(key: SecureStoreKey) throws -> Data? { throw SecureStoreError.Locked }
    func set(key: SecureStoreKey, value: Data) throws { throw SecureStoreError.Locked }
    func delete(key: SecureStoreKey) throws { throw SecureStoreError.Locked }
    func clear() throws { throw SecureStoreError.Locked }
}

@MainActor
private func writer(
    _ vault: TasksTestVault, group: TemporaryGroup, keychain: any SecureStore = TaskTestKeychain(), showContent: Bool
) -> WidgetSnapshotWriter {
    WidgetSnapshotWriter(
        vault: vault.vault,
        secureStore: keychain,
        exporters: WidgetSnapshotWriter.exporters,
        files: group.store,
        executor: CoreExecutor(label: "tasks-widget-exporter-tests"),
        device: { WidgetDeviceSettings(features: .allOn, showContent: showContent) },
        reload: { _ in },
        now: { TasksTestVault.referenceNow }
    )
}

private func context(
    _ vault: TasksTestVault, now: Date, features: WidgetMeta.Features = .allOn, showContent: Bool = true
) -> WidgetExportContext {
    WidgetExportContext(
        vault: vault.vault,
        secureStore: TaskTestKeychain(),
        device: WidgetDeviceSettings(features: features, showContent: showContent),
        now: now,
        executor: CoreExecutor(label: "tasks-widget-exporter-tests")
    )
}

/// The open rows the Tasks page draws on `tab`, top to bottom.
@MainActor
private func pageRows(_ store: TasksStore, tab: TasksTab) async -> (rows: [String], overdue: Int) {
    await store.update { $0.tab = tab }
    let sections = store.listSections().filter { $0.kind != .done }
    let overdue = sections.first { $0.kind == .overdue || $0.id == "overdue" }?.count ?? 0
    return (sections.flatMap(\.rows).map(\.id), overdue)
}

@MainActor
@Suite("Tasks widget exporter")
struct TasksWidgetExporterTests {
    @Test("each day's date lists hold the rows, overdue header and progress the page shows that day")
    func rowsMatchThePage() async throws {
        let vault = try TasksTestVault()
        defer { try? FileManager.default.removeItem(at: vault.directory) }
        let ids = try seed(vault)
        let id = { (key: String) in ids[key] ?? "missing \(key)" }
        let now = TasksTestVault.referenceNow
        let file = try await TasksWidgetExporter().build(context(vault, now: now))

        #expect(file.days.count == 7)
        #expect(file.days.map(\.date).first == "2026-01-14")
        #expect(file.days.map(\.date).last == "2026-01-20")
        let midnight = Calendar.current.startOfDay(for: now)
        for (offset, day) in file.days.enumerated() {
            let date = offset == 0
                ? now
                : try #require(Calendar.current.date(byAdding: .day, value: offset, to: midnight))
            vault.store.clock = { date }
            await vault.store.load()
            for (key, tab) in [("today", TasksTab.today), ("tomorrow", .tomorrow), ("next7", .next7)] {
                let page = await pageRows(vault.store, tab: tab)
                let list = try #require(day.lists[key])
                #expect(list.rows == page.rows, "\(day.date) \(key)")
                #expect(list.overdue == page.overdue, "\(day.date) \(key) overdue")
                #expect(list.openCount == page.rows.count, "\(day.date) \(key) open")
                if tab == .today {
                    let progress = vault.store.todayProgress
                    #expect(list.total == (progress?.total ?? 0), "\(day.date) progress total")
                    #expect(list.doneCount == (progress?.done ?? 0), "\(day.date) progress done")
                }
            }
        }

        let today = try #require(file.list(.today, on: "2026-01-14"))
        #expect(today.rows.first == id("overdue"))
        #expect(today.overdue == 1)
        #expect(today.rows.contains(id("flight")))
        #expect(file.list(.tomorrow, on: "2026-01-14")?.rows == [id("errand")])
        // On Jan 15 the errand is today's, and the overdue report is still overdue.
        let next = try #require(file.list(.today, on: "2026-01-15"))
        #expect(next.rows.contains(id("errand")))
        #expect(next.rows.first == id("overdue"))

        let all = try #require(file.list(.all, on: "2026-01-14"))
        #expect(!all.rows.contains(id("flight")), "All lists subtasks under their parent")
        #expect(all.rows.contains(id("undated")))

        let trip = try #require(file.tasks[id("trip")])
        #expect(trip.hasOpenSubtasks)
        #expect(trip.title == "Plan trip")
        #expect(file.tasks[id("flight")]?.path == ["Widget Work", "Plan trip"])
        #expect(file.tasks[id("urgent")]?.priority == 4)
    }

    @Test("a task completed today is in Today's done ids and progress, as the page counts it")
    func completedTodayCounts() async throws {
        let vault = try TasksTestVault()
        defer { try? FileManager.default.removeItem(at: vault.directory) }
        // The core stamps `completedAt` with its own wall clock, so the test's
        // now is that stamp: the day the core counts the completion on, even
        // when the test runs across midnight.
        let created = Date()
        let work = try vault.project("Widget Work")
        _ = try vault.task("Still open", project: work, due: TaskDates.key(created))
        let done = try vault.task("Done now", project: work, due: TaskDates.key(created))
        _ = try vault.tasks.complete(id: done, localNow: TaskDates.localInstant(created))
        let stamp = try #require(try vault.tasks.all().first { $0.id == done }?.completedAt)
        let now = try Date(stamp, strategy: Date.ISO8601FormatStyle(includingFractionalSeconds: true))

        let file = try await TasksWidgetExporter().build(context(vault, now: now))
        vault.store.clock = { now }
        await vault.store.load()
        await vault.store.update { $0.tab = .today }

        let today = try #require(file.list(.today, on: TaskDates.key(now)))
        #expect(today.done == [done])
        #expect(today.doneCount == 1)
        #expect(today.total == 2)
        let progress = try #require(vault.store.todayProgress)
        #expect(progress.done == today.doneCount && progress.total == today.total)
        #expect(file.tasks[done]?.isDone == true)
    }

    @Test("with the content switch off, no byte of the app group holds a title or a path")
    func contentOffWritesNoTitle() async throws {
        let vault = try TasksTestVault()
        defer { try? FileManager.default.removeItem(at: vault.directory) }
        _ = try seed(vault)

        for showContent in [true, false] {
            let group = try TemporaryGroup()
            await writer(vault, group: group, showContent: showContent).write()

            let file = try #require(group.store.read(TasksSnapshot.self).value)
            #expect(file.list(.today, on: "2026-01-14")?.openCount == 5)
            let bytes = try group.allBytes()
            for secret in secrets {
                let found = bytes.range(of: Data(secret.utf8)) != nil
                #expect(found == showContent, "\(secret) with content \(showContent)")
            }
            if !showContent {
                #expect(file.tasks.values.allSatisfy { $0.title == nil && $0.path == nil })
            }
        }
    }

    @Test("a failed write after the content switch goes off leaves no title or path in the app group")
    func failedWriteAfterContentOffLeavesNoTitle() async throws {
        let vault = try TasksTestVault()
        defer { try? FileManager.default.removeItem(at: vault.directory) }
        _ = try seed(vault)
        let group = try TemporaryGroup()
        await writer(vault, group: group, showContent: true).write()
        #expect(try group.allBytes().range(of: Data("Overdue report".utf8)) != nil)

        // The switch goes off, and the next export cannot read the vault.
        await writer(vault, group: group, keychain: LockedKeychain(), showContent: false).write()

        let bytes = try group.allBytes()
        for secret in secrets {
            #expect(bytes.range(of: Data(secret.utf8)) == nil, "\(secret) survived the content switch")
        }
    }

    @Test("with Tasks off the file holds no list and no task")
    func tasksOffWritesNoList() async throws {
        let vault = try TasksTestVault()
        defer { try? FileManager.default.removeItem(at: vault.directory) }
        _ = try seed(vault)
        let off = WidgetMeta.Features(inbox: true, journal: true, tasks: false, calendar: true)

        let file = try await TasksWidgetExporter().build(
            context(vault, now: TasksTestVault.referenceNow, features: off)
        )

        #expect(file.days.isEmpty)
        #expect(file.lists.isEmpty)
        #expect(file.tasks.isEmpty)
        #expect(file.vaultId == "vault-test")
    }
}
