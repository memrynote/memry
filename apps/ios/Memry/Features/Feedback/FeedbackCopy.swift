import Foundation

// Every sentence in-app feedback shows. Wording mirrors desktop's feedback
// dialog (`packages/i18n/src/locales/en/common.json`,
// `phaseF.componentsAppSidebar.feedback*`); the log lines are new copy.
enum FeedbackCopy {
    static let title = String(localized: "Send feedback")
    static let description = String(localized: """
        Tell us what's working, what's broken, or what you wish MemryNote did. \
        We read every message.
        """)
    static let placeholder = String(localized: "Your feedback…")
    static let email = String(localized: "Email (optional)")
    static let emailHint = String(localized: "We reply to every message. Add your email to hear back.")
    static let emailInvalid = String(localized: "Check the email address.")
    static let attachLogs = String(localized: "Attach diagnostic logs")
    static let logsFooter = String(localized: """
        This app's own log from recent launches: what it did, counts and error codes. \
        It never holds note text, titles, keys or your recovery phrase.
        """)
    static let previewLogs = String(localized: "Preview logs")
    static let logsTitle = String(localized: "Diagnostic logs")
    static let logsEmpty = String(localized: "Nothing has been logged yet.")
    static func logsSize(lines: Int, bytes: Int) -> String {
        let size = ByteCountFormatter.string(fromByteCount: Int64(bytes), countStyle: .file)
        return String(localized: "\(lines) lines · \(size) · sent exactly as shown")
    }

    static let whatGetsSent = String(localized: "What gets sent")
    static let sentMessage = String(localized: "Your message, exactly as you wrote it")
    static func sentEmailSignedIn(_ email: String?) -> String {
        guard let email else { return String(localized: "Your account email, so we can reply") }
        return String(localized: "Your account email (\(email)), so we can reply")
    }
    static let sentEmailOptional = String(localized: "Your email — only if you add it, and only so we can reply")
    static let sentVersion = String(localized: "App version, iOS version and \(ThisDevice.noun) model")
    static let sentPlan = String(localized: "Your plan (free, Plus, Pro or Believer)")
    static let sentLogs = String(localized: "The diagnostic logs, if you attach them")
    static let sentNote = String(localized: "Nothing else. Your notes stay on your device.")

    static let send = String(localized: "Send")
    static let sending = String(localized: "Sending…")
    static let sent = String(localized: "Thanks for the feedback!")
    static let unavailable = String(localized: "Feedback can't be sent until MemryNote has finished starting.")
    static let done = String(localized: "Done")
    static let generalFooter = String(
        localized: "Report a problem or an idea. You choose whether the diagnostic logs go with it."
    )
}
