import Foundation

// TP048. The filter sheet's, the active chips' and the saved filters' strings,
// from desktop's `tasks.json` (`filters.*`, `phaseF.componentsTasksFilters*`,
// `toasts.filter*`). The completion, repeat and time labels have no desktop
// panel to copy (desktop filters them but offers no picker), so they reuse the
// nearest desktop words.

extension TasksCopy {
    // MARK: Sheet chrome

    static let filterTitle = String(localized: "tasks.filter.title", defaultValue: "Filter", comment: "Sheet title (noun): the task filter")
    static let filterDone = String(localized: "Done", comment: "Button: close the filter sheet")
    static let filterClear = String(localized: "Clear")
    static let filterClearAll = String(localized: "Clear all")
    static let filterClearAllLabel = String(localized: "Clear all filters")
    static let filterSearchPlaceholder = String(localized: "Search tasks")
    static let filterClearSearch = String(localized: "Clear search")
    static let filterQuickFilters = String(localized: "Quick filters")
    static let filterBy = String(localized: "Filter by")
    static let filterAny = String(localized: "Any")

    // MARK: Dimensions

    static let filterProject = String(localized: "Project")
    static let filterPriority = String(localized: "Priority")
    static let filterTags = String(localized: "Tags")
    static let filterDueDate = String(localized: "Due date")
    static let filterStatus = String(localized: "Status")
    static let filterCompletion = String(
        localized: "Show",
        comment: "Filter dimension label: which tasks to show by completion"
    )
    static let filterRepeat = String(localized: "Repeat")
    static let filterHasTime = String(
        localized: "Time",
        comment: "Filter dimension label: whether a task has a time set"
    )
    static let filterPickAProject = String(localized: "Pick a project")
    static let filterNoTags = String(localized: "No tags yet")
    static let filterNoStatuses = String(localized: "This project has no statuses")
    static let filterSearchTags = String(localized: "Search…")

    static func filterSelectedCount(_ count: Int) -> String { String(localized: "\(count) selected") }

    // MARK: Due date (`filters.dueDate.*`)

    static let filterCustomRange = String(localized: "Custom range")
    static let filterRangeStart = String(localized: "From")
    static let filterRangeEnd = String(localized: "To")
    static let filterApplyRange = String(localized: "Apply")

    static func dueFilterLabel(_ type: String) -> String {
        switch type {
        case "any": String(localized: "Any due date")
        case "none": String(localized: "No due date")
        case "overdue": String(localized: "Overdue")
        case "today": String(localized: "Today")
        case "tomorrow": String(localized: "Tomorrow")
        case "this-week": String(localized: "This week")
        case "next-week": String(localized: "Next week")
        case "this-month": String(localized: "This month")
        case "custom": String(localized: "Custom range")
        default: type
        }
    }

    // MARK: Completion, repeat, time

    static func completionFilterLabel(_ value: String) -> String {
        switch value {
        case "active": String(localized: "Active")
        case "completed": String(localized: "Completed")
        case "all": String(localized: "All")
        case "archived": String(localized: "Archived")
        default: value
        }
    }

    static func repeatFilterLabel(_ value: String) -> String {
        switch value {
        case "repeating": String(localized: "Repeating")
        case "one-time": String(localized: "One-time")
        case "all": filterAny
        default: value
        }
    }

    static func hasTimeFilterLabel(_ value: String) -> String {
        switch value {
        case "with-time": String(localized: "Has time set")
        case "without-time": String(localized: "No time set")
        case "all": filterAny
        default: value
        }
    }

    // MARK: Quick presets (`filters.quickPresets.*`)

    static func presetLabel(_ preset: TaskFilterPreset) -> String {
        switch preset {
        case .overdue: String(localized: "Overdue")
        case .highPriority: String(localized: "High Priority")
        case .dueThisWeek: String(localized: "Due This Week")
        case .repeating: String(localized: "Repeating")
        case .noDueDate: String(localized: "No Due Date")
        }
    }

    // MARK: Group by (`filters.groupBy*`)

    static let filterGroupBy = String(localized: "Group by")
    static let filterSortDirection = String(localized: "Direction")
    static let filterSortAscending = String(localized: "Ascending")
    static let filterSortDescending = String(localized: "Descending")

    static func filterSortFieldLabel(_ field: String) -> String {
        switch field {
        case "dueDate": String(localized: "Due date")
        case "priority": String(localized: "Priority")
        case "status": String(localized: "Status")
        case "createdAt": String(localized: "Created")
        case "title": String(localized: "Title")
        case "project": String(localized: "Project")
        case "completedAt": String(localized: "Completed")
        case "folder": String(localized: "Folder")
        case "note": String(localized: "Note")
        default: field
        }
    }

    static func filterGroupToggleLabel(_ name: String, collapsed: Bool) -> String {
        collapsed ? String(localized: "\(name), collapsed") : String(localized: "\(name), expanded")
    }

    static func filterGroupToggleHint(collapsed: Bool) -> String {
        collapsed ? String(localized: "Expands the group") : String(localized: "Collapses the group")
    }

    // MARK: Active chips (`componentsTasksFiltersActiveFiltersBar`)

    static let chipPriorityIs = String(localized: "Priority is")
    static let chipTagsIs = String(localized: "Tags is")
    static let chipStatusIs = String(localized: "Status is")
    static let chipProjectIs = String(localized: "Project is")
    static let chipDue = String(localized: "Due", comment: "Filter chip prefix before a due-date range")
    static let chipSearch = String(localized: "Search")
    static let chipUnknownProject = String(localized: "Unknown")
    static let chipsLabel = String(localized: "Active filters")

    static func chipRemoveLabel(_ dimension: String) -> String { String(localized: "Remove \(dimension) filter") }

    // MARK: Saved filters

    static let filterSavedTitle = String(localized: "Saved filters")
    static let saveFilter = String(localized: "Save Filter")
    static let saveCurrentFilter = String(localized: "Save current filter")
    static let saveFilterSetFirst = String(localized: "Set filters first")
    static let saveFilterMessage = String(localized: "Save your current filter settings for quick access later.")
    static let saveFilterName = String(localized: "Filter Name")
    static let saveFilterPlaceholder = String(localized: "e.g., High priority this week")
    static let saveFilterNameRule = String(localized: "A filter name is 1 to 100 characters.")
    static let saveChip = String(localized: "Save")
    static let savedChip = String(localized: "Saved")
    static let filterCancel = String(localized: "Cancel")
    static let renameFilter = String(localized: "Rename")
    static let renameFilterTitle = String(localized: "Rename Filter")
    static let deleteFilter = String(localized: "Delete")
    static let reorderFilters = String(localized: "Reorder saved filters")
    static let noSavedFilters = String(localized: "No saved filters yet")

    static func starFilterLabel(_ name: String, starred: Bool) -> String {
        starred ? String(localized: "Unstar \(name)") : String(localized: "Star \(name)")
    }

    static func savedFilterHint(active: Bool) -> String {
        active ? String(localized: "Clears this filter") : String(localized: "Applies this filter")
    }

    // MARK: Toasts (`toasts.filter*`)

    static let filterSaved = String(localized: "Filter saved")
    static let filterDeleted = String(localized: "Filter deleted")
    static let filtersCleared = String(localized: "Filters cleared")

    static func filterApplied(_ name: String) -> String { String(localized: "Applied \"\(name)\"") }
}
