import Foundation

// TP043. The task detail's strings, mirroring desktop's English
// `packages/i18n/src/locales/en/tasks.json` (`task.*`, `drawer.*`,
// `phaseF.componentsTasksDeleteTaskDialog.*`) and `inbox.json`
// (`phaseF.componentsFilingTagAutocomplete.*`) for the tag field. Nested in
// `Detail` so no other block's copy extension can collide with a name here.

extension TasksCopy {
    enum Detail {
        // MARK: Detail chrome (`task.*`)

        static let details = String(localized: "Task details")
        static let namePlaceholder = String(localized: "Task name")
        static let status = String(localized: "Status")
        static let priority = String(localized: "Priority")
        static let startDate = String(localized: "Start date")
        static let dueDate = String(localized: "Due Date")
        static let reminder = String(localized: "Reminder")
        static let project = String(localized: "Project")
        static let repeatLabel = String(localized: "Repeat")
        static let tags = String(localized: "Tags")
        static let descriptionLabel = String(localized: "Description")
        static let descriptionPlaceholder = String(localized: "Add a description…")
        static let deleteTask = String(localized: "Delete task")
        static let unarchive = String(localized: "Unarchive task")
        static let noDate = String(localized: "No date")
        static let noRepeat = String(localized: "Does not repeat")
        static let done = String(localized: "Done")
        static let edit = String(localized: "Edit")
        static let cancel = String(localized: "Cancel")
        static let close = String(localized: "Close")

        static func createdOn(_ date: String) -> String { String(localized: "Created \(date)") }
        static func editedAgo(_ relative: String) -> String { String(localized: "Edited \(relative)") }
        /// `linked` (tasks.json).
        static let linked = String(localized: "Linked")
        static func archivedOn(_ date: String) -> String { String(localized: "Archived \(date)") }

        // MARK: Missing task (FR-061)

        static let taskMissingTitle = String(localized: "This task is no longer in this vault")
        static let taskMissingDetail = String(localized: "It was deleted, or it has not synced to this device yet.")

        // MARK: Delete dialog (`phaseF.componentsTasksDeleteTaskDialog.*`)

        static let deleteTaskQuestion = String(localized: "Delete task?")
        static let deleteTaskConfirm = String(localized: "Delete Task")

        static func deleteConfirmBody(_ title: String) -> String {
            String(localized: "“\(title)” will be permanently deleted. This action cannot be undone.")
        }

        // MARK: Undo toasts (`use-undoable-task-actions.ts` field labels)

        static let statusChanged = String(localized: "Status changed")
        static let dueDateChanged = String(localized: "Due date changed")
        static let movedToProject = String(localized: "Moved to project")

        static func priorityChanged(_ priority: Int64) -> String {
            String(localized: "Priority → \(TasksCopy.priorityLabel(priority))")
        }

        // MARK: Tags (`inbox.json` tag autocomplete)

        static let addTags = String(localized: "Add tags")
        static func createTag(_ name: String) -> String {
            String(localized: "Create \(name)", comment: "Tag picker: create a new tag with the typed name")
        }
        static let suggestedTags = String(localized: "Suggested")

        static func removeTag(_ tag: String) -> String { String(localized: "Remove tag \(tag)") }

        // MARK: Repeat summary

        static let repeatsUnreadable = String(localized: "Repeating")

        static func repeatSummary(frequency: String, interval: Int64) -> String {
            guard interval > 1 else {
                return switch frequency {
                case "daily": String(localized: "Daily")
                case "weekly": String(localized: "Weekly")
                case "monthly": String(localized: "Monthly")
                case "yearly": String(localized: "Yearly")
                default: frequency
                }
            }
            return repeatEvery(frequency: frequency, interval: interval)
        }

        private static func repeatEvery(frequency: String, interval: Int64) -> String {
            switch frequency {
            case "daily": return String(localized: "Every \(interval) days")
            case "weekly": return String(localized: "Every \(interval) weeks")
            case "monthly": return String(localized: "Every \(interval) months")
            case "yearly": return String(localized: "Every \(interval) years")
            default: return String(localized: "Every \(interval) \(frequency)")
            }
        }

        static func repeatDoneCount(_ count: Int64) -> String { String(localized: "Done: \(count)x") }
        static func repeatEndsAfter(_ count: Int64) -> String { String(localized: "Ends: After \(count)x") }
        static func repeatEndsOn(_ date: String) -> String { String(localized: "Ends: \(date)") }
        static let repeatEndsNever = String(localized: "Ends: Never")

