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
// #4924. Export the project hub's list and a daily list per saved filter,
// up to the catalog limits, with installed choices first. Only those lists
// become queries in the core batch.

struct TasksWidgetExporter: WidgetSnapshotExporter {
    let kinds = [WidgetKind.tasks, WidgetKind.taskProgress, WidgetKind.today]
    /// The defaults suite the Tasks page keeps its view in; nil is the app's.
    var defaultsSuite: String?

    /// The page's week start (`TasksStore.weekStartsOn`).
    static let weekStartsOn: UInt32 = 1

    /// Titles and subtask paths, with the content switch on.
    let carriesContent = true

    func build(_ context: WidgetExportContext) throws -> TasksSnapshot {
        // Retry once or twice if a concurrent foreground write on
        // `CoreExecutor.shared` committed between `core.all()` and the batch
        // view query, so a torn row/list completion state never hits disk.
        try Self.buildWithRetries(context: context) { try buildAttempt(context) }
    }

    static func isConsistent(
        rows: [String], done: [String], activeRowsOnly: Bool, items: [String: TaskItem]
    ) -> Bool {
        for id in rows {
            guard let item = items[id] else { return false }
            if activeRowsOnly, item.isDone { return false }
        }
        for id in done {
            guard let item = items[id] else { return false }
            if !item.isDone, item.completedAt == nil { return false }
        }
        return true
    }

    static func buildWithRetries(
        maxAttempts: Int = 3,
        context: WidgetExportContext,
        attempt: () throws -> (snapshot: TasksSnapshot, consistent: Bool)
    ) throws -> TasksSnapshot {
        var result = try attempt()
        var count = 1
        while !result.consistent, count < maxAttempts {
            result = try attempt()
            count += 1
        }
        var file = result.snapshot
        for action in context.outbox.pending(now: context.now) where action.vaultId == file.vaultId
            && context.now.timeIntervalSince(action.createdAt) <= WidgetOutbox.maxAge {
            file = file.toggling(action.taskId, done: action.kind == .completeTask)
        }
        return file
    }

