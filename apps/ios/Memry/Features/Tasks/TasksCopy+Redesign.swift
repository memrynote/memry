import Foundation

// RD01–RD20. Strings the Paper redesign adds (title menu, subtitle, the …
// menu, the floating "+", select mode, the composer). Desktop wording where
// `packages/i18n/src/locales/en/tasks.json` has one: "Group by", "Completed",
// "Select", "Move to", "Clear all", "Notes", "Linked", "Add subtask",
// "Statuses", "Start date", "Parent task", "Repeat".

extension TasksCopy {
    // MARK: Subtitle

    static func subtitleTasks(_ count: Int) -> String {
        count == 1 ? String(localized: "1 task") : String(localized: "\(count) tasks")
    }

    static func subtitleDone(_ done: Int, of total: Int) -> String { String(localized: "\(done) of \(total) done") }
    static func subtitleArchived(_ count: Int) -> String { String(localized: "\(count) archived") }
    static let subtitleFiltered = String(localized: "Filtered")

    static func subtitleColumns(_ mode: KanbanColumnMode) -> String {
        String(
            localized: "By \(kanbanModeLabel(mode).lowercased())",
            comment: "Board subtitle: columns grouped by a field, e.g. 'By status'"
        )
    }

    static let subtitleSeparator = " · "

    // MARK: Title menu (artboard 02)

    static let titleMenuViews = String(localized: "Views")
    static let titleMenuProject = String(localized: "Project")
    static let titleMenuSearchProjects = String(localized: "Search projects…")
    static let titleMenuStarred = String(localized: "Starred views")
    static let titleMenuHint = String(localized: "Shows the views, the project scope and starred filters")

    // MARK: … menu (artboard 12)

    static let moreMenuLabel = String(localized: "View options")
    static let moreList = String(localized: "List", comment: "View mode: show tasks as a list")
    static let moreBoard = String(localized: "Board", comment: "View mode: show tasks as a kanban board")
    static let moreSelect = String(localized: "Select", comment: "Menu item: enter multi-select mode")
    static let moreGroupBy = String(localized: "Group by")
    static let moreSort = String(localized: "Sort", comment: "Menu: sort order submenu")
    static let moreColumns = String(localized: "Columns")
    static let moreShowCompleted = String(localized: "Show completed")
    static let moreTaskSettings = String(localized: "Task settings")
    static let sortAscending = String(localized: "Ascending")
    static let sortDescending = String(localized: "Descending")

    // MARK: Add

    static let addButtonHint = String(localized: "Opens the task composer")

    // MARK: Select mode (artboard 14)

    static let selectTasks = String(localized: "Select tasks")
    static let selectDoneLabel = String(localized: "Done selecting")

    static func selectDragHint(_ count: Int) -> String {
        switch count {
        case 0: String(localized: "Tap tasks to select them")
        case 1: String(localized: "Drag the selected row to move it")
        default: String(localized: "Drag a selected row to move all \(count)")
        }
    }

    static let bulkDate = String(localized: "Date", comment: "Toolbar button: set the date of the selected tasks")
    static let bulkMove = String(localized: "Move", comment: "Toolbar button: move the selected tasks")
    static let bulkMore = String(localized: "More", comment: "Toolbar button: more actions")

    // MARK: Composer (artboards 03–04)

    static let composerLabel = String(localized: "New task")
    static let composerTitlePlaceholder = String(localized: "New task")
    static let composerNotes = String(localized: "Notes")
    static let composerDate = String(localized: "Date", comment: "Composer chip: the task's date")
    static let composerNoProject = String(localized: "No project")
    static let composerNewTag = String(localized: "New tag…")
    static let composerReminder = String(localized: "Reminder")
    static let composerNoReminder = String(localized: "No reminder")
    static let composerMoreFields = String(localized: "More fields…")
    static let composerMore = String(localized: "More properties")
    static let composerClose = String(localized: "Close composer")

    static func composerDateLabel(_ value: String?) -> String {
        value.map { String(localized: "Date: \($0)") } ?? String(localized: "Date: none")
    }

    static func composerPriorityLabel(_ value: Int64) -> String {
        String(localized: "Priority: \(priorityLabel(value))")
    }

    static func composerProjectLabel(_ name: String?) -> String {
        String(localized: "Project: \(name ?? composerNoProject)")
    }

    static func composerTags(_ tags: [String]) -> String {
        guard let first = tags.first else { return "#" }
        return tags.count == 1 ? "#\(first)" : "#\(first) +\(tags.count - 1)"
    }

    static func composerTagsLabel(_ tags: [String]) -> String {
        tags.isEmpty ? String(localized: "Tags: none") : rowTags(tags)
    }

    // MARK: Empty Today (artboard 20)

    static func nextViewHint(_ count: Int, view: String) -> String {
        let view = view.lowercased()
        return count == 1
            ? String(localized: "1 task due \(view).", comment: "Empty view hint, e.g. '1 task due tomorrow.'")
            : String(localized: "\(count) tasks due \(view).", comment: "Empty view hint, e.g. '3 tasks due tomorrow.'")
    }

    static func showView(_ view: String) -> String {
        String(localized: "Show \(view.lowercased())", comment: "Button: switch to a task view, e.g. 'Show tomorrow'")
    }
}
