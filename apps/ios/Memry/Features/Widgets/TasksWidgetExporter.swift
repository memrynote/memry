import Foundation
import MemryCore

// #4923. `tasks.json`: the Tasks page's answer for Today, Tomorrow and Next 7
// on each of seven local days, and for All, laid out with the page's own rules
// (`TaskListRules`). Each day asks the core with that day as `now`: the real
// local time on the first, local midnight on the others, so the lists roll
// over at midnight without the app. Filters and sort are the core's defaults
// (`nil`), which are the page's defaults; manual drag order is device-local
// and not applied.

struct TasksWidgetExporter: WidgetSnapshotExporter {
    let kinds = [WidgetKind.tasks, WidgetKind.taskProgress]

    /// The page's week start (`TasksStore.weekStartsOn`).
    static let weekStartsOn: UInt32 = 1

    func build(_ context: WidgetExportContext) async throws -> TasksSnapshot {
        let executor = context.executor
        let vaultId = try await executor.run { context.vault.id() }
        var file = TasksSnapshot(vaultId: vaultId, writtenAt: context.now, days: [], lists: [:], tasks: [:])
        // With Tasks off the file holds no list: the widget draws module-off.
        guard context.device.features.tasks else { return file }
        let core = try await executor.run { try context.vault.tasks(store: context.secureStore) }
        // One core call per turn on the core queue: 22 views of a large vault
        // take seconds, and a screen's calls wait for no more than one.
        func view(_ tab: TasksTab, now: Date) async throws -> TaskViewResult {
            let query = TaskViewQuery(
                tab: tab.rawValue,
                projectId: nil,
                filtersJson: nil,
                sortJson: nil,
                now: TaskDates.localInstant(now),
                weekStartsOn: Self.weekStartsOn
            )
            return try await executor.run { try core.view(query: query) }
        }
        let calendar = Calendar.current
        let midnight = calendar.startOfDay(for: context.now)
        var days: [(date: Date, results: [TaskListKey: TaskViewResult])] = []
        for offset in 0 ..< TasksSnapshot.dayCount {
            let day = offset == 0
                ? context.now
                : calendar.date(byAdding: .day, value: offset, to: midnight) ?? midnight
            var results: [TaskListKey: TaskViewResult] = [:]
            for key in TaskListKey.allCases where key.isDaily {
                results[key] = try await view(TasksTab(key), now: day)
            }
            days.append((day, results))
        }
        let all = try await view(.all, now: context.now)
        // The table is read after the views, so every task a view names is in it
        // unless it was deleted in between, which drops its row.
        let table = try await executor.run {
            TaskTable(
                tasks: try core.all(),
                projects: try core.projects(includeArchived: true),
                showContent: context.device.showContent
            )
        }
        var referenced: Set<String> = []
        func list(_ result: TaskViewResult, _ tab: TasksTab, on date: Date) -> TasksSnapshot.List {
            let list = table.list(result, tab: tab, today: TaskDates.key(date))
            referenced.formUnion(list.rows)
            referenced.formUnion(list.done)
            return list
        }
        for day in days {
            var lists: [String: TasksSnapshot.List] = [:]
            for (key, result) in day.results {
                lists[key.rawValue] = list(result, TasksTab(key), on: day.date)
            }
            file.days.append(TasksSnapshot.Day(date: TaskDates.key(day.date), lists: lists))
        }
        file.lists[TaskListKey.all.rawValue] = list(all, .all, on: context.now)
        for id in referenced {
            file.tasks[id] = table.row(id)
        }
        return file
    }
}

/// The task table one export reads, and the page's row facts over it.
private struct TaskTable: Sendable {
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

    func list(_ result: TaskViewResult, tab: TasksTab, today: String) -> TasksSnapshot.List {
        let open = TaskListRules.rowIds(result.taskIds, tab: tab, items: items)
        let done = TaskListRules.rowIds(result.doneIds, tab: tab, items: items)
        let rows = Array(open.prefix(TasksSnapshot.rowLimit))
        return TasksSnapshot.List(
            rows: rows,
            overdue: TaskListRules.leadingOverdue(rows, tab: tab, items: items, today: today),
            openCount: open.count,
            done: Array(done.prefix(TasksSnapshot.rowLimit)),
            doneCount: done.count,
            total: open.count + done.count
        )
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
