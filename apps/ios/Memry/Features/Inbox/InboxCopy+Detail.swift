import Foundation

// Copy for the detail screens (`detail.*`, `content.*`, `reminder.*`,
// `phaseF.componentsInboxDetail*`).

extension InboxCopy {
    static func detailKind(_ kind: String, _ captured: String) -> String {
        String(localized: "\(kind) · Captured \(captured)")
    }
    static let voiceTitlePlaceholder = String(localized: "Name this voice memo...")
    static let titlePlaceholder = String(localized: "Name this item...")
    static let notePlaceholder = String(localized: "Write your note...")
    static let itemGone = String(localized: "This item is no longer in the inbox")
    static let itemGoneDetail = String(localized: "It may have been filed, archived or deleted on another device.")
    static let restore = String(localized: "Restore", comment: "Button: restore the archived item")
    // The detail column beside the list (#4349).
    static let noSelection = String(localized: "No item selected")
    static let noSelectionDetail = String(localized: "Choose an item from the list.")
    static let bulkPrompt = String(localized: "Choose items in the list.")
    static let bulkHint = String(localized: "File, tag, snooze or archive them together.")
    static let deletePermanently = String(localized: "Delete permanently")
    static let deleteTitle = String(localized: "Delete this item permanently?")
    static let deleteBody = String(localized: "It is removed from every device. This cannot be undone.")
    static let open = String(localized: "Open", comment: "Button: open the item")
    static let savedArticle = String(localized: "Saved article")
    static let transcription = String(localized: "Transcription")
    static let copy = String(localized: "Copy", comment: "Button: copy to the clipboard")
    static let copied = String(localized: "Copied")
    static let copyTranscription = String(localized: "Copy transcription")
    static let transcribingAudio = String(localized: "Transcribing audio...")
    static let noTranscription = String(localized: "No transcription available")
    static let openSettings = String(localized: "Open Settings")
    static let transcriptionPermissionDenied = String(
        localized: "Speech recognition access is off. Allow Memry to use Speech Recognition in Settings, then try again."
    )
    static let transcriptionOnDeviceUnavailable = String(
        localized: "On-device transcription isn't ready for this language. Turn on Dictation for this language in Settings to download its model, then try again."
    )
    static let transcriptionUnsupportedLanguage = String(
        localized: "On-device transcription isn't supported for this language. Your recording is still saved."
    )

    static func transcriptionFailureMessage(_ failure: InboxTranscriptionFailure?) -> String {
        switch failure {
        case .permissionDenied: transcriptionPermissionDenied
        case .onDeviceUnavailable: transcriptionOnDeviceUnavailable
        case .unsupportedLanguage: transcriptionUnsupportedLanguage
        case .recognitionFailed, nil: transcriptionFailed
        }
    }
    static let play = String(localized: "Play")
    static let pause = String(localized: "Pause")
    static let audioPosition = String(localized: "Audio position")
    static let dimensions = String(localized: "Dimensions")
    static let format = String(localized: "Format", comment: "Label: the file format")
    static let size = String(localized: "Size", comment: "Label: the file size")
    static let source = String(localized: "Source", comment: "Label: where the item came from")
    static let tweetUnavailable = String(localized: "Tweet unavailable")
    static let tweetUnavailableDetail = String(
        localized: "This tweet may have been deleted or is from a private account."
    )
    static let openPost = String(localized: "Open post")

    /// The social link's label, by the platform the post is on.
    static func viewOn(platform: String?) -> String {
        let names = [
            "twitter": "X", "x": "X", "reddit": "Reddit", "instagram": "Instagram", "threads": "Threads",
            "bluesky": "Bluesky", "mastodon": "Mastodon", "linkedin": "LinkedIn", "facebook": "Facebook",
            "tiktok": "TikTok", "youtube": "YouTube"
        ]
        guard let name = platform.flatMap({ names[$0.lowercased()] }) else { return openPost }
        return String(localized: "View on \(name)")
    }
    static let reminderTriggered = String(localized: "Reminder triggered")
    static let reminderNote = String(localized: "Reminder Note")
    static let viewed = String(localized: "Viewed", comment: "Status: the reminder was viewed")
    static let notYetViewed = String(localized: "Not yet viewed")
    static func journalTitle(_ date: String) -> String { String(localized: "Journal — \(date)") }
    static let fileNotHere = String(localized: "The file is on the device that captured it.")
    static let fileDownloading = String(localized: "Downloading the file…")
    static let pagesLabel = String(localized: "Pages")
    static let duration = String(localized: "Duration")
}

// Copy for Snoozed & reminders, Archived and Insights (`reminder.panel*`,
// `empty.archived*`, `insights.*`).
extension InboxCopy {
    static let upcoming = String(localized: "Upcoming")
    static let past = String(localized: "Past", comment: "Heading: reminders already past")
    static let panelEmpty = String(localized: "No upcoming reminders.")
    static let panelFooter = String(
        localized: """
        Tap a reminder to open its task or the capture. \
        Items return to Inbox when their time comes, with a notification.
        """
    )
    static let snoozedCapture = String(localized: "Snoozed capture")
    static let unsnooze = String(localized: "Back to inbox")
    static let archivedNone = String(localized: "No archived items")
    static let archivedNoMatches = String(localized: "No matching archived items")
    static let searchArchived = String(localized: "Search archived")
    static let clearSearch = String(localized: "Clear search")
    static let archivedFooter = String(
        localized: "Tap opens a read-only detail with Restore and Delete permanently. Delete asks for confirmation."
    )
    static let deleteShort = String(localized: "Delete", comment: "Button: delete the item permanently")
    static let captured = String(localized: "Captured", comment: "Insights stat: number of captured items")
    static func capturedThisWeek(_ count: Int) -> String { String(localized: "+\(count) this week") }
    static let processed = String(localized: "Processed", comment: "Insights stat: number of processed items")
    static func processRate(_ rate: Int) -> String { String(localized: "\(rate)% rate") }
    static let stale = String(localized: "Stale", comment: "Insights stat: items left unprocessed too long")
    static let needsAttention = String(localized: "needs attention")
    static let allClear = String(localized: "all clear")
    static let avgTimeToFile = String(localized: "Avg time to file")
    static let captureActivity = String(localized: "Capture activity")
    static let byType = String(localized: "By type")
    static let recentFilings = String(localized: "Recent filings")
    static let noCapturesYet = String(localized: "No captures yet")
    static let noItemsYet = String(localized: "No items yet")
    static let noItemsFiled = String(localized: "No items filed yet")
    static let convertedToTask = String(localized: "Converted to task")
    static func peak(_ day: String, _ start: String, _ end: String) -> String {
        String(localized: "Peak: \(day) \(start)–\(end)")
    }
}
