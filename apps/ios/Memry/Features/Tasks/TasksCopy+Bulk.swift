import Foundation

// TP047 / TP051 copy, mirroring desktop's English `tasks.json`
// (`toasts.bulk.*`, `toasts.alreadyAllComplete`, `toasts.noCompletedSelected`,
// `phaseF.componentsTasksBulkActions*`, `phaseI.toasts.changesUndone`) and
// `common.json` (`toast.undone`, `shortcuts.tasks.*`).

extension TasksCopy {
    // MARK: Plurals

    /// `1 task` / `3 tasks`.
    static func taskCount(_ count: Int) -> String {
        count == 1 ? String(localized: "1 task") : String(localized: "\(count) tasks")
    }

    // MARK: Bar (`componentsTasksBulkActionsBulkActionToolbar`)

    static let bulkActions = String(localized: "Bulk actions")
    static let bulkComplete = String(localized: "Complete")
    static let bulkPriority = String(localized: "Priority")
    static let bulkDueDate = String(localized: "Due Date")
    static let bulkMoveTo = String(localized: "Move to")
    static let bulkStatus = String(localized: "Status")
    static let bulkArchive = String(localized: "Archive")
    static let bulkUnarchive = String(localized: "Unarchive")
    static let bulkDelete = String(localized: "Delete")
    static let cancelSelection = String(localized: "Cancel selection")
    static let selectAll = String(localized: "Select all")
    static let deselectAll = String(localized: "Deselect all")

    static func selectedCount(_ count: Int) -> String { String(localized: "\(count) selected") }

    // MARK: Priority menu

    static let removePriority = String(localized: "Remove priority")

    /// `priorityInline.*`, the word inside "Priority set to high".
    static func priorityInline(_ value: Int64) -> String {
        switch value {
        case 4: String(localized: "urgent", comment: "Priority inside a sentence: Priority set to urgent")
        case 3: String(localized: "high", comment: "Priority inside a sentence: Priority set to high")
        case 2: String(localized: "medium", comment: "Priority inside a sentence: Priority set to medium")
        case 1: String(localized: "low", comment: "Priority inside a sentence: Priority set to low")
        default: String(localized: "no priority", comment: "Priority inside a sentence: Priority set to no priority")
        }
    }

    // MARK: Due date menu (`bulk-action-toolbar.tsx` `dueDateOptions`)

    static let dueToday = String(localized: "Today")
    static let dueTomorrow = String(localized: "Tomorrow")
    static let dueNextWeek = String(localized: "Next week")
    static let dueNextMonth = String(localized: "Next month")
    static let duePickDate = String(localized: "Pick a date...")
    static let dueRemove = String(localized: "Remove due date")

    /// `componentsTasksBulkActionsBulkDueDatePicker.setDueDateFor`.
    static func setDueDateFor(_ count: Int) -> String { String(localized: "Set due date for \(taskCount(count))") }

    // MARK: Delete dialog (`componentsTasksBulkActionsBulkDeleteDialog`)

    static func deleteTitle(_ count: Int) -> String { String(localized: "Delete \(taskCount(count))?") }
    static func deleteConfirm(_ count: Int) -> String { String(localized: "Delete \(taskCount(count))") }
    static let deleteCancel = String(localized: "Cancel")
    static let deleteUndoHint = String(localized: "This action can be undone for a short time after deletion.")

    /// "You're about to delete 7 tasks:", up to five titles, "... and 2 more
    /// tasks", then the undo hint.
    static func deleteMessage(titles: [String], total: Int) -> String {
        let visible = titles.prefix(5).map { "• \($0)" }
        var lines = [String(localized: "You're about to delete \(taskCount(total)):")] + visible
        let remaining = total - visible.count
        if remaining > 0 {
            lines.append(
                remaining == 1
                    ? String(localized: "... and 1 more task")
                    : String(localized: "... and \(remaining) more tasks")
            )
        }
        lines.append("")
        lines.append(deleteUndoHint)
        return lines.joined(separator: "\n")
    }

    // MARK: Toasts (`toasts.bulk.*`)

    static let alreadyAllComplete = String(localized: "All selected tasks are already complete")
    static let noCompletedSelected = String(localized: "No completed tasks selected")

    static func bulkRestored(_ count: Int) -> String {
        count == 1 ? String(localized: "1 task restored") : String(localized: "\(count) tasks restored")
    }

    static func bulkPrioritySet(_ count: Int, priority: Int64) -> String {
        priority == 0
            ? String(localized: "Priority removed for \(taskCount(count))")
            : String(localized: "Priority set to \(priorityInline(priority)) for \(taskCount(count))")
    }

    static func bulkDueDateSet(_ count: Int) -> String { String(localized: "Due date set for \(taskCount(count))") }
    static func bulkDueDateRemoved(_ count: Int) -> String {
        String(localized: "Due date removed from \(taskCount(count))")
    }
    static func bulkMoved(_ count: Int, project: String) -> String {
        String(localized: "\(taskCount(count)) moved to \(project)")
    }
    static func bulkMovedToStatus(_ count: Int, status: String) -> String {
        String(localized: "\(taskCount(count)) moved to \(status)")
    }
    static func bulkArchived(_ count: Int) -> String { String(localized: "\(taskCount(count)) archived") }
    static func bulkDeleted(_ count: Int) -> String { String(localized: "\(taskCount(count)) deleted") }

    /// `toasts.bulk.unarchived`, pluralised (desktop's string has no plural
    /// form and reads "1 tasks").
    static func bulkUnarchived(_ count: Int) -> String {
        String(localized: "\(taskCount(count)) restored from archive")
    }

    // MARK: Undo (`phaseI.toasts.changesUndone`, common `toast.undone`)

    static let changesUndone = String(localized: "Changes undone")
    static func undone(_ description: String) -> String { String(localized: "Undone: \(description)") }
    static let undoHint = String(localized: "Reverts the last change")

    // MARK: Hardware keyboard (common `shortcuts.tasks.*`)

    static let shortcutSelectAll = String(localized: "Select all visible tasks")
    static let shortcutClearSelection = String(localized: "Clear task selection")
    static let shortcutComplete = String(localized: "Complete selected tasks")
    static let shortcutDelete = String(localized: "Delete selected tasks")
}