    private func buildAttempt(_ context: WidgetExportContext) throws -> (snapshot: TasksSnapshot, consistent: Bool) {
        var file = TasksSnapshot(
            vaultId: context.vault.id(), writtenAt: context.now, days: [], lists: [:], tasks: [:]
        )
        // With Tasks off the file holds no list: the widget draws module-off.
        guard context.device.features.tasks else { return (file, true) }
        let core = try context.vault.tasks(store: context.secureStore)
        let defaults = defaultsSuite.flatMap(UserDefaults.init(suiteName:)) ?? .standard
        var view = TasksViewState.saved(vaultId: file.vaultId, defaults: defaults) ?? TasksViewState()
        view.projectId = nil
        let projects = try core.projects(includeArchived: true)
        let savedFilters = try core.savedFilters()
        let showContent = context.device.showContent
        let table = TaskTable(tasks: try core.all(), projects: projects, showContent: showContent)
        var plan = TaskListPlan(
            view: view, orders: TaskListOrders(defaults: defaults, vaultId: file.vaultId), table: table,
            timeZone: context.timeZone
        )
        let live = projects.filter { $0.archivedAt == nil }
        let installed = context.installedTaskLists
        let projectCatalog = boundedCatalog(live, limit: TasksSnapshot.projectLimit, installed: installed) {
            .project(id: $0.id)
        }
        let filterCatalog = boundedCatalog(savedFilters, limit: TasksSnapshot.filterLimit, installed: installed) {
            .filter(id: $0.id)
        }
        file.projects = projectCatalog.map {
            TasksSnapshot.Project(id: $0.id, name: showContent ? widgetText($0.name) : nil, color: $0.color)
        }
        file.filters = filterCatalog.map {
            TasksSnapshot.Filter(id: $0.id, name: showContent ? widgetText($0.name) : nil)
        }
        file.projectsArePartial = projectCatalog.count < live.count
        file.filtersArePartial = filterCatalog.count < savedFilters.count
        file.missingInstalledLists = Array(projects.lazy.filter { $0.archivedAt != nil }
            .map { TaskListSelection.project(id: $0.id) }
            .filter { installed.contains($0) }
            .prefix(TasksSnapshot.projectLimit).map(\.id)).sorted()
        let queriedProjects = context.scopeTaskListsToInstalled
            ? projectCatalog.filter { installed.contains(.project(id: $0.id)) }
            : projectCatalog
        let queriedFilters = context.scopeTaskListsToInstalled
            ? filterCatalog.filter { installed.contains(.filter(id: $0.id)) }
            : filterCatalog
        let calendar = TaskDates.calendar(in: context.timeZone)
        let midnight = calendar.startOfDay(for: context.now)
        for offset in 0 ..< TasksSnapshot.dayCount {
            let day = offset == 0
                ? context.now
                : calendar.date(byAdding: .day, value: offset, to: midnight) ?? midnight
            file.days.append(TasksSnapshot.Day(
                date: TaskDates.key(day, zone: context.timeZone), lists: [:],
                completionDay: calendar.dateInterval(of: .day, for: day).map(TasksSnapshot.CompletionDay.init)
            ))
            for key in TaskListKey.allCases where key.isDaily {
                plan.tab(TasksTab(key), now: day, into: .day(offset, key.rawValue))
            }
            for filter in queriedFilters {
                plan.filter(filter, now: day, into: .day(offset, TaskListSelection.filter(id: filter.id).id))
            }
        }
        plan.tab(.all, now: context.now, into: .file(TaskListKey.all.rawValue))
        for project in queriedProjects {
            plan.project(project.id, now: context.now, into: .file(TaskListSelection.project(id: project.id).id))
        }
        var consistent = true
        for (slot, list, activeRowsOnly) in try plan.answer(core) {
            switch slot {
            case let .day(offset, key): file.days[offset].lists[key] = list
            case let .file(key): file.lists[key] = list
            }
            if !Self.isConsistent(
                rows: list.rows, done: list.done, activeRowsOnly: activeRowsOnly, items: table.items
            ) {
                consistent = false
            }
            for id in list.rows + list.done where file.tasks[id] == nil {
                file.tasks[id] = table.row(id)
            }
        }
        return (file, consistent)
    }
}

/// Prefer live installed choices, then fill in core order. Preserve that
/// order in the picker, even when a later option displaces an earlier one.
private func boundedCatalog<Item>(
    _ items: [Item], limit: Int, installed: Set<TaskListSelection>, selection: @escaping (Item) -> TaskListSelection
) -> [Item] {
    let pinned = items.lazy.filter { installed.contains(selection($0)) }.prefix(limit).map(selection)
    var remaining = limit - pinned.count
    let selected = Set(pinned)
    return items.filter {
        let key = selection($0)
        if selected.contains(key) { return true }
        guard remaining > 0 else { return false }
        remaining -= 1
        return true
    }
}

/// Bound display text, not identifiers or vault data. Scalars bound encoded
/// bytes even for a single grapheme with many combining marks.
private func widgetText(_ text: String) -> String {
    let prefix = text.unicodeScalars.prefix(128)
    return prefix.endIndex == text.unicodeScalars.endIndex ? text : String(prefix) + "…"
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
        let activeRowsOnly: Bool
        let layout: (TaskViewResult) -> TasksSnapshot.List
    }

    let view: TasksViewState
    let orders: TaskListOrders
    let table: TaskTable
    private var requests: [Request] = []

    let timeZone: TimeZone

    init(view: TasksViewState, orders: TaskListOrders, table: TaskTable, timeZone: TimeZone) {
        (self.view, self.orders, self.table, self.timeZone) = (view, orders, table, timeZone)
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
                id, now: TaskDates.localInstant(now, zone: timeZone), weekStartsOn: TasksWidgetExporter.weekStartsOn
            ),
            activeRowsOnly: true,
            layout: { result in
                TasksSnapshot.List(
                    open: TaskListRules.projectRowIds(result.taskIds, items: items),
                    done: TaskListRules.projectRowIds(result.doneIds, items: items)
                )
            }
        ))
    }

    /// Every list, from one core call over one read of the vault.
    func answer(_ core: Tasks) throws -> [(Slot, TasksSnapshot.List, Bool)] {
        let results = try core.views(queries: requests.map(\.query))
        return zip(requests, results).map { request, result in
            (request.slot, request.layout(result), request.activeRowsOnly)
        }
    }

    private mutating func page(_ view: TasksViewState, now: Date, into slot: Slot) {
        let (items, orders, showContent) = (table.items, orders, table.showContent)
        let today = TaskDates.key(now, zone: timeZone)
        requests.append(Request(
            slot: slot,
            query: TaskListRules.query(
                view, now: now, zone: timeZone, weekStartsOn: TasksWidgetExporter.weekStartsOn
            ),
            activeRowsOnly: view.filters.completion == "active",
            layout: { result in
                let sections = TaskListRules.sections(
                    result, view: view, items: items, today: today, orders: orders
                )
                return TasksSnapshot.List(
                    sections, showContent: showContent,
                    archivedItems: view.filters.completion == "archived" ? items : [:]
                )
            }
        ))
    }
}

