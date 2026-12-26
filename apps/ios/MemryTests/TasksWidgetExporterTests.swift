import Foundation
import MemryCore
import Testing
import WidgetKit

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
    _ vault: TasksTestVault,
    group: TemporaryGroup,
    keychain: any SecureStore = TaskTestKeychain(),
    executor: CoreExecutor = CoreExecutor(label: "tasks-widget-exporter-tests"),
    showContent: Bool
) -> WidgetSnapshotWriter {
    WidgetSnapshotWriter(
        vault: vault.vault,
        secureStore: keychain,
        exporters: [WidgetMetaExporter(), TasksWidgetExporter(defaultsSuite: vault.defaultsSuite)],
        files: group.store,
        executor: executor,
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
        now: now
    )
}

/// The open rows the Tasks page draws on `tab`, top to bottom: every row on a
/// date window, the top-level ones on All.
@MainActor
private func pageRows(_ store: TasksStore, tab: TasksTab) async -> (rows: [String], overdue: Int) {
    await store.update { $0.tab = tab }
    let sections = store.listSections().filter { $0.kind != .done }
    let overdue = sections.first { $0.kind == .overdue || $0.id == "overdue" }?.count ?? 0
    return (sections.flatMap(\.rows).filter { $0.depth == 0 }.map(\.id), overdue)
}

/// The page's section titles on its current tab, by the open row each
/// section starts at, over its first `rows` rows.
@MainActor
private func pageTitles(_ store: TasksStore, rows: Int) -> [Int: String] {
    var titles: [Int: String] = [:]
    var start = 0
    for section in store.listSections() where section.kind != .done {
        if let title = section.title, section.count >= 1, start < rows { titles[start] = title }
        start += section.count
    }
    return titles
}

/// The headers a widget list draws, by row.
private func widgetTitles(_ list: TasksSnapshot.List) -> [Int: String] {
    Dictionary(list.headers.map { ($0.row, $0.title) }, uniquingKeysWith: { first, _ in first })
}

/// Counts the widget writes the Tasks page asks for.
@MainActor
private final class RequestCounter {
    var made = 0
}

@MainActor
@Suite("Tasks widget exporter")
struct TasksWidgetExporterTests {
    struct LocalDay: Sendable {
        let zone: String
        let day: String
        let start: String
        let end: String
    }

