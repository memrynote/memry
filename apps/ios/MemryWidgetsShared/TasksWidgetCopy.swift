import Foundation

// #4923. The Tasks widgets' own copy, and the gallery's sample page, which
// holds no vault text.

enum TasksWidgetCopy {
    static let tasksName = "Tasks"
    static let tasksDescription = "Your open tasks for Today, Tomorrow, the next 7 days, all, a project or a filter."
    static let progressName = "Task Progress"
    static let progressDescription = "How much of today is done."
    static let newTask = "New Task"
    static let projectsSection = "Projects"
    static let filtersSection = "Filters"
    /// A project's or a filter's name with the content switch off.
    static let projectFallback = "Project"
    static let filterFallback = "Filter"
    /// Desktop's project widget copy (`project-widget.tsx`).
    static let projectGone = "This project is no longer available"
    static let filterGone = "This filter is no longer available"

    static func openCount(_ count: Int) -> String {
        count == 1 ? "1 open task" : "\(count) open tasks"
    }

    /// A row's checkbox: what a tap does to the task.
    static func toggle(_ title: String, done: Bool) -> String {
        let verb = done ? "Reopen" : "Complete"
        return title.isEmpty ? verb : "\(verb) \(title)"
    }

    static func inline(_ list: String, open: Int) -> String {
        "\(list): \(openCount(open))"
    }
}

extension TasksPage {
    /// The gallery's preview and the placeholder.
    static func sample(_ key: TaskListKey, today: String = TaskDates.key(.now)) -> TasksPage {
        let titles = ["Plan the week", "Call the bank", "Review the draft", "Water the plants", "Book flights"]
        var tasks: [String: TasksSnapshot.Row] = [:]
        for (index, title) in titles.enumerated() {
            tasks["sample-\(index)"] = TasksSnapshot.Row(
                title: title, priority: 4 - index, dueDate: today, dueTime: index == 1 ? "14:30" : nil,
                isDone: false, isRepeating: false, hasOpenSubtasks: false, projectId: "sample", projectColor: nil,
                path: nil
            )
        }
        let list = TasksSnapshot.List(
            rows: titles.indices.map { "sample-\($0)" }, overdue: 0, openCount: titles.count,
            done: [], doneCount: 2, total: titles.count + 2
        )
        return TasksPage(key: key, today: today, list: list, tasks: tasks, vaultId: "sample", showContent: true)
    }
}
