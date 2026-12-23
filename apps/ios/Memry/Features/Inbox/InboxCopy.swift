import Foundation

// IB031. The strings the inbox screens share, mirroring desktop's English
// `packages/i18n/src/locales/en/inbox.json` (keys named beside each group).
// Localized through the String Catalog (#6316); a test asserts which
// sentence a state produced. Screen-specific strings live in
// `InboxCopy+<Screen>.swift` extensions.

extension InboxCopy {
    // MARK: Views (`view.tabs.*`, 00 audit: title menu)

    static let title = String(localized: "Inbox")
    static let snoozedView = String(localized: "Snoozed & reminders")
    /// The view's large title (Paper 18); the menu keeps the long name.
    static let snoozedTitle = String(localized: "Snoozed")
    static let archivedView = String(localized: "Archived")
    static let insightsView = String(localized: "Insights")
    static let titleMenuHint = String(localized: "Shows the inbox views")
    static let loading = String(localized: "Loading inbox...")
    static let loadFailed = String(localized: "Failed to load inbox")
    static let tryAgain = String(localized: "Try again")
    static let itemCaptured = String(localized: "Item captured")
    static let sharedAlreadyCaptured = String(localized: "Already captured")

    /// Drops from the Share extension, captured on open (IB22).
    static func savedFromShare(_ count: Int) -> String {
        count == 1 ? String(localized: "1 shared item saved") : String(localized: "\(count) shared items saved")
    }
    static let untitled = String(localized: "Untitled")

    // MARK: Types (`type.*`, the names in `InboxCopy+Shared.swift`)

    /// Detail headers name a voice capture "Voice memo" (`content.voiceMemo`).
    static func kindName(_ type: String) -> String {
        type == "voice" ? String(localized: "Voice memo") : typeName(type)
    }

    // MARK: List (`list.*`, `view.*`)

    static let sectionToday = String(localized: "Today", comment: "Inbox list section heading")
    static let sectionYesterday = String(localized: "Yesterday")
    static let sectionOlder = String(localized: "Older")
    static let transcribing = String(localized: "Transcribing...")
    static let transcriptionFailed = String(localized: "Transcription failed")
    static let retry = String(localized: "Retry")
    static let photo = String(localized: "Photo", comment: "Inbox item type: an image capture")
    static let onAnotherDevice = String(localized: "File on another device")


    static func pageCount(_ count: Int) -> String {
        count == 1 ? String(localized: "1 page") : String(localized: "\(count) pages")
    }

    static func filedToday(_ count: Int) -> String { String(localized: "\(count) filed today") }
    static func fetching(_ count: Int) -> String { String(localized: "\(count) fetching") }
    static let subtitleSeparator = " · "

    static func sectionAccessibility(_ label: String, count: Int) -> String {
        count == 1 ? String(localized: "\(label), 1 item") : String(localized: "\(label), \(count) items")
    }

    static func snoozedSubtitle(_ count: Int) -> String {
        count == 1 ? String(localized: "1 coming back · reminders and snoozed captures")
            : String(localized: "\(count) coming back · reminders and snoozed captures")
    }
    static func archivedSubtitle(_ count: Int) -> String {
        count == 1 ? String(localized: "1 item") : String(localized: "\(count) items")
    }
    static let insightsSubtitle = String(localized: "How your capture habit is going")
    static func selectedCount(_ count: Int) -> String { String(localized: "\(count) selected") }
    static let selectHint = String(localized: "File, tag, snooze or archive them together")
    static let selectAll = String(localized: "Select all")
    static let deselectAll = String(localized: "Deselect all")
    static let more = String(localized: "More", comment: "Button: opens the overflow menu")
    static let inboxSettings = String(localized: "Inbox settings")
    static let capture = String(localized: "Capture", comment: "Button: open the capture composer")
    static let captureHint = String(localized: "Opens the capture composer")

    // MARK: Inbox Zero (`empty.*`, Paper 21)

    static let zeroBody = String(
        localized: "Everything’s processed. Tap + to capture something new, or share a link to Memry from any app."
    )
    static func filedThisWeek(_ count: Int) -> String { String(localized: "\(count) filed this week") }
    static func dayStreak(_ count: Int) -> String { String(localized: "\(count) day streak") }
    static let noMatches = String(localized: "No items match this filter")

    // MARK: Filter (`view.filter.*`, Paper 03)

    static let filter = String(localized: "Filter", comment: "Button: filter the inbox by type")
    static let showTypes = String(localized: "Show types")
    static let clearFilter = String(localized: "Clear filter")

    static func filtering(_ count: Int) -> String {
        count == 1 ? String(localized: "Filtering by 1 type") : String(localized: "Filtering by \(count) types")
    }

    // MARK: Row actions (`quickActions.*`, `list.*`, 00 audit rows 11, 12)

    static let file = String(
        localized: "inbox.file.action", defaultValue: "File", comment: "Button (verb): file the item into a folder"
    )
    static let fileEllipsis = String(localized: "File…")
    static func fileTo(_ folder: String) -> String { String(localized: "File to \(folder)") }
    static let convert = String(localized: "Convert", comment: "Button: convert the item")
    static let convertTo = String(localized: "Convert to")
    static let snooze = String(localized: "Snooze", comment: "Button: snooze the item")
    static let archive = String(localized: "Archive", comment: "Button: archive the item")
    static let rename = String(localized: "Rename", comment: "Button: rename the item")
    static let renameLabel = String(localized: "Rename item")
    static let openLink = String(localized: "Open link")
    static let select = String(localized: "Select", comment: "Button: enter multi-select mode")
    static let recentFolders = String(localized: "Recent", comment: "Heading: recently used folders")
    static let quickFileRecent = String(localized: "Quick file · recent")
    static let notesRoot = String(localized: "Notes", comment: "Name of the vault's root notes folder")

