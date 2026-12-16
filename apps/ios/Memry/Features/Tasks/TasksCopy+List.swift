import Foundation

// TP040 / TP050. The task list's strings, mirroring desktop's English
// `packages/i18n/src/locales/en/tasks.json` (`page.*`, `filters.*`,
// `phaseF.componentsTasks*EmptyState.*`, `toasts.drag.*`).

extension TasksCopy {
    // MARK: Toolbar

    static let filter = String(localized: "Filter")
    static let projects = String(localized: "Projects")
    static let settings = String(localized: "Settings")
    static let more = String(localized: "More")
    static let select = String(localized: "Select")
    static let done = String(localized: "Done", comment: "Button: leave selection mode")
    static func activeFilters(_ count: Int) -> String { String(localized: "\(count) active filters") }
    static let dismissError = String(localized: "Dismiss")
    static let moveUp = String(localized: "Move up")
    static let moveDown = String(localized: "Move down")

    static func tabAccessibility(_ tab: TasksTab, count: UInt32) -> String {
        String(localized: "\(tabTitle(tab)), \(count)")
    }

    // MARK: Project scope (`page.projectScope.*`)

    static let projectScope = String(localized: "Project")
    static let starredFilters = String(localized: "Starred filters")
    static let noProjects = String(localized: "No projects yet")

    static func editProject(_ name: String) -> String { String(localized: "Edit \(name)") }

    // MARK: Groups

    static func groupAccessibility(_ label: String, count: Int, collapsed: Bool) -> String {
        switch (count == 1, collapsed) {
        case (true, true): String(localized: "\(label), \(count) task, collapsed")
        case (true, false): String(localized: "\(label), \(count) task, expanded")
        case (false, true): String(localized: "\(label), \(count) tasks, collapsed")
        case (false, false): String(localized: "\(label), \(count) tasks, expanded")
        }
    }

    static let expandHint = String(localized: "Shows or hides the tasks in this group")
    static let dropHint = String(localized: "Drop tasks here to reschedule them")

    // MARK: Today progress

    static let complete = String(
        localized: "progress.complete", defaultValue: "Complete",
        comment: "Adjective after a percentage: today's progress, as in 60% complete"
    )

    // MARK: Empty states (`phaseF.componentsTasks*EmptyState.*`)

    static let allEmptyDescription = String(localized: "Create your first task to get started")
    static let addTaskButton = String(localized: "Add Task")
    static let todayEmptyDescription = String(localized: "You have nothing scheduled. Enjoy the clarity.")
    static let addTaskForToday = String(localized: "Add task for today")
    static let addTaskForTomorrow = String(localized: "Add task for tomorrow")
    static let next7EmptyDescription =
        String(localized: "Tasks due in the next 7 days will appear here. Plan your week by adding some tasks.")
    static let addTaskShort = String(localized: "Add task")
    static let projectEmptyDescription = String(localized: "Add a task to get started")

    static func projectEmptyTitle(_ name: String) -> String { String(localized: "No tasks in \(name)") }

    // MARK: Filter empty state (`filters.empty*`)

    static let filtersEmptyTitle = String(localized: "No tasks match your filters")
    static let filtersEmptyHelp = String(
        localized: "Try adjusting your filters or",
        comment: "Empty filtered task list: sentence the 'Clear all filters' button below it completes"
    )
    static let clearAllFilters = String(localized: "Clear all filters")

    // MARK: Drag (`toasts.drag.*`)

    static func rescheduled(count: Int, target: String) -> String {
        count == 1
            ? String(localized: "Rescheduled to \(target)")
            : String(localized: "\(count) tasks rescheduled to \(target)")
    }

    /// `dueBucketToDate` labels.
    static func dueBucketLabel(_ bucket: String) -> String {
        switch bucket {
        case "today": String(localized: "Today")
        case "tomorrow": String(localized: "Tomorrow")
        case "upcoming": String(localized: "This Week")
        case "later": String(localized: "Later")
        default: String(localized: "No Due Date")
        }
    }
}
