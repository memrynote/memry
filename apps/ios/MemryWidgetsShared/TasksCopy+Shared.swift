import Foundation

// #4923. The task copy the widgets share with the Tasks page, declared here so
// the widget extension, which links no `MemryCore`, compiles it. Each screen's
// own strings stay in its `TasksCopy+*.swift` extension in the app.

enum TasksCopy {
    // MARK: Tabs (`page.tabs.*`)

    static let tabAll = "All"
    static let tabToday = "Today"
    static let tabTomorrow = "Tomorrow"
    static let tabNext7 = "Next 7 days"

    // MARK: Groups and progress

    static let overdueGroup = "Overdue"
    /// A done row, as VoiceOver reads it.
    static let doneGroup = "Done"
    /// The Done section's header (`completedAt` group label on desktop).
    static let completedGroup = "Completed"

    static func todayProgress(done: Int, total: Int) -> String {
        "\(done) of \(total) done today"
    }

    static let allCaughtUp = "All caught up for today"

    // MARK: Empty states (`phaseF.componentsTasks*EmptyState.*`)

    static let allEmptyTitle = "No tasks yet"
    static let todayEmptyTitle = "All caught up for today"
    static let tomorrowEmptyTitle = "No tasks scheduled"
    static let next7EmptyTitle = "No upcoming tasks"

    // MARK: Row

    static let rowToday = "Today"
    static let rowTomorrow = "Tomorrow"
    static let dueYesterday = "Yesterday"
    static let pathSeparator = " › "

    static func rowDue(_ label: TaskDueLabel) -> String {
        label.tone == .overdue ? "Overdue, due \(label.text)" : "Due \(label.text)"
    }
}