        // MARK: Related (`drawer.*`)

        static let related = String(localized: "Related")
        static let addRelatedItem = String(localized: "Add related item")
        static let searchRelated = String(localized: "Search related…")
        static let noMatchingRelated = String(localized: "No matching items")
        static let noRelatedAvailable = String(localized: "No items available")
        static let noRelatedItems = String(localized: "No related items yet")
        static let relatedItemMissing = String(localized: "That related item is no longer in this vault.")
        static let relatedCanvasElsewhere = String(localized: "A canvas. Canvases open on another device.")
        static let relatedItemFallback = String(localized: "item", comment: "Fallback name for a related item")

        static func removeRelatedItem(_ title: String) -> String { String(localized: "Remove related item \(title)") }

        static func relatedKind(_ kind: String) -> String {
            switch kind {
            case "file": String(localized: "File")
            case "journal": String(localized: "Journal entry")
            case "canvas": String(localized: "Canvas")
            default: String(localized: "Note")
            }
        }

        // MARK: Activity (`drawer.activity*`)

        static let activity = String(localized: "Activity")
        static let activityEmpty = String(localized: "Nothing recorded yet. Edits to this task appear here.")
        static let activityLoading = String(localized: "Loading activity…")
        static let activityError = String(localized: "Activity could not be loaded.")
        static let activityMore = String(localized: "Load more")
        static let activityDescription = String(localized: "Every change to this task, newest first.")
        static let activityFilter = String(localized: "Filter by change type")
        static let activityFilterAll = String(localized: "All changes")
        static let activityToday = String(localized: "Today")
        static let activityYesterday = String(localized: "Yesterday")
        static let activityByYou = String(localized: "You")
        static let activityBySync = String(localized: "Another device")
        static let activitySupersededNote = String(localized: "Replaced by another device")
        static let activityCharsSame = String(localized: "reworded")
        static let activityEmptyValue = String(localized: "empty")
        static let activityValueChanged = String(localized: "changed")
        static let activityUnknownDate = String(localized: "Undated")

        static func activityShowAll(_ count: Int) -> String { String(localized: "Show all \(count)") }
        static func activityTitle(_ title: String) -> String { String(localized: "Activity — \(title)") }
        static func activityRetention(_ days: Int) -> String {
            String(localized: "Activity older than \(days) days is removed.")
        }
        static func activityCharsAdded(_ count: Int) -> String { String(localized: "+\(count) chars") }
        static func activityCharsRemoved(_ count: Int) -> String { String(localized: "\(count) chars") }
        static func activityFrom(_ value: String) -> String { String(localized: "from \(value)") }
        static func activityTo(_ value: String) -> String { String(localized: "to \(value)") }

        /// `drawer.activityAction*`; an unknown action reads as itself.
        static func activityAction(_ action: String) -> String {
            activityActions[action] ?? action
        }

        /// `drawer.activityField*`; an unknown field reads as itself.
        static func activityField(_ field: String) -> String {
            activityFields[field] ?? field
        }

        private static let activityActions: [String: String] = [
            "created": String(localized: "Created"),
            "updated": String(localized: "Updated"),
            "completed": String(localized: "Completed"),
            "uncompleted": String(localized: "Reopened"),
            "moved": String(localized: "Moved"),
            "deleted": String(localized: "Deleted"),
            "superseded": String(localized: "Replaced")
        ]

        private static let activityFields: [String: String] = [
            "title": String(localized: "Title"),
            "description": String(localized: "Description"),
            "statusId": String(localized: "Status"),
            "priority": String(localized: "Priority"),
            "dueDate": String(localized: "Due date"),
            "dueTime": String(localized: "Due time"),
            "startDate": String(localized: "Start date"),
            "projectId": String(localized: "Project"),
            "parentId": String(localized: "Parent task"),
            "tags": String(localized: "Tags"),
            "linkedNoteIds": String(localized: "Related items"),
            "completedAt": String(localized: "Completion"),
            "archivedAt": String(
                localized: "activity.field.archive", defaultValue: "Archive",
                comment: "Activity field: archiving the task"
            ),
            "repeatConfig": String(localized: "Repeat"),
            "sourceNoteId": String(localized: "Source note"),
            "repeatFrom": String(localized: "Repeat from"),
            "isRepeating": String(localized: "Repeating")
        ]
    }
}
