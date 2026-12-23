import Foundation
import MemryCore
import Testing

@testable import Memry

// #4924. The Tasks exporter's project and saved-filter lists through a real
// vault and the real core: a project's list is its hub's rows, a filter's
// list is the page's All with that filter applied on each day, its done rows
// are the completed tasks the filter picks, and an archived project leaves the
// file until it is restored.

private struct Seeded {
    let work: String
    let home: String
    let ids: [String: String]
    let filter: String

    func id(_ key: String) -> String { ids[key] ?? "missing \(key)" }
}

@MainActor
private func seed(_ vault: TasksTestVault) throws -> Seeded {
    let work = try vault.project("Widget Work")
    let home = try vault.project("Widget Home")
    var ids: [String: String] = [:]
    ids["overdue"] = try vault.task("Overdue report", project: work, due: "2026-01-12", priority: 3)
    ids["call"] = try vault.task("Urgent call", project: work, due: "2026-01-14", priority: 4)
    let trip = try vault.task("Plan trip", project: work, due: "2026-01-14", priority: 2)
    ids["trip"] = trip
    ids["flight"] = try vault.task("Book flight", project: work, due: "2026-01-14", parent: trip)
    ids["undated"] = try vault.task("Someday idea", project: work)
    ids["homeCall"] = try vault.task("Call plumber", project: home, due: "2026-01-15", priority: 4)
    ids["chore"] = try vault.task("Home chore", project: home, due: "2026-01-14", priority: 4)
    let done = try vault.task("Done today", project: work, due: "2026-01-14")
    _ = try vault.tasks.complete(id: done, localNow: "2026-01-14T09:00:00")
    ids["done"] = done
    // Urgent with "call" in its title: done, and picked by the filter.
    let doneCall = try vault.task("Done call back", project: home, due: "2026-01-14", priority: 4)
    _ = try vault.tasks.complete(id: doneCall, localNow: "2026-01-14T09:00:00")
    ids["doneCall"] = doneCall
    // The config's filters and its rules beside it: urgent tasks whose title
    // holds "call".
    var filters = TaskFilterSpec()
    filters.priorities = ["urgent"]
    let sort = TaskSortSpec(field: "title", direction: "desc")
    let config = SavedFilterConfig(filters: filters, sort: sort, starred: nil)
    let rules = #"{"match":"all","rules":[{"field":"title","op":"contains","values":["call"]}]}"#
    let filter = try vault.tasks.createSavedFilter(name: "Urgent Calls", configJson: config.json, expressionJson: rules)
    return Seeded(work: work, home: home, ids: ids, filter: filter)
}

private func context(_ vault: TasksTestVault, showContent: Bool = true) -> WidgetExportContext {
    WidgetExportContext(
        vault: vault.vault,
        secureStore: TaskTestKeychain(),
        device: WidgetDeviceSettings(features: .allOn, showContent: showContent),
        now: TasksTestVault.referenceNow
    )
}

@MainActor
@Suite("Tasks widget exporter: projects and filters")
struct TasksWidgetExporterListsTests {
    @Test("a project's list is its hub's top-level rows in the hub's order, with its done rows")
    func projectListIsTheHub() async throws {
        let vault = try TasksTestVault()
        defer { try? FileManager.default.removeItem(at: vault.directory) }
        let seeded = try seed(vault)
        let file = try TasksWidgetExporter(defaultsSuite: vault.defaultsSuite).build(context(vault))
        await vault.store.load()

        let list = try #require(file.list(.project(id: seeded.work), on: "2026-01-14"))
        let hub = try #require(await vault.store.projectTasks(seeded.work))
        #expect(list.rows == TaskListRules.projectRowIds(hub.taskIds, items: vault.store.items))
        #expect(Set(list.rows) == Set(["overdue", "call", "trip", "undated"].map(seeded.id)))
        #expect(!list.rows.contains(seeded.id("flight")), "a subtask rides under its parent")
        #expect(!list.rows.contains(seeded.id("chore")), "another project's task")
        #expect(list.done == [seeded.id("done")])
        #expect(list.headers.isEmpty)
        #expect(list.openCount == 4)
        #expect(file.tasks[seeded.id("done")]?.isDone == true)
        #expect(file.projects?.map(\.id).contains(seeded.work) == true)
        #expect(file.projects?.first { $0.id == seeded.work }?.name == "Widget Work")
    }

