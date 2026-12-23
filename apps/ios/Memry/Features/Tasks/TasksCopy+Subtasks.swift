import Foundation

// TP046. The subtask surfaces' strings, mirroring desktop's English
// `packages/i18n/src/locales/en/tasks.json` (`drawer.*`, `toasts.subtasks.*`,
// `phaseI.toasts.*` and the `phaseF.componentsTasksDialogs*` dialogs).
// Every name carries a `subtask`/`parentPicker` stem so no other block's
// extension of ``TasksCopy`` collides with it.

extension TasksCopy {
    // MARK: Section (`drawer.*`)

    static let subtasksTitle = String(localized: "Sub-issues")
    static let subtaskAdd = String(localized: "Add sub-issue")
    static let subtaskAddPlaceholder = String(localized: "Add sub-issue…")
    static let subtasksEmpty = String(localized: "No sub-issues yet")
    static let subtaskBulkMenu = String(localized: "Subtask actions")

    static func subtaskCount(done: Int, total: Int) -> String { String(localized: "\(done) of \(total)") }

    static func subtaskCountLabel(done: Int, total: Int) -> String {
        String(localized: "\(done) of \(total) subtasks complete")
    }

    static func subtaskRowLabel(_ title: String, isDone: Bool) -> String {
        isDone
            ? String(localized: "Subtask: \(title), completed")
            : String(localized: "Subtask: \(title)")
    }

    // MARK: Row actions

    static let subtaskOpen = String(localized: "Open", comment: "Menu action: open the subtask")
    static let subtaskPromote = String(localized: "Promote to task")
    static let subtaskMoveUp = String(localized: "Move up")
    static let subtaskMoveDown = String(localized: "Move down")
    static let subtaskDelete = String(localized: "Delete")
    static let subtaskComplete = String(localized: "Complete", comment: "Menu action: mark the subtask complete")
    static let subtaskReopen = String(localized: "Mark incomplete")

    // MARK: Bulk menu (`subtask-bulk-utils.ts`)

    static let subtaskCompleteAll = String(localized: "Complete all")
    static let subtaskMarkAllIncomplete = String(localized: "Mark all incomplete")
    static let subtaskSetDueForAll = String(localized: "Set due date for all subtasks")
    static let subtaskSetPriorityForAll = String(localized: "Set priority for all subtasks")
    static let subtaskDeleteAllAction = String(localized: "Delete all subtasks")
    static let subtaskDeleteAllTitle = String(localized: "Delete all subtasks?")
    static let subtaskDeleteAllConfirm = String(localized: "Delete All")
    static let subtaskCancel = String(localized: "Cancel")
    static let subtaskApply = String(localized: "Apply")

    static func subtaskDeleteAllMessage(count: Int, title: String) -> String {
        String(localized: "This will delete \(subtaskNoun(count)) from “\(title)”.")
    }

    static func subtaskSetPriorityMessage(count: Int, title: String) -> String {
        String(localized: "Set priority for \(subtaskNoun(count)) in “\(title)”")
    }

    static func subtaskAlsoApplyToCompleted(_ count: Int) -> String {
        String(localized: "Also apply to completed subtasks (\(count))")
    }

    // MARK: Complete-parent dialog

    static let subtaskCompleteParentTitle = String(localized: "Complete task with incomplete subtasks?")
    static let subtaskCompleteParentAll = String(localized: "Complete all (parent + subtasks)")
    static let subtaskCompleteParentOnly = String(localized: "Complete parent only, keep subtasks incomplete")
    static let subtaskWhatToDo = String(localized: "What would you like to do?")

    static func subtaskCompleteParentMessage(title: String, open: [String]) -> String {
        var lines = [
            open.count == 1
                ? String(localized: "“\(title)” has 1 incomplete subtask:")
                : String(localized: "“\(title)” has \(open.count) incomplete subtasks:")
        ]
        lines += open.prefix(5).map { "• \($0)" }
        if open.count > 5 { lines.append(String(localized: "…and \(open.count - 5) more")) }
        lines.append(subtaskWhatToDo)
        return lines.joined(separator: "\n")
    }

    // MARK: All-subtasks-complete dialog