    static let snoozeUntil = String(localized: "Snooze until")
    static let pickDateTime = String(localized: "Pick date & time…")
    static let close = String(localized: "Close", comment: "Button: close the sheet")
    static let done = String(localized: "Done")
    static let cancel = String(localized: "Cancel")

    // MARK: Toasts (`toast.*`)

    static let undo = String(localized: "Undo")
    static let undoHint = String(localized: "Brings the item back")
    static func archived(_ title: String) -> String { String(localized: "Archived “\(title)”") }
    static func archivedItems(_ count: Int) -> String {
        count == 1 ? String(localized: "Archived 1 item") : String(localized: "Archived \(count) items")
    }
    static func filedTo(_ folder: String) -> String { String(localized: "Filed to \(folder)") }
    static func filedItemsTo(_ count: Int, _ folder: String) -> String {
        String(localized: "Filed \(count) items to \(folder)")
    }
    static func filedPartial(_ processed: Int, of total: Int) -> String {
        String(localized: "Filed \(processed) of \(total) items")
    }
    static func snoozedUntil(_ time: String) -> String { String(localized: "Snoozed until \(time)") }
    static func snoozedItemsUntil(_ count: Int, _ time: String) -> String {
        count == 1 ? String(localized: "Snoozed 1 item until \(time)")
            : String(localized: "Snoozed \(count) items until \(time)")
    }
    static func appliedTags(_ tags: Int, items: Int) -> String {
        switch (tags == 1, items == 1) {
        case (true, true): String(localized: "Applied 1 tag to 1 item")
        case (true, false): String(localized: "Applied 1 tag to \(items) items")
        case (false, true): String(localized: "Applied \(tags) tags to 1 item")
        case (false, false): String(localized: "Applied \(tags) tags to \(items) items")
        }
    }
    static func restored(_ title: String) -> String { String(localized: "“\(title)” restored") }
    static let linkedToNote = String(localized: "Linked to note")
    static func linkedToNotes(_ count: Int) -> String {
        count == 1 ? linkedToNote : String(localized: "Linked to \(count) notes")
    }
    static let embedFellBackToLink = String(
        localized: """
        The image could not be filed in the sidebar on this \(ThisDevice.noun) \
        — embedded in the note instead
        """
    )
    static func convertedTo(_ target: String) -> String { String(localized: "Converted to \(target)") }
    static let changesUndone = String(localized: "Changes undone")

    // MARK: Capture (`phaseF.componentsCaptureInput.*`, Paper 04-06)

    static let composerPlaceholder = String(localized: "Paste a link, jot a thought…")
    static let pasteLink = String(localized: "Paste link")
    static func pasteDomain(_ domain: String) -> String { String(localized: "Paste \(domain)") }
    static let attachFile = String(localized: "Attach file")
    static let photoLibrary = String(localized: "Photo Library")
    static let takePhoto = String(localized: "Take Photo")
    static let chooseFile = String(localized: "Choose File")
    static let recordVoiceMemo = String(localized: "Record voice memo")
    static let send = String(localized: "Capture", comment: "Button: send the composer text to the inbox")
    static let recording = String(localized: "Recording")
    static func recordingElapsed(_ time: String) -> String { String(localized: "Recording, \(time)") }
    static let transcribedHere = String(localized: "Transcribed on this \(ThisDevice.noun) after you stop")
    static let cancelRecording = String(localized: "Cancel recording")
    static let stopRecording = String(localized: "Stop recording")
    /// Paper 05: "Already captured: “How Linear builds product” · 12m ago";
    /// a capture under a minute old reads "just now".
    static func alreadyCaptured(_ title: String, created: Date, now: Date) -> String {
        now.timeIntervalSince(created) < 60
            ? String(localized: "Already captured: “\(title)” · just now")
            : String(localized: "Already captured: “\(title)” · \(InboxMeta.age(created, now: now)) ago")
    }
    static let openIt = String(localized: "Open it")
    static let captureAnyway = String(localized: "Capture anyway")
    static let closeComposer = String(localized: "Close", comment: "Button: close the capture composer")
    static let microphoneTitle = String(localized: "Voice memo")

    // MARK: Convert (`convert.*`)

    static let convertNote = String(localized: "Note", comment: "Convert target: a note")
    static let convertTask = String(localized: "Task", comment: "Convert target: a task")
    static let convertEvent = String(localized: "Event", comment: "Convert target: a calendar event")
    static let convertReminder = String(localized: "Reminder", comment: "Convert target: a reminder")

    // MARK: Errors (`toast.failed*`, `loading.*`)

    static let failedArchive = String(localized: "Failed to archive item")
    static let failedFile = String(localized: "Failed to file item")
    static let failedSnooze = String(localized: "Failed to snooze item")
    static let unsupportedType = String(localized: "This file type can't be captured")
    static let fileTooLarge = String(localized: "File too large (max 50MB)")
    static let fileElsewhere = String(
        localized: "This file is on the device that captured it. File it there, or archive it here."
    )
    static let offlineUpload = String(localized: "Filing a file needs a connection. It stays in the inbox until then.")

    static func unsupportedImageType(_ type: String) -> String { String(localized: "Unsupported image type: \(type)") }
}