    @Test("a saved filter's list on each day is the page's All with that filter applied, rules included")
    func filterListIsThePage() async throws {
        let vault = try TasksTestVault()
        defer { try? FileManager.default.removeItem(at: vault.directory) }
        let seeded = try seed(vault)
        let now = TasksTestVault.referenceNow
        let file = try TasksWidgetExporter(defaultsSuite: vault.defaultsSuite).build(context(vault))
        #expect(file.filters == [TasksSnapshot.Filter(id: seeded.filter, name: "Urgent Calls")])

        let midnight = Calendar.current.startOfDay(for: now)
        for offset in [0, 1] {
            let date = offset == 0 ? now : try #require(Calendar.current.date(byAdding: .day, value: 1, to: midnight))
            vault.store.clock = { date }
            await vault.store.load()
            let filter = try #require(vault.store.savedFilters.first { $0.id == seeded.filter })
            await vault.store.openSavedFilterLink(filter.id)
            let page = vault.store.listSections().filter { $0.kind != .done }
                .flatMap(\.rows).filter { $0.depth == 0 }.map(\.id)
            let list = try #require(file.list(.filter(id: seeded.filter), on: TaskDates.key(date)))
            #expect(list.rows == page, "day \(offset)")
        }
        let list = try #require(file.list(.filter(id: seeded.filter), on: "2026-01-14"))
        // Urgent (the config) and "call" in the title (the rules), titles descending (the sort).
        #expect(list.rows == [seeded.id("call"), seeded.id("homeCall")])
        #expect(file.list(.filter(id: seeded.filter), on: "2026-01-20") != nil, "every day holds the filter")
    }

    @Test("a saved filter's done rows are the completed tasks it picks, on the page and in the widget")
    func filterDoneRowsMatchTheFilter() async throws {
        let vault = try TasksTestVault()
        defer { try? FileManager.default.removeItem(at: vault.directory) }
        let seeded = try seed(vault)
        let file = try TasksWidgetExporter(defaultsSuite: vault.defaultsSuite).build(context(vault))
        await vault.store.load()
        await vault.store.openSavedFilterLink(seeded.filter)
        // Done starts collapsed and lists no rows until the user opens it.
        vault.store.toggleGroup("done")

        let page = vault.store.listSections().filter { $0.kind == .done }.flatMap(\.rows).map(\.id)
        #expect(page == [seeded.id("doneCall")], "\"Done today\" is done but neither urgent nor a call")
        let list = try #require(file.list(.filter(id: seeded.filter), on: "2026-01-14"))
        #expect(list.done == page)
        #expect(list.doneCount == 1)
    }

    @Test("with showCompleted the widget's headers are the page's section titles, Completed last")
    func completedHeaderIsThePage() async throws {
        let vault = try TasksTestVault()
        defer { try? FileManager.default.removeItem(at: vault.directory) }
        let seeded = try seed(vault)
        let file = try TasksWidgetExporter(defaultsSuite: vault.defaultsSuite).build(context(vault))
        await vault.store.load()
        #expect(vault.store.showsCompleted)

        for selection in [TaskListSelection.tab(.all), .filter(id: seeded.filter)] {
            if case .filter = selection {
                await vault.store.openSavedFilterLink(seeded.filter)
            } else {
                await vault.store.update { $0.tab = .all }
            }
            let entry = TasksTimeline.entry(
                selection, showCompleted: true, file: .found(file),
                meta: .found(sampleMeta(vaultId: file.vaultId)), at: TasksTestVault.referenceNow
            )
            guard case let .content(page) = entry.state else {
                Issue.record("\(selection.id) draws no list")
                continue
            }
            let widget = page.rows.indices.compactMap { page.header(before: $0)?.title }
            let titles = vault.store.listSections().compactMap(\.title)
            #expect(widget == titles, "\(selection.id)")
            #expect(widget.last == TasksCopy.completedGroup, "\(selection.id)")
        }
    }

