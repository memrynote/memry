import Foundation

// #4923. The Tasks widgets' own copy, and the gallery's sample page, which
// holds no vault text.

enum TasksWidgetCopy {
    static let tasksName = String(localized: "Tasks")
    static let tasksDescription = String(
        localized: "Your open tasks for Today, Tomorrow, the next 7 days, all, a project or a filter."
    )
    static let progressName = String(localized: "Task Progress")
    static let progressDescription = String(localized: "How much of today is done.")
    static let newTask = String(localized: "New Task")
    static let projectsSection = String(localized: "Projects")
    static let filtersSection = String(localized: "Filters")
    /// A project's or a filter's name with the content switch off.
    static let projectFallback = String(localized: "Project", comment: "Widget title: a project whose name is hidden")
    static let filterFallback = String(
        localized: "widget.filter.title", defaultValue: "Filter",
        comment: "Widget title (noun): a saved filter whose name is hidden"
    )
    /// Desktop's project widget copy (`project-widget.tsx`).
    static let projectGone = String(localized: "This project is no longer available")
    static let filterGone = String(localized: "This filter is no longer available")

    static let openList = String(localized: "Open this list in Memry")

    static func openCount(_ count: Int) -> String {
        count == 1 ? String(localized: "1 open task") : String(localized: "\(count) open tasks")
    }

    /// A row's checkbox: what a tap does to the task.
    static func toggle(_ title: String, done: Bool) -> String {
        if done {
            return title.isEmpty ? String(localized: "Reopen") : String(localized: "Reopen \(title)")
        }
        return title.isEmpty ? String(localized: "Complete") : String(localized: "Complete \(title)")
    }

    static func inline(_ list: String, open: Int) -> String {
        String(localized: "\(list): \(openCount(open))")
    }
}

extension TasksPage {
    /// The gallery's preview and the placeholder.
    static func sample(_ key: TaskListKey, today: String = TaskDates.key(.now)) -> TasksPage {
        let titles = [
            String(localized: "Plan the week"), String(localized: "Call the bank"),
            String(localized: "Review the draft"), String(localized: "Water the plants"),
            String(localized: "Book flights")
        ]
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
