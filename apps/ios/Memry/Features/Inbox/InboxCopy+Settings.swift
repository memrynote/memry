import Foundation

// Copy for Settings › Inbox and the two notifications (`settings.json`
// `inbox.*`, `system.json` `notification.inboxReview.*`, `inbox.json`
// `reviewNudge.*`, `snoozeDue.*`). Counts only, never capture text.

extension InboxCopy {
    static let dailyReview = String(localized: "Daily review")
    static let reviewReminder = String(localized: "Review reminder")
    static let sendTest = String(localized: "Send test notification")
    static let reviewFooter = String(
        localized: "A daily nudge when captures are waiting. Snoozed items also notify when they come back."
    )
    static let testSent = String(
        localized: "Test notification sent. If nothing appears, allow notifications for Memry in Settings."
    )
    static let testDenied = String(
        localized: "Notifications are off for Memry. Allow them in Settings to get the review reminder."
    )
    static let images = String(localized: "Images")
    static let embedShort = String(localized: "Embedded")
    static let askWhenFiling = String(localized: "Ask when filing")
    static let imagesFooter = String(
        localized: """
        Embedded puts the image inside the linked note. File in the sidebar keeps it as its own file; \
        on this \(ThisDevice.noun) it is embedded.
        """
    )

    static func reviewTitle(_ count: Int) -> String {
        count == 1
            ? String(localized: "Time to review 1 item")
            : String(localized: "Time to review \(count) items")
    }
    static let reviewBody = String(localized: "Process today’s captures in one calm pass.")
    static let reviewTestTitle = String(localized: "Time to review your inbox")
    static let reviewTestBody = String(localized: "This is a test — your daily review reminders will look like this.")
    static func snoozeDueTitle(_ count: Int) -> String {
        count == 1 ? String(localized: "1 snoozed item") : String(localized: "\(count) snoozed items")
    }
    static func snoozeDueBody(_ count: Int) -> String {
        count == 1
            ? String(localized: "Your snoozed item is ready for review")
            : String(localized: "Your snoozed items are ready")
    }
}
