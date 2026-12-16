import Foundation

// TP052. The project screens' strings, mirroring desktop's English
// `tasks.json` (`phaseF.componentsTasksProjectModal`, `…StatusEditor`,
// `…DeleteProjectDialog`, `project.validation`, `projectHub`, `projectHome`,
// `colors`, `toasts.project*`) and `common.json` (`newProject`, `projects`).

extension TasksCopy {
    /// Namespaced so no other block's copy extension can collide.
    enum Projects {
        // MARK: Projects list

        static let projectsTitle = String(localized: "Projects")
        static let newProject = String(localized: "New project")
        static let archivedProjects = String(localized: "Archived", comment: "Section header: archived projects")
        static func archivedAccessibility(_ count: Int, collapsed: Bool) -> String {
            switch (count == 1, collapsed) {
            case (true, true): String(localized: "Archived, \(count) project, collapsed")
            case (true, false): String(localized: "Archived, \(count) project, expanded")
            case (false, true): String(localized: "Archived, \(count) projects, collapsed")
            case (false, false): String(localized: "Archived, \(count) projects, expanded")
            }
        }
        static let reorderProjects = String(localized: "Reorder")
        static let doneReordering = String(localized: "Done", comment: "Button: finish reordering")
        static let editProject = String(localized: "Edit project")
        static let archiveProject = String(localized: "Archive project")
        static let unarchiveProject = String(localized: "Unarchive project")
        static let noProjects = String(localized: "No projects yet")
        static let inboxLocked = String(localized: "The Inbox cannot be archived or deleted")
        static let moveUp = String(localized: "Move up")
        static let moveDown = String(localized: "Move down")

        static func projectSummary(open: Int, overdue: Int) -> String {
            switch (open == 1, overdue > 0) {
            case (true, true): String(localized: "1 open task · \(overdue) overdue")
            case (true, false): String(localized: "1 open task")
            case (false, true): String(localized: "\(open) open tasks · \(overdue) overdue")
            case (false, false): String(localized: "\(open) open tasks")
            }
        }

        // MARK: Editor (`componentsTasksProjectModal`)

        static let createProject = String(localized: "Create Project")
        static let editProjectTitle = String(localized: "Edit Project")
        static let create = String(localized: "Create")
        static let save = String(localized: "Save")
        static let cancel = String(localized: "Cancel")
        static let iconName = String(localized: "Icon & Name")
        static let selectIcon = String(localized: "Select icon")
        static let removeIcon = String(localized: "Remove icon")
        static let iconHint = String(localized: "Type an emoji to use as the icon")
        static let emojiField = String(localized: "Emoji")
        static let projectName = String(localized: "Project name")
        static let color = String(localized: "Color")
        static let descriptionOptional = String(localized: "Description (optional)")
        static let descriptionPlaceholder = String(localized: "Brief description of this project...")
        static let statuses = String(localized: "Statuses")
        static let statusesHint = String(localized: "Configure the workflow stages for this project.")
        static let deleteProject = String(localized: "Delete Project")
        static let unsavedChanges = String(localized: "Unsaved changes")
        static let unsavedChangesBody =
            String(localized: "You have unsaved changes. Are you sure you want to discard them?")
        static let discard = String(localized: "Discard")

        // MARK: Status editor (`componentsTasksStatusEditor`)

        static let changeStatusColor = String(localized: "Change status color")
        static let statusName = String(localized: "Status name")
        static let statusType = String(localized: "Status type")
        static let addStatus = String(localized: "Add status")
        static let deleteStatus = String(localized: "Delete status")

        // MARK: Validation (`project.validation`)

        static let nameRequired = String(localized: "Project name is required")
        static let nameTooLong = String(localized: "Project name must be 50 characters or less")
        static let minStatuses = String(localized: "Projects need at least 2 statuses")
        static let needsTodoForNewTasks = String(localized: "Projects need at least one 'To Do' status for new tasks")
        static let needsDoneForCompletedTasks =
            String(localized: "Projects need at least one 'Done' status for completed tasks")
        static let statusNameRequired = String(localized: "All statuses must have a name")
        static let statusNamesUnique = String(localized: "Status names must be unique")
        static let needsTodoStatus = String(localized: "Projects need at least one 'To Do' status")
        static let needsDoneStatus = String(localized: "Projects need at least one 'Done' status")

        // MARK: Colours (`colors.*`)

        /// A `ProjectPalette` swatch id as menus and VoiceOver show it.
        static func colorName(_ id: String) -> String { Tokens.colorDisplayName(id) }

        // MARK: Delete dialog (`componentsTasksDeleteProjectDialog`)

        static func deleteProjectTitle(_ name: String) -> String { String(localized: "Delete \"\(name)\"?") }

        static func projectHasTasks(_ count: Int) -> String {
            count == 1
                ? String(localized: "This project has 1 task.")
                : String(localized: "This project has \(count) tasks.")
        }

        static let whatToDoWithTasks = String(localized: "What would you like to do with them?")
        static let moveTasksToInbox = String(localized: "Move tasks to Inbox")
        static let deleteAllTasks = String(localized: "Delete all tasks permanently")
        static let projectHasNoTasks = String(localized: "This project has no tasks and will be permanently deleted.")
        static let cannotBeUndone = String(localized: "This action cannot be undone.")

        // MARK: Toasts (`toasts.project*`)

        static let projectCreated = String(localized: "Project created")
        static let projectUpdated = String(localized: "Project updated")
        static let projectArchived = String(localized: "Project archived")
        static let projectUnarchived = String(localized: "Project restored")
        static let projectDeleted = String(localized: "Project deleted")

        // MARK: Hub (`projectHub`, `projectHome`)

        static let projectNotFound = String(localized: "Project not found")
        static let projectActions = String(localized: "Project actions")
        static let progress = String(localized: "Progress")
        static let overdue = String(localized: "Overdue")
        static let hubTasks = String(localized: "Tasks")
        static let hubDone = String(localized: "Done", comment: "Stat label: count of completed tasks")
        static let hubNotes = String(localized: "Notes")
        static let hubFiles = String(localized: "Files")
        static let hubEvents = String(localized: "Events")
        static let pinned = String(localized: "Pinned")
        static let emptyTasks = String(localized: "No tasks yet.")
        static let emptyNotes = String(localized: "No notes linked yet.")
        static let emptyFiles = String(localized: "No files linked yet.")
        static let emptyEvents = String(localized: "No events linked yet.")
        static let overviewNote = String(localized: "Overview")
        static let chooseOverviewNote = String(localized: "Choose overview note")
        static let clearOverview = String(localized: "Clear overview")
        static let addNote = String(localized: "Add note")
        static let addFile = String(localized: "Add file")
        static let pin = String(localized: "Pin to overview")
        static let unpin = String(localized: "Unpin")
        static let unlink = String(localized: "Remove from project")
        static let untitled = String(localized: "Untitled")
        static let calendarEvent = String(localized: "Calendar event")
        static let itemMissing = String(localized: "Not on this device")
        static let searchNotes = String(localized: "Search notes")
        static let noResults = String(localized: "No matches")

        static func doneOf(done: Int, total: Int) -> String { String(localized: "\(done) of \(total) done") }
        static func overdueCount(_ count: Int) -> String { String(localized: "\(count) overdue") }
        static func openCount(_ count: Int) -> String { String(localized: "\(count) open") }

        static func percent(_ value: Int) -> String { String(localized: "\(value)%") }
    }
}