/// The task table one export reads, and the page's row facts over it.
private struct TaskTable {
    let items: [String: TaskItem]
    let parentsWithOpenSubtasks: Set<String>
    let projects: [String: ProjectItem]
    let showContent: Bool

    init(tasks: [TaskItem], projects: [ProjectItem], showContent: Bool) {
        items = Dictionary(tasks.map { ($0.id, $0) }, uniquingKeysWith: { first, _ in first })
        parentsWithOpenSubtasks = Set(tasks.lazy.filter { !$0.isDone && $0.archivedAt == nil }.compactMap(\.parentId))
        self.projects = Dictionary(projects.map { ($0.id, $0) }, uniquingKeysWith: { first, _ in first })
        self.showContent = showContent
    }

    func row(_ id: String) -> TasksSnapshot.Row? {
        guard let task = items[id] else { return nil }
        let project = projects[task.projectId]
        return TasksSnapshot.Row(
            title: showContent ? widgetText(task.title) : nil,
            priority: Int(task.priority),
            dueDate: task.dueDate,
            dueTime: task.dueTime,
            isDone: task.isDone,
            isRepeating: task.isRepeating,
            hasOpenSubtasks: parentsWithOpenSubtasks.contains(id),
            projectId: task.projectId,
            projectColor: project?.color,
            path: showContent ? TaskListRules.path(task, items: items, projectName: project?.name)?.map(widgetText) : nil
        )
    }
}

private extension TasksSnapshot.List {
    /// The page's sections as the widget draws them: the open rows top to
    /// bottom with each titled section's header over its first row, the
    /// leading Overdue section's count (a flat list's or the due-date sort's
    /// group), and the Done section. A header naming vault text is left out
    /// with the content switch off.
    init(_ sections: [TaskListLayoutSection], showContent: Bool, archivedItems: [String: TaskItem]) {
        let limit = TasksSnapshot.rowLimit
        var rows: [String] = [], done: [String] = [], headers: [TasksSnapshot.Header] = []
        var openCount = 0, doneCount = 0, overdue = 0
        for section in sections {
            let start = rows.count
            for id in section.ids {
                // Archived app views return completed and unfinished tasks together.
                if section.kind == .done || archivedItems[id]?.isDone == true {
                    doneCount += 1
                    if done.count < limit { done.append(id) }
                } else {
                    openCount += 1
                    if rows.count < limit { rows.append(id) }
                }
            }
            let isOverdue = section.id == "overdue"
            if start == 0 && isOverdue { overdue = rows.count }
            if start < rows.count, let title = section.title, showContent || !section.titleIsContent {
                headers.append(TasksSnapshot.Header(
                    row: start, title: widgetText(title), isOverdue: isOverdue, isContent: section.titleIsContent
                ))
            }
        }
        self.init(
            rows: rows, overdue: overdue, headers: headers, openCount: openCount,
            done: Array(done.prefix(limit - rows.count)), doneCount: doneCount, total: openCount + doneCount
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
