import Foundation

// #4923. The Tasks widgets' own copy, and the gallery's sample page, which
// holds no vault text.

enum TasksWidgetCopy {
    static let tasksName = "Tasks"
    static let tasksDescription = "Your open tasks for Today, Tomorrow, the next 7 days or all."
    static let progressName = "Task Progress"
    static let progressDescription = "How much of today is done."
    static let newTask = "New Task"

    static func openCount(_ count: Int) -> String {
        count == 1 ? "1 open task" : "\(count) open tasks"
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
