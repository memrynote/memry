import Foundation

// TP054 / TP056. The words the note screen and vault search say about tasks,
// after desktop's `notes.json` (`linkedTasks.*`, the task block renderer, the
// checklist context menu) and `common.json`'s search groups.

extension TasksCopy {
    // MARK: Task block (`componentsNoteContentAreaTaskBlockTaskBlockRenderer`)

    static let openInTasks = String(localized: "Open in Tasks")
    static let completeTask = String(localized: "Complete task")
    static let reopenTask = String(localized: "Reopen task")
    static let taskDone = String(
        localized: "task.state.done", defaultValue: "Done", comment: "State (adjective): the task is completed"
    )
    static let taskNotDone = String(localized: "Not done")
    /// A task line whose task this vault does not hold (not pulled yet, or
    /// deleted on another device). Desktop hands such a row no controls.
    static let taskNotHere = String(localized: "This task is not on this \(ThisDevice.noun)")

    static func blockPriority(_ value: Int64) -> String {
        String(localized: "Priority: \(priorityLabel(value))")
    }

    static func blockProject(_ name: String) -> String { String(localized: "Project: \(name)") }

    static func blockDue(_ label: String) -> String {
        String(localized: "Due \(label)", comment: "Task detail: when the task is due, e.g. Due Jan 14")
    }

    // MARK: Checklist → task (desktop's checklist context menu)

    static let convertToTask = String(localized: "Convert to task")
    static let cancelChecklistItem = String(localized: "Cancel item")
    static let restoreChecklistItem = String(localized: "Restore item")
    static let checklistCanceled = String(localized: "Canceled", comment: "State: the checklist item is canceled")
    static let restoreChecklistHint = String(localized: "Restores this item")
    static let moveToJournalDay = String(localized: "Move to journal day\u{2026}")
    static let indentLine = String(localized: "Indent", comment: "Menu item (verb): indent the line")
    static let outdentLine = String(localized: "Outdent", comment: "Menu item (verb): outdent the line")
    static let convertRefusedTitle = String(localized: "This line cannot become a task")
    static let convertRefusedGuidance =
        String(localized: "Only a checklist item with text, not already linked to a task, can be converted.")
    static let taskActionFailedTitle = String(localized: "The task was not changed")
    static let dismiss = String(localized: "OK")

    // MARK: Linked tasks (`linkedTasks.*`)

    static let linkedTasksTitle = String(localized: "Linked Tasks")
    static let writtenInThisNote = String(localized: "Written in this note")
    static let mentionsThisNote = String(localized: "Mentions this note")

    static func linkedTaskSubtitle(fromThisNote: Bool, due: String?) -> String {
        guard let due else { return fromThisNote ? writtenInThisNote : mentionsThisNote }
        return fromThisNote
            ? String(localized: "Written in this note · due \(due)")
            : String(localized: "Mentions this note · due \(due)")
    }

    static func linkedTaskLabel(title: String, isDone: Bool, subtitle: String) -> String {
        String(localized: "\(title), \(isDone ? taskDone : taskNotDone), \(subtitle)")
    }

    // MARK: Search (`common.json` `groupTasks`)

    static let searchTasksSection = String(localized: "Tasks")
    static let searchNotesSection = String(localized: "Notes")
    static let untitledTask = String(localized: "Untitled task")
}
