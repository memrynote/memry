import Foundation

// TP041. The task row's strings: its swipe actions, its context menu (desktop's
// Move menu, `phaseF.componentsTasksDragDropMoveMenu.*`, plus duplicate, parent
// and archive) and its VoiceOver summary. Mirrors
// `packages/i18n/src/locales/en/tasks.json`.

extension TasksCopy {
    // MARK: Actions

    static let rowComplete = String(localized: "Complete", comment: "Swipe action: mark the task complete")
    static let rowReopen = String(localized: "Mark incomplete")
    static let rowDelete = String(localized: "Delete")
    static let rowRescheduleTomorrow = String(localized: "Reschedule to tomorrow")

    // MARK: Path (`subtaskTree.openPath`)

    static func rowOpenPath(_ path: String) -> String {
        String(localized: "Open \(path)", comment: "Button: open the task at this path")
    }

    // MARK: Move menu (`componentsTasksDragDropMoveMenu`)

    static let rowReschedule = String(localized: "Reschedule")
    static let rowNextWeek = String(localized: "Next week")
    static let rowRemoveDate = String(localized: "Remove date")
    static let rowMoveToProject = String(localized: "Move to project")
    /// `moveTo` (tasks.json).
    static let rowMoveTo = String(localized: "Move to")
    static let rowChangeStatus = String(localized: "Change status")
    static let rowCurrent = String(localized: "Current", comment: "Menu marker: the task's current value")

    // MARK: More actions

    static let rowDuplicate = String(localized: "Duplicate", comment: "Menu item: duplicate the task")
    static let rowArchive = String(localized: "Archive", comment: "Menu item: archive the task")
    static let rowUnarchive = String(localized: "Unarchive")

    // MARK: Duplicate dialog (`componentsTasksDialogsDuplicateWithSubtasksDialog`)

    static let rowDuplicateTitle = String(localized: "Duplicate task")
    static let rowDuplicateTaskOnly = String(localized: "Duplicate task")
    static let rowCancel = String(localized: "Cancel")

    static func rowDuplicateMessage(_ title: String) -> String { String(localized: "Create a copy of “\(title)”") }

    static func rowDuplicateWithItems(_ count: Int) -> String {
        count == 1 ? String(localized: "Duplicate (1 item)") : String(localized: "Duplicate (\(count) items)")
    }

    // MARK: Toasts (`toasts.drag.*`, `toasts.bulk.*`)

    static func rowRescheduledTo(_ target: String) -> String { String(localized: "Rescheduled to \(target)") }
    static let rowDueDateRemoved = String(localized: "Due date removed from 1 task")
    static func rowMovedTo(_ target: String) -> String { String(localized: "Moved to \(target)") }
    static let rowRestored = String(localized: "Tasks restored from archive")

    // MARK: Row content

    /// `task-row.tsx` shows "Done" where a completed task's date would be.
    static let rowDone = String(localized: "Done", comment: "Row label in place of the date: the task is completed")

    static func rowMoreTags(_ count: Int) -> String { "+\(count)" }

    static func rowLinkedNotes(_ count: Int) -> String {
        count == 1 ? String(localized: "Linked note") : String(localized: "\(count) linked notes")
    }

    // MARK: VoiceOver summary

    static let rowCompletedSuffix = String(localized: "completed", comment: "VoiceOver: the task is completed")
    static let rowRepeats = String(localized: "Repeats", comment: "VoiceOver: the task repeats")

    static func rowSubtasks(done: Int, total: Int) -> String {
        String(localized: "\(done) of \(total) subtasks done")
    }

    static func rowProject(_ name: String) -> String { String(localized: "Project: \(name)") }
    static func tagLabel(_ tag: String) -> String { String(localized: "Tag \(tag)") }
    /// `formatDueDate`'s "Yesterday".
    static func rowPriority(_ value: Int64) -> String { String(localized: "Priority: \(priorityLabel(value))") }
    static func rowTags(_ tags: [String]) -> String { String(localized: "Tags: \(tags.joined(separator: ", "))") }

}
