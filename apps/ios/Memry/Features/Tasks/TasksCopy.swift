import Foundation

// TP033. The strings the task screens share, mirroring desktop's English
// `packages/i18n/src/locales/en/tasks.json` (and `common.json` for recurrence).
//
// **Literals, not a catalogue** (§5 of the plan; spec-defect 98): every iOS
// screen keeps its copy in a `*Copy` value so a test can assert which sentence
// a state produced. A feature screen adds its own strings in an extension of
// ``TasksCopy`` in its own file, so no two screens edit this one.

extension TasksCopy {
    // MARK: Tabs (`page.tabs.*`)

    static let tabsLabel = String(localized: "Task views")
    static let tabArchived = String(localized: "Archived")

    static func tabTitle(_ tab: TasksTab) -> String {
        switch tab {
        case .all: tabAll
        case .today: tabToday
        case .tomorrow: tabTomorrow
        case .next7: tabNext7
        case .archived: tabArchived
        }
    }

    // MARK: Page chrome

    static let title = String(localized: "Tasks")
    static let viewModeLabel = String(localized: "View mode")
    static let listView = String(localized: "List view")
    static let kanbanView = String(localized: "Kanban view")
    static let allProjects = String(localized: "All projects")
    static let searchProjects = String(localized: "Search projects…")
    static let addTask = String(localized: "Add task")
    static let loading = String(localized: "Loading…")

    // MARK: Priorities (`task.priorityLabels.*`)

    static func priorityLabel(_ value: Int64) -> String {
        switch value {
        case 4: String(localized: "Urgent")
        case 3: String(localized: "High")
        case 2: String(localized: "Medium")
        case 1: String(localized: "Low")
        default: String(localized: "No Priority")
        }
    }

    // MARK: Status types

    static func statusTypeLabel(_ type: String?) -> String {
        switch type {
        case "done": String(localized: "task.status.done", defaultValue: "Done", comment: "Task status type: finished")
        case "in_progress": String(localized: "In Progress")
        default: String(localized: "To Do")
        }
    }

    // MARK: Group label keys (`filtering/grouping.ts`)

    /// The label for a group key the core returns. User-data groups carry a
    /// name instead and never reach this.
    static func groupLabel(_ key: String) -> String {
        groupLabels[key] ?? key
    }

    private static let groupLabels: [String: String] = [
        "dueDate.overdue": String(localized: "Overdue"),
        "dueDate.today": String(localized: "Today"),
        "dueDate.tomorrow": String(localized: "Tomorrow"),
        "dueDate.upcoming": String(localized: "This Week"),
        "dueDate.later": String(localized: "Later"),
        "dueDate.noDueDate": String(localized: "No Due Date"),
        "priority.urgent": String(localized: "Urgent"),
        "priority.high": String(localized: "High"),
        "priority.medium": String(localized: "Medium"),
        "priority.low": String(localized: "Low"),
        "priority.none": String(localized: "No Priority"),
        "project.none": String(localized: "No Project"),
        "createdAt.today": String(localized: "Today"),
        "createdAt.yesterday": String(localized: "Yesterday"),
        "createdAt.thisWeek": String(localized: "This Week"),
        "createdAt.earlier": String(localized: "Earlier"),
        "status.todo": String(localized: "To Do"),
        "status.in_progress": String(localized: "In Progress"),
        "status.done": String(
            localized: "task.status.done", defaultValue: "Done", comment: "Task status type: finished"
        ),
        "status.uncategorized": String(localized: "Uncategorized"),
        "folder.vaultRoot": String(localized: "Vault root"),
        "note.none": String(localized: "No note")
    ]

    // MARK: Toasts (`toasts.*`)

    static let undo = String(localized: "Undo")
    static let completed = String(localized: "Task completed!")
    static let seriesComplete = String(localized: "Series complete!")
    static let deleted = String(localized: "Task deleted")
    static let archived = String(localized: "Task archived")
    static let created = String(localized: "Task created")
    static let updated = String(localized: "Task updated")

    static func nextOccurrence(_ date: String) -> String { String(localized: "Next occurrence: \(date)") }

    static func bulkCompleted(_ count: Int) -> String {
        count == 1 ? String(localized: "1 task completed") : String(localized: "\(count) tasks completed")
    }

    // MARK: Sync

    static let syncing = String(localized: "Syncing…")
}
