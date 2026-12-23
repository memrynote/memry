import Foundation

// #4923. The task copy the widgets share with the Tasks page, declared here so
// the widget extension, which links no `MemryCore`, compiles it. Each screen's
// own strings stay in its `TasksCopy+*.swift` extension in the app.

enum TasksCopy {
    // MARK: Tabs (`page.tabs.*`)

    static let tabAll = String(localized: "All")
    static let tabToday = String(localized: "Today", comment: "Tasks tab: tasks due today")
    static let tabTomorrow = String(localized: "Tomorrow", comment: "Tasks tab: tasks due tomorrow")
    static let tabNext7 = String(localized: "Next 7 days")

    // MARK: Groups and progress

    static let overdueGroup = String(localized: "Overdue")
    /// A done row, as VoiceOver reads it.
    static let doneGroup = String(
        localized: "task.status.done", defaultValue: "Done", comment: "Task status: the task is completed"
    )
    /// The Done section's header (`completedAt` group label on desktop).
    static let completedGroup = String(localized: "Completed")

    static func todayProgress(done: Int, total: Int) -> String {
        String(localized: "\(done) of \(total) done today")
    }

    static let allCaughtUp = String(localized: "All caught up for today")

    // MARK: Empty states (`phaseF.componentsTasks*EmptyState.*`)

    static let allEmptyTitle = String(localized: "No tasks yet")
    static let todayEmptyTitle = String(localized: "All caught up for today")
    static let tomorrowEmptyTitle = String(localized: "No tasks scheduled")
    static let next7EmptyTitle = String(localized: "No upcoming tasks")

    // MARK: Row

    static let rowToday = String(localized: "Today", comment: "Task due date: due today")
    static let rowTomorrow = String(localized: "Tomorrow", comment: "Task due date: due tomorrow")
    static let dueYesterday = String(localized: "Yesterday")
    static let pathSeparator = " › "

    static func rowDue(_ label: TaskDueLabel) -> String {
        label.tone == .overdue
            ? String(localized: "Overdue, due \(label.text)")
            : String(localized: "Due \(label.text)")
    }
}
