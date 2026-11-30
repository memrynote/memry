import Foundation
import MemryCore

// #4923. `tasks.json`: the Tasks page's answer for Today, Tomorrow and Next 7
// on each of seven local days, and for All, laid out with the page's own rules
// (`TaskListRules`). Each day asks the core with that day as `now`: the real
// local time on the first, local midnight on the others, so the lists roll
// over at midnight without the app. Every list takes the sort and filters the
// page saved (one set for all tabs) and this device's manual order, so the
// widget lists the page's rows in the page's order. The page's project scope
// is left out: a tab list names a tab, not a project.
//
// #4924. Each live project gets the project hub's list (`project:<id>`), and
// each saved filter, on each day, the page's All with that filter applied
// (`filter:<id>`), with the names the edit sheet lists.

struct TasksWidgetExporter: WidgetSnapshotExporter {
    let kinds = [WidgetKind.tasks, WidgetKind.taskProgress]
    /// The defaults suite the Tasks page keeps its view in; nil is the app's.
    var defaultsSuite: String?

    /// The page's week start (`TasksStore.weekStartsOn`).
    static let weekStartsOn: UInt32 = 1

    /// Titles and subtask paths, with the content switch on.
    let carriesContent = true

    func build(_ context: WidgetExportContext) throws -> TasksSnapshot {
        var file = TasksSnapshot(
            vaultId: context.vault.id(), writtenAt: context.now, days: [], lists: [:], tasks: [:]
        )
        // With Tasks off the file holds no list: the widget draws module-off.
        guard context.device.features.tasks else { return file }
        let core = try context.vault.tasks(store: context.secureStore)
        let defaults = defaultsSuite.flatMap(UserDefaults.init(suiteName:)) ?? .standard
        var view = TasksViewState.saved(vaultId: file.vaultId, defaults: defaults) ?? TasksViewState()
        view.projectId = nil
        let projects = try core.projects(includeArchived: true)
        let savedFilters = try core.savedFilters()
        let showContent = context.device.showContent
        let lists = TaskListBuilder(
            core: core,
            view: view,
            orders: TaskListOrders(defaults: defaults, vaultId: file.vaultId),
            table: TaskTable(tasks: try core.all(), projects: projects, showContent: showContent)
        )
        let live = projects.filter { $0.archivedAt == nil }
        file.projects = live.map {
            TasksSnapshot.Project(id: $0.id, name: showContent ? $0.name : nil, color: $0.color, icon: $0.icon)
        }
        file.filters = savedFilters.map { TasksSnapshot.Filter(id: $0.id, name: showContent ? $0.name : nil) }
        let calendar = Calendar.current
        let midnight = calendar.startOfDay(for: context.now)
        for offset in 0 ..< TasksSnapshot.dayCount {
            let day = offset == 0
                ? context.now
                : calendar.date(byAdding: .day, value: offset, to: midnight) ?? midnight
            var dayLists: [String: TasksSnapshot.List] = [:]
            for key in TaskListKey.allCases where key.isDaily {
                dayLists[key.rawValue] = try lists.list(TasksTab(key), now: day)
            }
            for filter in savedFilters {
                dayLists[TaskListSelection.filter(id: filter.id).id] = try lists.list(filter, now: day)
            }
            file.days.append(TasksSnapshot.Day(date: TaskDates.key(day), lists: dayLists))
        }
        file.lists[TaskListKey.all.rawValue] = try lists.list(.all, now: context.now)
        for project in live {
            file.lists[TaskListSelection.project(id: project.id).id] = try lists.project(project.id, now: context.now)
        }
        for id in lists.referenced {
            file.tasks[id] = lists.table.row(id)
        }
        return file
    }
}

/// Asks the core for each list of one export and keeps the ids they name.
private final class TaskListBuilder {
    let core: Tasks
    let view: TasksViewState
    let orders: TaskListOrders
    let table: TaskTable
    private(set) var referenced: Set<String> = []

    init(core: Tasks, view: TasksViewState, orders: TaskListOrders, table: TaskTable) {
        (self.core, self.view, self.orders, self.table) = (core, view, orders, table)
    }

    /// A tab of the page, with the page's sort, filters and manual order.
    func list(_ tab: TasksTab, now: Date) throws -> TasksSnapshot.List {
        var view = view
        view.tab = tab
        return try list(view, now: now)
    }

    /// #4924. The page's All with a saved filter applied, as its link opens it.
    func list(_ filter: SavedFilterItem, now: Date) throws -> TasksSnapshot.List {
        var view = view
        view.tab = .all
        view.apply(savedFilter: filter)
        return try list(view, now: now)
    }

