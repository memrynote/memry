import Foundation

// TP042. Quick add and the Add Task sheet, mirroring desktop's English
// `tasks.json` (`quickAdd.*`, `task.*`, `phaseF.componentsTasksQuickAdd*`) and
// `common.json` (`button.*`, `capture.*`).

extension TasksCopy {
    // MARK: Quick add (`quickAdd.*`)

    static let quickAddLabel = String(localized: "Quick add task")
    static let quickAddPlaceholder = String(
        localized: "Add a task…  @tomorrow  !high  +project  #tag",
        comment: "Quick add placeholder. Keep @tomorrow, !high, +project and #tag in English: the parser reads them."
    )
    /// At accessibility text sizes the token hints would fill the screen; the
    /// help sheet still lists them.
    static let quickAddPlaceholderShort = String(localized: "Add a task…")
    static let quickAddSubmit = String(localized: "Add task")
    static let quickAddOpenDetail = String(localized: "Open in Add Task")
    static let quickAddAccept = String(localized: "Accept suggestion")
    static let quickAddSuggestions = String(localized: "Suggestions")
    static let quickAddNoProject = String(localized: "Create a project first to add tasks.")

    static func quickAddAcceptSuggestion(_ completion: String) -> String {
        String(localized: "Complete to \(completion)", comment: "Accessibility: complete the typed text to it")
    }

    static func quickAddResolvedDate(_ display: String) -> String {
        String(localized: "Due \(display)", comment: "The due date quick add resolved, e.g. 'Due Tomorrow'")
    }

    static func quickAddProjectTarget(_ name: String) -> String { String(localized: "Adds to \(name)") }

    static func quickAddPickProject(_ name: String) -> String { String(localized: "Project \(name)") }

    static func quickAddPickTag(_ tag: String) -> String { String(localized: "Tag \(tag)") }

    static func quickAddPickNote(_ title: String) -> String { String(localized: "Link note \(title)") }

    // MARK: Help (`phaseF.componentsTasksQuickAddQuickAddHelp.*`)

    static let quickAddHelp = String(localized: "Quick add shortcuts help")
    static let quickAddHelpTitle = String(localized: "Quick Add Shortcuts")
    static let quickAddHelpExample = String(
        localized: "Example: \"Buy milk @tomorrow 5pm !high +personal #errand\"",
        comment: "Keep the @tomorrow 5pm, !high, +personal and #errand tokens in English: the parser reads them."
    )

    /// The syntax the core parses (D1: English, `@` before a date). The
    /// syntax column stays English; only the meanings are localized.
    static let quickAddHelpRows: [(syntax: String, meaning: String)] = [
        ("@today", String(localized: "Due today")),
        ("@tomorrow 3pm", String(localized: "Due tomorrow at 3 PM")),
        ("@next monday", String(localized: "Due next Monday")),
        ("@may 17", String(localized: "Due on a date")),
        ("every monday", String(localized: "Repeats every Monday")),
        ("every 2 weeks", String(localized: "Repeats every two weeks")),
        (
            "!high",
            String(
                localized: "High priority (!urgent, !medium, !low)",
                comment: "Keep !urgent, !medium and !low in English: the parser reads them."
            )
        ),
        ("+project", String(localized: "Assign to project")),
        ("#tag", String(localized: "Add a tag")),
        ("[[Note]]", String(localized: "Link a note"))
    ]

    static let quickAddHelpAccept = String(localized: "Tap the suggestion (or press Tab) to finish a date or repeat.")

    // MARK: Add Task sheet (`task.*`)

    static let addTaskTitle = String(localized: "Add Task")
    static let fieldTitle = String(localized: "Title")
    static let titlePlaceholder = String(localized: "What needs to be done?")
    static let titleRequired = String(localized: "Title is required")
    static let fieldDescription = String(localized: "Description")
    static let descriptionPlaceholder = String(localized: "Add a description…")
    static let fieldStatus = String(localized: "Status")
    static let fieldPriority = String(localized: "Priority")
    static let fieldTags = String(localized: "Tags")
    static let fieldStartDate = String(localized: "Start date")
    static let fieldDueDate = String(localized: "Due Date")
    static let fieldProject = String(localized: "Project")
    static let fieldRepeat = String(localized: "Repeat", comment: "Field label: the task's repeat rule")
    static let fieldParent = String(localized: "Parent task")
    static let createAnother = String(localized: "Create another")
    static let cancel = String(localized: "Cancel")
    static let addNoDate = String(localized: "None", comment: "Picker choice: no date")
    static let noParent = String(localized: "None", comment: "Picker choice: no parent task")
    static let searchTasks = String(localized: "Search tasks…")
    static let parentThisProject = String(localized: "This project")
    static let parentOtherProjects = String(localized: "Other projects")
}
