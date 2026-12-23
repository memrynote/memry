import Foundation

// TP049. The kanban board's strings, from desktop's `tasks.json`
// (`kanban.*`, `toasts.drag.*`, `filters.groupByFields.*`,
// `phaseF.componentsTasksKanbanKanbanColumn.*`).

extension TasksCopy {
    // MARK: Board

    static let kanbanBoard = String(localized: "Kanban board")
    static let kanbanGroupBy = String(localized: "Group by")
    static let kanbanColumnsLabel = String(localized: "Columns")

    static func kanbanModeLabel(_ mode: KanbanColumnMode) -> String {
        switch mode {
        case .canonical, .status: String(localized: "Status")
        case .priority: String(localized: "Priority")
        case .dueDate: String(localized: "Due date")
        case .project: String(localized: "Project")
        }
    }

    // MARK: Column

    static let kanbanTaskTitle = String(localized: "Task title...")
    static let kanbanShowFewer = String(localized: "Show fewer")

    static func kanbanMoreCompleted(_ count: Int) -> String { String(localized: "\(count) more completed") }

    static func kanbanAddTo(_ column: String) -> String { String(localized: "Add task to \(column)") }

    static func kanbanColumnSummary(_ column: String, count: Int) -> String {
        count == 1
            ? String(localized: "\(column) column, 1 task")
            : String(localized: "\(column) column, \(count) tasks")
    }

    static let kanbanEmptyTitle = String(localized: "No tasks")
    static let kanbanEmptySubtitle = String(localized: "Drag tasks here or tap + to add")
    static let kanbanEmptyDoneTitle = String(localized: "No completed tasks")
    static let kanbanEmptyDoneSubtitle = String(localized: "Complete tasks to see them here")
    static let kanbanEmptyScheduleTitle = String(localized: "Nothing scheduled")
    static let kanbanEmptyScheduleSubtitle = String(localized: "Drag tasks here to reschedule")
    static let kanbanDropHere = String(localized: "Drop here")

    // MARK: Card

    static let kanbanMoveTo = String(localized: "Move to")
    static let kanbanComplete = String(localized: "Complete", comment: "Button: mark the task done")
    static let kanbanReopen = String(localized: "Mark as not done")
    static let kanbanOpen = String(localized: "Open task")
    static let kanbanDelete = String(localized: "Delete")
    static let kanbanJustNow = String(localized: "Just now")

    static func kanbanPriority(_ value: Int64) -> String { String(localized: "Priority: \(priorityLabel(value))") }

    static func kanbanMoveAction(_ column: String) -> String { String(localized: "Move to \(column)") }

    static func kanbanLinkedNotes(_ count: Int) -> String {
        count == 1 ? String(localized: "1 linked note") : String(localized: "\(count) linked notes")
    }

    static func kanbanCompletedAgo(_ relative: String) -> String { String(localized: "Completed \(relative)") }

    // MARK: Toasts (`toasts.drag.*`)

    static func kanbanPrioritySet(_ priority: String) -> String { String(localized: "Priority set to \(priority)") }

    static func kanbanRescheduled(_ target: String) -> String { String(localized: "Rescheduled to \(target)") }

    static func kanbanMoved(_ target: String) -> String { String(localized: "Moved to \(target)") }
}
