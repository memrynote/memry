import Foundation

// #4930. The inbox copy the Inbox widget shares with the Inbox screen, declared
// here so the widget extension, which links no `MemryCore`, compiles it. Every
// other inbox string stays in the app's `InboxCopy*.swift` extensions.

enum InboxCopy {
    // MARK: Types (`type.*`)

    static func typeName(_ type: String) -> String {
        switch type {
        case "link": String(localized: "Link", comment: "Inbox item type")
        case "note": String(localized: "Note", comment: "Inbox item type")
        case "image": String(localized: "Image", comment: "Inbox item type")
        case "voice": String(localized: "Voice", comment: "Inbox item type")
        case "video": String(localized: "Video", comment: "Inbox item type")
        case "clip": String(localized: "Clip", comment: "Inbox item type")
        case "pdf": String(localized: "PDF", comment: "Inbox item type")
        case "social": String(localized: "Social", comment: "Inbox item type")
        case "reminder": String(localized: "Reminder", comment: "Inbox item type")
        default: type.capitalized
        }
    }

    /// The filter menu's plural labels (Paper 03).
    static func typePlural(_ type: String) -> String {
        switch type {
        case "link": String(localized: "Links", comment: "Inbox item type")
        case "note": String(localized: "Notes", comment: "Inbox item type")
        case "image": String(localized: "Images", comment: "Inbox item type")
        case "voice": String(localized: "Voice", comment: "Inbox item type")
        case "video": String(localized: "Video", comment: "Inbox item type")
        case "clip": String(localized: "Clips", comment: "Inbox item type")
        case "pdf": String(localized: "PDFs", comment: "Inbox item type")
        case "social": String(localized: "Social", comment: "Inbox item type")
        case "reminder": String(localized: "Reminders", comment: "Inbox item type")
        default: type.capitalized
        }
    }

    /// VoiceOver's name for a row: its type, then its title.
    static func itemAccessibility(type: String, title: String) -> String {
        String(localized: "\(typeName(type)): \(title)")
    }

    static func toProcess(_ count: Int) -> String {
        count == 0 ? String(localized: "Nothing to process") : String(localized: "\(count) to process")
    }

    // MARK: Inbox Zero (`empty.*`, Paper 21)

    static let zeroTitle = String(localized: "Inbox Zero")
}
