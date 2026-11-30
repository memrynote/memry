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

    /// Titles and subtask paths, with the content switch on.
    let carriesContent = true

    func build(_ context: WidgetExportContext) throws -> TasksSnapshot {
        var file = TasksSnapshot(
            vaultId: context.vault.id(), writtenAt: context.now, days: [], lists: [:], tasks: [:]
        )
        // With Tasks off the file holds no list: the widget draws module-off.
        guard context.device.features.tasks else { return file }
        let core = try context.vault.tasks(store: context.secureStore)
        let all = try core.all()
        let table = TaskTable(
            tasks: all,
            projects: try core.projects(includeArchived: true),
            showContent: context.device.showContent
        )
        var referenced: Set<String> = []
        func list(_ tab: TasksTab, now: Date) throws -> TasksSnapshot.List {
            let result = try core.view(query: TaskViewQuery(
                tab: tab.rawValue,
                projectId: nil,
                filtersJson: nil,
                sortJson: nil,
                now: TaskDates.localInstant(now),
                weekStartsOn: Self.weekStartsOn
            ))
            let list = table.list(result, tab: tab, today: TaskDates.key(now))
            referenced.formUnion(list.rows)
            referenced.formUnion(list.done)
            return list
        }
        let calendar = Calendar.current
        let midnight = calendar.startOfDay(for: context.now)
        for offset in 0 ..< TasksSnapshot.dayCount {
            let day = offset == 0
                ? context.now
                : calendar.date(byAdding: .day, value: offset, to: midnight) ?? midnight
            var lists: [String: TasksSnapshot.List] = [:]
            for key in TaskListKey.allCases where key.isDaily {
                lists[key.rawValue] = try list(TasksTab(key), now: day)
            }
            file.days.append(TasksSnapshot.Day(date: TaskDates.key(day), lists: lists))
        }
        file.lists[TaskListKey.all.rawValue] = try list(.all, now: context.now)
        for id in referenced {
            file.tasks[id] = table.row(id)
        }
        return file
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
