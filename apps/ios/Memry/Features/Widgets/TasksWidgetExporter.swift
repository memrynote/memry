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
// (`filter:<id>`), with the names the edit sheet lists. Every list is one
// question in a single `Tasks.views` call, which reads the vault once: a read
// per list made a large vault's export seconds long.
//
// #4932. A tap the app has not applied yet is drawn over the vault with the
// tap's own patch (`TasksSnapshot.toggling`), so a write made before the
// action host applies it (the write when the vault opens, before its first
// pull) does not undo what the widget drew.

struct TasksWidgetExporter: WidgetSnapshotExporter {
    let kinds = [WidgetKind.tasks, WidgetKind.taskProgress, WidgetKind.today]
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
        let table = TaskTable(tasks: try core.all(), projects: projects, showContent: showContent)
        var plan = TaskListPlan(
            view: view, orders: TaskListOrders(defaults: defaults, vaultId: file.vaultId), table: table
        )
        let live = projects.filter { $0.archivedAt == nil }
        file.projects = live.map {
            TasksSnapshot.Project(id: $0.id, name: showContent ? $0.name : nil, color: $0.color)
        }
        file.filters = savedFilters.map { TasksSnapshot.Filter(id: $0.id, name: showContent ? $0.name : nil) }
        let calendar = Calendar.current
        let midnight = calendar.startOfDay(for: context.now)
        for offset in 0 ..< TasksSnapshot.dayCount {
            let day = offset == 0
                ? context.now
                : calendar.date(byAdding: .day, value: offset, to: midnight) ?? midnight
            file.days.append(TasksSnapshot.Day(date: TaskDates.key(day), lists: [:]))
            for key in TaskListKey.allCases where key.isDaily {
                plan.tab(TasksTab(key), now: day, into: .day(offset, key.rawValue))
            }
            for filter in savedFilters {
                plan.filter(filter, now: day, into: .day(offset, TaskListSelection.filter(id: filter.id).id))
            }
        }
        plan.tab(.all, now: context.now, into: .file(TaskListKey.all.rawValue))
        for project in live {
            plan.project(project.id, now: context.now, into: .file(TaskListSelection.project(id: project.id).id))
        }
        for (slot, list) in try plan.answer(core) {
            switch slot {
            case let .day(offset, key): file.days[offset].lists[key] = list
            case let .file(key): file.lists[key] = list
            }
            for id in list.rows + list.done {
                file.tasks[id] = table.row(id)
            }
        }
        for action in context.outbox.pending(now: context.now) where action.vaultId == file.vaultId
            && context.now.timeIntervalSince(action.createdAt) <= WidgetOutbox.maxAge {
            file = file.toggling(action.taskId, done: action.kind == .completeTask)
        }
        return file
    }
}

/// The lists of one export: each one's place in the file, its core question,
/// and how the answer is laid out.
private struct TaskListPlan {
    enum Slot {
        /// A list of `TasksSnapshot.days[offset]`.
        case day(Int, String)
        /// A list of `TasksSnapshot.lists`.
        case file(String)
    }

    private struct Request {
        let slot: Slot
        let query: TaskViewQuery
        let layout: (TaskViewResult) -> TasksSnapshot.List
    }

    let view: TasksViewState
    let orders: TaskListOrders
    let table: TaskTable
    private var requests: [Request] = []

    init(view: TasksViewState, orders: TaskListOrders, table: TaskTable) {
        (self.view, self.orders, self.table) = (view, orders, table)
    }

    /// A tab of the page, with the page's sort, filters and manual order.
    mutating func tab(_ tab: TasksTab, now: Date, into slot: Slot) {
        var view = view
        view.tab = tab
        page(view, now: now, into: slot)
    }

    /// #4924. The page's All with a saved filter applied, as its link opens it.
    mutating func filter(_ filter: SavedFilterItem, now: Date, into slot: Slot) {
        var view = view
        view.tab = .all
        view.apply(savedFilter: filter)
        page(view, now: now, into: slot)
    }

    /// #4924. A project hub's rows.
    mutating func project(_ id: String, now: Date, into slot: Slot) {
        let items = table.items
        requests.append(Request(
            slot: slot,
            query: TaskListRules.projectQuery(
                id, now: TaskDates.localInstant(now), weekStartsOn: TasksWidgetExporter.weekStartsOn
            ),
            layout: { result in
                TasksSnapshot.List(
                    open: TaskListRules.projectRowIds(result.taskIds, items: items),
                    done: TaskListRules.projectRowIds(result.doneIds, items: items)
                )
            }
        ))
    }

    /// Every list, from one core call over one read of the vault.
    func answer(_ core: Tasks) throws -> [(Slot, TasksSnapshot.List)] {
        let results = try core.views(queries: requests.map(\.query))
        return zip(requests, results).map { request, result in (request.slot, request.layout(result)) }
    }

    private mutating func page(_ view: TasksViewState, now: Date, into slot: Slot) {
        let (items, orders, showContent) = (table.items, orders, table.showContent)
        requests.append(Request(
            slot: slot,
            query: TaskListRules.query(
                view, now: TaskDates.localInstant(now), weekStartsOn: TasksWidgetExporter.weekStartsOn
            ),
            layout: { result in
                let sections = TaskListRules.sections(
                    result, view: view, items: items, today: TaskDates.key(now), orders: orders
                )
                return TasksSnapshot.List(sections, showContent: showContent)
            }
        ))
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
            done: Array(done.prefix(TasksSnapshot.rowLimit - rows.count)),
            doneCount: done.count,
            total: open.count + done.count
        )
    }
}

private extension TasksSnapshot.List {
    /// #4924. A project hub's list: its top-level rows, no section header.
    init(open: [String], done: [String]) {
        let rows = Array(open.prefix(TasksSnapshot.rowLimit))
        self.init(
            rows: rows,
            overdue: 0,
            openCount: open.count,
            done: Array(done.prefix(TasksSnapshot.rowLimit - rows.count)),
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