    /// #4924. A project hub's rows.
    func project(_ id: String, now: Date) throws -> TasksSnapshot.List {
        let result = try core.view(query: TaskListRules.projectQuery(
            id, now: TaskDates.localInstant(now), weekStartsOn: TasksWidgetExporter.weekStartsOn
        ))
        return keep(TasksSnapshot.List(
            open: TaskListRules.projectRowIds(result.taskIds, items: table.items),
            done: TaskListRules.projectRowIds(result.doneIds, items: table.items)
        ))
    }

    private func list(_ view: TasksViewState, now: Date) throws -> TasksSnapshot.List {
        let result = try core.view(query: TaskListRules.query(
            view, now: TaskDates.localInstant(now), weekStartsOn: TasksWidgetExporter.weekStartsOn
        ))
        let sections = TaskListRules.sections(
            result, view: view, items: table.items, today: TaskDates.key(now), orders: orders
        )
        return keep(TasksSnapshot.List(sections, showContent: table.showContent))
    }

    private func keep(_ list: TasksSnapshot.List) -> TasksSnapshot.List {
        referenced.formUnion(list.rows)
        referenced.formUnion(list.done)
        return list
    }
}

/// The task table one export reads, and the page's row facts over it.
private struct TaskTable {
    let tasks: [TaskItem]
    let items: [String: TaskItem]
    let projects: [String: ProjectItem]
    let showContent: Bool

    init(tasks: [TaskItem], projects: [ProjectItem], showContent: Bool) {
        self.tasks = tasks
        items = Dictionary(tasks.map { ($0.id, $0) }, uniquingKeysWith: { first, _ in first })
        self.projects = Dictionary(projects.map { ($0.id, $0) }, uniquingKeysWith: { first, _ in first })
        self.showContent = showContent
    }

    func row(_ id: String) -> TasksSnapshot.Row? {
        guard let task = items[id] else { return nil }
        let project = projects[task.projectId]
        let subtasks = TaskListRules.subtasks(of: id, in: tasks)
        return TasksSnapshot.Row(
            title: showContent ? task.title : nil,
            priority: Int(task.priority),
            dueDate: task.dueDate,
            dueTime: task.dueTime,
            isDone: task.isDone,
            isRepeating: task.isRepeating,
            hasOpenSubtasks: subtasks.contains { !$0.isDone },
            projectId: task.projectId,
            projectColor: project?.color,
            path: showContent ? TaskListRules.path(task, items: items, projectName: project?.name) : nil
        )
    }
}

private extension TasksSnapshot.List {
    /// The page's sections as the widget draws them: the open rows top to
    /// bottom with each titled section's header over its first row, the
    /// leading Overdue section's count (a flat list's or the due-date sort's
    /// group), and the Done section. A header naming vault text is left out
    /// with the content switch off.
    init(_ sections: [TaskListLayoutSection], showContent: Bool) {
        let openSections = sections.filter { $0.kind != .done }
        let open = openSections.flatMap(\.ids)
        let done = sections.filter { $0.kind == .done }.flatMap(\.ids)
        let rows = Array(open.prefix(TasksSnapshot.rowLimit))
        var headers: [TasksSnapshot.Header] = []
        var start = 0
        for section in openSections {
            if let title = section.title, !section.ids.isEmpty, start < rows.count,
               showContent || !section.titleIsContent {
                headers.append(TasksSnapshot.Header(
                    row: start, title: title, isOverdue: section.id == "overdue", isContent: section.titleIsContent
                ))
            }
            start += section.ids.count
        }
        let overdue = sections.first.flatMap { $0.id == "overdue" ? $0.ids.count : nil } ?? 0
        self.init(
            rows: rows,
            overdue: min(overdue, rows.count),
            headers: headers,
            openCount: open.count,
            done: Array(done.prefix(TasksSnapshot.rowLimit)),
            doneCount: done.count,
            total: open.count + done.count
        )
    }
}

private extension TasksSnapshot.List {
    /// #4924. A project hub's list: its top-level rows, no section header.
    init(open: [String], done: [String]) {
        self.init(
            rows: Array(open.prefix(TasksSnapshot.rowLimit)),
            overdue: 0,
            openCount: open.count,
            done: Array(done.prefix(TasksSnapshot.rowLimit)),
            doneCount: done.count,
            total: open.count + done.count
        )
    }
}

private extension TasksTab {
    init(_ key: TaskListKey) {
        switch key {
        case .today: self = .today
        case .tomorrow: self = .tomorrow
        case .next7: self = .next7
        case .all: self = .all
        }
    }
}