    @Test("each day's date lists hold the rows, overdue header and progress the page shows that day")
    func rowsMatchThePage() async throws {
        let vault = try TasksTestVault()
        defer { try? FileManager.default.removeItem(at: vault.directory) }
        let ids = try seed(vault)
        let id = { (key: String) in ids[key] ?? "missing \(key)" }
        let now = TasksTestVault.referenceNow
        let file = try TasksWidgetExporter(defaultsSuite: vault.defaultsSuite).build(context(vault, now: now))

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

    @Test(
        "Today counts completions in its local day in the app and the widget",
        arguments: [
            LocalDay(zone: "Europe/Berlin", day: "2026-03-29", start: "2026-03-28T23:00:00Z", end: "2026-03-29T22:00:00Z"),
            LocalDay(zone: "America/New_York", day: "2026-11-01", start: "2026-11-01T04:00:00Z", end: "2026-11-02T05:00:00Z")
        ]
    )
    func completedTodayCounts(_ fixture: LocalDay) async throws {
        let zone = try #require(TimeZone(identifier: fixture.zone))
        let day = fixture.day
        let start = try Date(fixture.start, strategy: .iso8601)
        let end = try Date(fixture.end, strategy: .iso8601)
        let now = end.addingTimeInterval(-1)
        let vault = try TasksTestVault()
        defer { try? FileManager.default.removeItem(at: vault.directory) }
        let work = try vault.project()
        let open = try vault.task("Still open", project: work, due: day)
        var expectedDone: Set<String> = []
        var expectedNextDay: Set<String> = []
        var stamps: [String: String] = [:]
        for (label, boundary, delta, isToday) in [
            ("Before start", start, -1.0, false),
            ("At start", start, 0.0, true),
            ("After start", start, 1.0, true),
            ("Early morning", start, 1_800.0, true),
            ("Late evening", end, -1_800.0, true),
            ("Before end", end, -1.0, true),
            ("At end", end, 0.0, false),
            ("After end", end, 1.0, false)
        ] {
            let id = try vault.task(label, project: work)
            let instant = boundary.addingTimeInterval(delta)
            try vault.complete(id, at: instant, zone: zone)
            stamps[id] = TaskDates.iso(instant)
            if isToday { expectedDone.insert(id) }
            if boundary == end, !isToday { expectedNextDay.insert(id) }
        }

        vault.store.clock = { now }
        vault.store.timeZone = { zone }
        await vault.store.load()
        await vault.store.selectTab(.today)
        vault.store.toggleGroup("done")
        let pageDone = vault.store.listSections().filter { $0.kind == .done }.flatMap(\.rows).map(\.id)
        #expect(Set(pageDone) == expectedDone)
        let progress = try #require(vault.store.todayProgress)
        #expect(progress.done == expectedDone.count)
        #expect(progress.total == expectedDone.count + 1)

        let file = try TasksWidgetExporter(defaultsSuite: vault.defaultsSuite).build(WidgetExportContext(
            vault: vault.vault, secureStore: TaskTestKeychain(),
            device: WidgetDeviceSettings(features: .allOn, showContent: true), now: now, timeZone: zone
        ))
        let timeline = TasksTimeline.timeline(
            .tab(.today), showCompleted: true, file: .found(file),
            meta: .found(sampleMeta(vaultId: file.vaultId)), now: now, zone: zone
        )
        guard case let .content(widget) = timeline.entries.first?.state else {
            Issue.record("Today widget has no content for \(day)")
            return
        }
        #expect(widget.today == day)
        #expect(Set(widget.rows.map(\.id)) == expectedDone.union([open]))
        #expect(widget.list.doneCount == expectedDone.count)
        #expect(widget.list.total == expectedDone.count + 1)
        let next = try #require(timeline.entries.dropFirst().first)
        #expect(next.date == end)
        guard case let .content(nextPage) = next.state else {
            Issue.record("Today widget has no content after midnight")
            return
        }
        #expect(Set(nextPage.list.done) == expectedNextDay)
        for (id, stamp) in stamps {
            #expect(try vault.tasks.get(id: id)?.completedAt == stamp)
        }
    }

    @Test("with the content switch off, no byte of the app group holds a title or a path")
    func contentOffWritesNoTitle() async throws {
        let vault = try TasksTestVault()
        defer { try? FileManager.default.removeItem(at: vault.directory) }
        _ = try seed(vault)
        // Grouped by project, the page's headers name the project.
        await vault.store.update { $0.sort = TaskSortSpec(field: "project", direction: "asc") }

        for showContent in [true, false] {
            let group = try TemporaryGroup()
            await writer(vault, group: group, showContent: showContent).write()

            let file = try #require(group.store.read(TasksSnapshot.self).value)
            #expect(file.list(.today, on: "2026-01-14")?.openCount == 5)
            let all = try #require(file.list(.all, on: "2026-01-14"))
            #expect(all.headers.contains { $0.title == "Widget Work" && $0.isContent } == showContent)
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

    @Test("a failed write with the content switch off removes only files with content: meta.json stays")
    func failedContentOffWriteKeepsMeta() async throws {
        let vault = try TasksTestVault()
        defer { try? FileManager.default.removeItem(at: vault.directory) }
        _ = try seed(vault)
        let group = try TemporaryGroup()
        await writer(vault, group: group, showContent: true).write()
        #expect(group.store.read(WidgetMeta.self).value != nil)

        await writer(vault, group: group, keychain: LockedKeychain(), showContent: false).write()

        #expect(group.store.read(WidgetMeta.self).value != nil, "meta.json holds no vault text")
        #expect(group.store.read(TasksSnapshot.self).value == nil)
    }

    @Test("each list's headers are the page's section titles over the same rows, on all four lists and seven days")
    func headersMatchThePage() async throws {
        let vault = try TasksTestVault()
        defer { try? FileManager.default.removeItem(at: vault.directory) }
        _ = try seed(vault)
        let now = TasksTestVault.referenceNow
        let file = try TasksWidgetExporter(defaultsSuite: vault.defaultsSuite).build(context(vault, now: now))
        let midnight = Calendar.current.startOfDay(for: now)

        for (offset, day) in file.days.enumerated() {
            let date = offset == 0
                ? now
                : try #require(Calendar.current.date(byAdding: .day, value: offset, to: midnight))
            vault.store.clock = { date }
            await vault.store.load()
            for key in TaskListKey.allCases where key.isDaily || offset == 0 {
                let list = try #require(file.list(key, on: day.date))
                await vault.store.update { $0.tab = TasksTab(rawValue: key.rawValue) ?? .all }
                #expect(widgetTitles(list) == pageTitles(vault.store, rows: list.rows.count), "\(day.date) \(key)")
            }
        }
        // Next 7 names the rows after Overdue by their due-date group.
        let next7 = try #require(file.list(.next7, on: TaskDates.key(now)))
        #expect(next7.headers.map(\.title).prefix(2) == [TasksCopy.overdueGroup, TasksCopy.tabToday])
    }

    /// The page keeps one sort and filter set for every tab, and a manual order
    /// per section on this device: the widget reads the ones the page persisted.
    @Test(
        "with the page's sort, filter and manual order, all four lists hold the page's rows and headers",
        arguments: ["priority", "title"]
    )
    func rowsFollowThePageView(sort field: String) async throws {
        let vault = try TasksTestVault()
        defer { try? FileManager.default.removeItem(at: vault.directory) }
        let ids = try seed(vault)
        let work = try #require(try vault.tasks.all().first { $0.id == ids["urgent"] }?.projectId)
        let chore = try vault.task("Home chore", project: vault.project("Home"), due: "2026-01-14", priority: 4)
        let store = vault.store
        await store.load()
        await store.update { state in
            state.sort = TaskSortSpec(field: field, direction: "desc")
            state.filters.projectIds = [work]
        }
        // Each section the page draws, reversed once by hand.
        var reversed: Set<String> = []
        for tab in [TasksTab.today, .tomorrow, .next7, .all] {
            await store.update { $0.tab = tab }
            for section in store.listSections() where !reversed.contains(section.id) {
                let top = section.rows.filter { $0.depth == 0 }.map(\.id)
                guard top.count > 1 else { continue }
                store.listOrders.apply([section.id: top.reversed()])
                reversed.insert(section.id)
            }
        }
        #expect(!reversed.isEmpty)

        let now = TasksTestVault.referenceNow
        let day = TaskDates.key(now)
        let file = try TasksWidgetExporter(defaultsSuite: vault.defaultsSuite).build(context(vault, now: now))
        for key in TaskListKey.allCases {
            let list = try #require(file.list(key, on: day))
            let page = await pageRows(store, tab: TasksTab(rawValue: key.rawValue) ?? .all)
            #expect(list.rows == page.rows, "\(field) \(key)")
            #expect(list.overdue == page.overdue, "\(field) \(key) overdue")
            #expect(!list.rows.contains(chore), "\(field) \(key): the filter hides another project's task")
            #expect(widgetTitles(list) == pageTitles(store, rows: list.rows.count), "\(field) \(key) headers")
        }
    }

    @Test("changing the page's sort, filters or manual order asks for a widget write; a tab switch does not")
    func pageViewChangesRequestAWrite() async throws {
        let vault = try TasksTestVault()
        defer { try? FileManager.default.removeItem(at: vault.directory) }
        _ = try seed(vault)
        let store = vault.store
        let requests = RequestCounter()
        store.requestWidgetWrite = { requests.made += 1 }
        await store.load()

        await store.selectTab(.today)
        #expect(requests.made == 0)
        await store.update { $0.sort = TaskSortSpec(field: "title", direction: "asc") }
        #expect(requests.made == 1)
        await store.updateFilters { $0.priorities = ["urgent", "high", "medium"] }
        #expect(requests.made == 2)
        let section = try #require(store.listSections().first { $0.rows.count > 1 })
        await store.moveRows(in: section, from: IndexSet(integer: 0), to: section.rows.count)
        #expect(requests.made == 3)
    }

    /// `waits` no-op jobs on the export's core queue, then a completion: the core
    /// write lands at each point of the export in turn.
    @Test("a task completed while the export runs is in one vault state across the whole file", arguments: 0 ..< 24)
    func exportIsOneVaultState(waits: Int) async throws {
        let vault = try TasksTestVault()
        defer { try? FileManager.default.removeItem(at: vault.directory) }
        let urgent = try #require(try seed(vault)["urgent"])
        let group = try TemporaryGroup()
        let executor = CoreExecutor(label: "tasks-widget-race-\(waits)")
        let tasks = vault.tasks
        let export = writer(vault, group: group, executor: executor, showContent: true)

        async let written: Void = export.write()
        for _ in 0 ..< waits {
            try await executor.run {}
        }
        try await executor.run { _ = try tasks.complete(id: urgent, localNow: "2026-01-14T12:00:00") }
        await written

        let file = try #require(group.store.read(TasksSnapshot.self).value)
        let row = try #require(file.tasks[urgent])
        let lists = file.days.flatMap { Array($0.lists.values) } + Array(file.lists.values)
        for list in lists {
            #expect(!(row.isDone && list.rows.contains(urgent)), "waits=\(waits): done in the table, open in a list")
            #expect(!(!row.isDone && list.done.contains(urgent)), "waits=\(waits): open in the table, done in a list")
        }
        let open = file.days.compactMap { $0.lists[TaskListKey.next7.rawValue]?.rows.contains(urgent) }
        #expect(Set(open).count == 1, "waits=\(waits): Next 7 days disagree on the task")
    }

    @Test("with Tasks off the file holds no list and no task")
    func tasksOffWritesNoList() async throws {
        let vault = try TasksTestVault()
        defer { try? FileManager.default.removeItem(at: vault.directory) }
        _ = try seed(vault)
        let off = WidgetMeta.Features(inbox: true, journal: true, tasks: false, calendar: true)

        let file = try TasksWidgetExporter(defaultsSuite: vault.defaultsSuite).build(
            context(vault, now: TasksTestVault.referenceNow, features: off)
        )

        #expect(file.days.isEmpty)
        #expect(file.lists.isEmpty)
        #expect(file.tasks.isEmpty)
        #expect(file.vaultId == "vault-test")
    }
}