    @Test("the widget separates completed archived tasks without changing the app Archived view")
    func archivedRowsRespectCompletion() async throws {
        let vault = try TasksTestVault()
        defer { try? FileManager.default.removeItem(at: vault.directory) }
        let work = try vault.project("Archive")
        let open = try vault.task("Archived open", project: work)
        let done = try vault.task("Archived completed", project: work)
        _ = try vault.tasks.complete(id: done, localNow: "2026-01-14T09:00:00")
        _ = try vault.tasks.bulkArchive(ids: [open, done])
        await vault.store.load()
        await vault.store.update { $0.filters.completion = "archived" }

        let app = try vault.tasks.view(query: TaskListRules.query(
            vault.store.state, now: TasksTestVault.referenceNow, zone: .current, weekStartsOn: 1
        ))
        #expect(Set(app.taskIds) == [open, done])
        #expect(app.doneIds.isEmpty)

        let file = try TasksWidgetExporter(defaultsSuite: vault.defaultsSuite).build(context(vault))
        let list = try #require(file.list(.all, on: "2026-01-14"))
        #expect(list.rows == [open])
        #expect(list.done == [done])
        #expect(list.openCount == 1)
        #expect(list.doneCount == 1)
        #expect(list.total == 2)
    }

    @Test("an archived project leaves the file, and restoring it brings its list back")
    func archivedProjectIsGoneUntilRestored() throws {
        let vault = try TasksTestVault()
        defer { try? FileManager.default.removeItem(at: vault.directory) }
        let seeded = try seed(vault)
        let exporter = TasksWidgetExporter(defaultsSuite: vault.defaultsSuite)

        _ = try vault.tasks.setProjectArchived(id: seeded.work, archived: true)
        let archived = try exporter.build(context(vault))
        #expect(archived.list(.project(id: seeded.work), on: "2026-01-14") == nil)
        #expect(archived.projects?.contains { $0.id == seeded.work } == false)
        #expect(archived.list(.project(id: seeded.home), on: "2026-01-14") != nil)

        _ = try vault.tasks.setProjectArchived(id: seeded.work, archived: false)
        let restored = try exporter.build(context(vault))
        #expect(restored.list(.project(id: seeded.work), on: "2026-01-14")?.rows.contains(seeded.id("call")) == true)
    }

    @Test("with the content switch off, no project or filter name reaches the app group")
    func contentOffWritesNoName() async throws {
        let vault = try TasksTestVault()
        defer { try? FileManager.default.removeItem(at: vault.directory) }
        let seeded = try seed(vault)
        for showContent in [true, false] {
            let group = try TemporaryGroup()
            let writer = WidgetSnapshotWriter(
                vault: vault.vault,
                secureStore: TaskTestKeychain(),
                exporters: [WidgetMetaExporter(), TasksWidgetExporter(defaultsSuite: vault.defaultsSuite)],
                files: group.store,
                executor: CoreExecutor(label: "tasks-widget-lists-tests"),
                device: { WidgetDeviceSettings(features: .allOn, showContent: showContent) },
                reload: { _ in },
                now: { TasksTestVault.referenceNow }
            )
            await writer.write()
            let file = try #require(group.store.read(TasksSnapshot.self).value)
            #expect(file.projects?.contains { $0.id == seeded.work } == true)
            #expect(file.list(.filter(id: seeded.filter), on: "2026-01-14") != nil)
            let bytes = try group.allBytes()
            for secret in ["Widget Work", "Widget Home", "Urgent Calls"] {
                #expect((bytes.range(of: Data(secret.utf8)) != nil) == showContent, "\(secret) with \(showContent)")
            }
            let options = TaskListOptions.sections(
                projects: file.projects, filters: file.filters, showContent: showContent
            ).flatMap(\.items).map(\.title)
            #expect(options.contains("Widget Work") == showContent)
            #expect(options.contains(TasksWidgetCopy.projectFallback) == !showContent)
        }
    }


    @Test("the page applies a saved filter through the rule the exporter uses")
    func pageAppliesTheSharedRule() async throws {
        let vault = try TasksTestVault()
        defer { try? FileManager.default.removeItem(at: vault.directory) }
        let seeded = try seed(vault)
        await vault.store.load()
        let filter = try #require(vault.store.savedFilters.first { $0.id == seeded.filter })
        await vault.store.applySavedFilter(filter)

        var expected = TasksViewState()
        expected.apply(savedFilter: filter)
        #expect(vault.store.state.filters == expected.filters)
        #expect(vault.store.state.filters.expression != nil)
        #expect(vault.store.state.sort == TaskSortSpec(field: "title", direction: "desc"))
    }
}
