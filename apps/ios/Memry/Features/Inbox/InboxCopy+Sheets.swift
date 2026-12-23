import Foundation

// Copy for the File, Convert, Tag and select-mode surfaces (`detail.*`,
// `bulk.*`, `convert.*`, `phaseF.componentsFiling*`).

extension InboxCopy {
    // MARK: File sheet (Paper 13)

    static let searchOrCreate = String(localized: "Search or create with /")
    static let allFolders = String(localized: "All folders")
    static let tags = String(localized: "Tags")
    static let addTag = String(localized: "Add tag")
    static let addTagsPlaceholder = String(localized: "Add tags...")
    static let linkToNotes = String(localized: "Link to notes")
    static let findOrCreateNote = String(localized: "Find or create a note...")
    static func createFolder(_ name: String) -> String { String(localized: "Create “\(name)”") }
    static func createNote(_ title: String) -> String { String(localized: "Create “\(title)”") }
    static let newNote = String(localized: "New note")
    static let imageLandsAs = String(localized: "Image lands as")
    static let imageEmbed = String(localized: "Embedded in the note")
    static let imageLink = String(localized: "File in the sidebar")
    static let dontAskAgain = String(localized: "Don't ask again")
    static let embedNeedsNote = String(localized: "Embedding needs a linked note.")
    static let bulkNoLinks = String(localized: "Links to other notes cannot be added when filing multiple items.")
    static func fileItems(_ count: Int) -> String {
        count == 1 ? String(localized: "File 1 item") : String(localized: "File \(count) items")
    }
    static func removeLink(_ title: String) -> String { String(localized: "Remove link to \(title)") }
    static func removeTag(_ tag: String) -> String { String(localized: "Remove tag \(tag)") }
    static let noFolders = String(localized: "No folders found")

    // MARK: Convert (Paper 14, 15)

    static let dueDate = String(localized: "Due date")
    static let dueTime = String(localized: "Due time")
    static let priority = String(localized: "Priority")
    static let project = String(localized: "Project", comment: "Field label: task project")
    static let inboxProject = String(localized: "Inbox")
    static let remindMe = String(localized: "Remind me")
    static let remindAt = String(localized: "Remind me at")
    static let time = String(localized: "Time", comment: "Field label: reminder time")
    static let none = String(localized: "None", comment: "Value placeholder: nothing set")
    static let convertFooter = String(
        localized: "Creates the task and marks this capture as processed. Note goes back to the File sheet."
    )
    static let reminderFooter = String(localized: "Creates a note from this capture and reminds you about it.")
    static let noteFooter = String(localized: "Creates a note at the top of your notes from this capture.")
    static let addTask = String(localized: "Add task")
    static let setReminder = String(localized: "Set reminder")
    static let createNoteAction = String(localized: "Create note")

    static func priorityName(_ value: Int64) -> String {
        switch value {
        case 1: String(localized: "Low", comment: "Task priority")
        case 2: String(localized: "Medium", comment: "Task priority")
        case 3: String(localized: "High", comment: "Task priority")
        case 4: String(localized: "Urgent", comment: "Task priority")
        default: String(localized: "None", comment: "Task priority: no priority")
        }
    }

    // MARK: Select mode (Paper 16, `bulk.*`)

    static let tag = String(
        localized: "inbox.tag.action", defaultValue: "Tag", comment: "Button (verb): tag the selected items"
    )
    static func archiveDialogTitle(_ count: Int) -> String {
        count == 1 ? String(localized: "Archive 1 item?") : String(localized: "Archive \(count) items?")
    }
    static func archiveDialogConfirm(_ count: Int) -> String {
        count == 1 ? String(localized: "Archive 1 item") : String(localized: "Archive \(count) items")
    }
    static let archiveDialogBody = String(localized: "These items will be archived. You can view archived items later.")
    static func tagItems(_ count: Int) -> String {
        count == 1 ? String(localized: "Tag 1 item") : String(localized: "Tag \(count) items")
    }
    static func applyTo(_ count: Int) -> String {
        count == 1 ? String(localized: "Apply to 1 item") : String(localized: "Apply to \(count) items")
    }
}
