import Foundation
import MemryCore

// #4923. The rules the task list lays the core's page answer out with, as
// functions of the answer and the task table, so the Tasks page and the Tasks
// widget's exporter draw the same rows, overdue header, progress and path.
// The core decides membership, order and grouping; these only read its answer.

enum TaskListRules {
    /// Today, Tomorrow and Next 7: the core lists each dated task on its own.
    static func isDateWindow(_ tab: TasksTab) -> Bool {
        [.today, .tomorrow, .next7].contains(tab)
    }

    /// The core's ids that get a row of their own: all of them on a date
    /// window, else the top-level ones (their subtasks ride under them).
    static func rowIds(_ ids: [String], tab: TasksTab, items: [String: TaskItem]) -> [String] {
        isDateWindow(tab) ? ids : ids.filter { items[$0]?.parentId == nil }
    }

    /// How many leading rows sit under the Overdue header: on Today and
    /// Next 7 only, the rows whose due label is overdue on `today`.
    static func leadingOverdue(_ ids: [String], tab: TasksTab, items: [String: TaskItem], today: String) -> Int {
        guard tab == .today || tab == .next7 else { return 0 }
        return ids.prefix { id in
            guard let task = items[id], let due = task.dueDate else { return false }
            return TaskDueLabel.make(date: due, time: task.dueTime, today: today, isDone: task.isDone)?.tone == .overdue
        }.count
    }

    /// Open and done rows of an answer, as the list counts them.
    static func rowCounts(
        _ result: TaskViewResult, tab: TasksTab, items: [String: TaskItem]
    ) -> (open: Int, done: Int) {
        (rowIds(result.taskIds, tab: tab, items: items).count, rowIds(result.doneIds, tab: tab, items: items).count)
    }

    /// Today's progress: completed today against everything on Today; nil on
    /// another tab or an empty Today.
    static func todayProgress(
        _ result: TaskViewResult, tab: TasksTab, items: [String: TaskItem]
    ) -> (done: Int, total: Int)? {
        guard tab == .today else { return nil }
        let counts = rowCounts(result, tab: tab, items: items)
        let total = counts.open + counts.done
        return total > 0 ? (counts.done, total) : nil
    }

    /// A subtask's path on a date window, top-down: the project, then its
    /// ancestors, folded to project, "…", direct parent past two ancestors
    /// (desktop `foldTaskPath`). `nil` for a top-level task.
    static func path(_ task: TaskItem, items: [String: TaskItem], projectName: String?) -> [String]? {
        var titles: [String] = []
        var seen: Set<String> = [task.id]
        var parentId = task.parentId
        while let id = parentId, seen.insert(id).inserted {
            titles.insert(items[id]?.title ?? "", at: 0)
            parentId = items[id]?.parentId
        }
        guard !titles.isEmpty else { return nil }
        let project = projectName ?? ""
        return titles.count > 2 ? [project, "…", titles[titles.count - 1]] : [project] + titles
    }

    /// The live subtasks of `parentId`, in the table's order.
    static func subtasks(of parentId: String, in tasks: [TaskItem]) -> [TaskItem] {
        tasks.filter { $0.parentId == parentId && $0.archivedAt == nil }
    }
}