    static let subtaskAllCompleteTitle = String(localized: "All subtasks complete!")
    static let subtaskKeepParentOpen = String(localized: "Keep task open")
    static let subtaskCompleteParentNow = String(localized: "Complete task")

    static func subtaskAllDoneMessage(title: String, count: Int) -> String {
        String(
            localized: """
            “\(title)” has all \(subtaskNoun(count)) done. \
            Would you like to mark the parent task as complete too?
            """
        )
    }

    // MARK: Delete-parent dialog

    static let subtaskDeleteParentTitle = String(localized: "Delete task with subtasks?")
    static let subtaskDeleteParentAll = String(localized: "Delete task and all subtasks")
    static let subtaskDeleteParentKeep = String(localized: "Delete task, keep subtasks as standalone tasks")

    static func subtaskDeleteParentMessage(title: String, count: Int) -> String {
        String(localized: "“\(title)” has \(subtaskNoun(count)). \(subtaskWhatToDo)")
    }

    // MARK: Duplicate dialog

    static let subtaskDuplicateTitle = String(localized: "Duplicate task")
    static let subtaskDuplicateTaskOnly = String(localized: "Duplicate task")

    static func subtaskDuplicateMessage(title: String) -> String {
        String(localized: "Create a copy of “\(title)”")
    }

    static func subtaskDuplicateWithItems(_ count: Int) -> String {
        count == 1 ? String(localized: "Duplicate (1 item)") : String(localized: "Duplicate (\(count) items)")
    }

    // MARK: Parent picker

    static let parentPickerTitle = String(localized: "Move under")
    static let parentPickerSearch = String(localized: "Search tasks...")
    static let parentPickerSameProject = String(localized: "Same Project")
    static let parentPickerOtherProjects = String(localized: "Other Projects")

    static func parentPickerSameProjectHeader(_ name: String?) -> String {
        name.map { String(localized: "Same Project (\($0))") } ?? parentPickerSameProject
    }

    static func parentPickerMessage(_ title: String) -> String {
        String(localized: "Select a task to make \"\(title)\" a subtask of.")
    }

    // MARK: Toasts (`toasts.subtasks.*`, `phaseI.toasts.*`)

    static let subtaskAdded = String(localized: "Subtask added")
    static let subtaskDeleted = String(localized: "Subtask deleted")
    static let subtaskParentKeptOpen = String(localized: "Task kept open")
    static let subtaskParentAndSubtasksCompleted = String(localized: "Task and subtasks completed")
    static let subtaskParentDeletedKeepSubtasks = String(localized: "Task deleted, subtasks converted to tasks")
    static let subtaskParentDeletedWithSubtasks = String(localized: "Task and subtasks deleted")

    static func subtaskPromoted(_ title: String) -> String {
        String(localized: "\"\(title)\" promoted to task")
    }

    static func subtaskMovedUnder(_ title: String) -> String {
        String(localized: "Moved under \"\(title)\"")
    }

    static func subtasksCompleted(_ count: Int) -> String {
        count == 1
            ? String(localized: "1 subtask completed")
            : String(localized: "\(count) subtasks completed")
    }

    static func subtasksMarkedIncomplete(_ count: Int) -> String {
        count == 1
            ? String(localized: "1 subtask marked incomplete")
            : String(localized: "\(count) subtasks marked incomplete")
    }

    static func subtasksDueSet(_ count: Int) -> String {
        count == 1
            ? String(localized: "Due date set for 1 subtask")
            : String(localized: "Due date set for \(count) subtasks")
    }

    static func subtasksDueCleared(_ count: Int) -> String {
        count == 1
            ? String(localized: "Due date cleared for 1 subtask")
            : String(localized: "Due date cleared for \(count) subtasks")
    }

    static func subtasksPrioritySet(_ count: Int) -> String {
        count == 1
            ? String(localized: "Priority set for 1 subtask")
            : String(localized: "Priority set for \(count) subtasks")
    }

    static func subtasksDeleted(_ count: Int) -> String {
        count == 1
            ? String(localized: "1 subtask deleted")
            : String(localized: "\(count) subtasks deleted")
    }

    private static func subtaskNoun(_ count: Int) -> String {
        count == 1
            ? String(localized: "1 subtask")
            : String(localized: "\(count) subtasks")
    }
}
