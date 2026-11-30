import Foundation

// #4930. The inbox copy the Inbox widget shares with the Inbox screen, declared
// here so the widget extension, which links no `MemryCore`, compiles it. Every
// other inbox string stays in the app's `InboxCopy*.swift` extensions.

enum InboxCopy {
    // MARK: Types (`type.*`)

    static func typeName(_ type: String) -> String {
        switch type {
        case "link": "Link"
        case "note": "Note"
        case "image": "Image"
        case "voice": "Voice"
        case "video": "Video"
        case "clip": "Clip"
        case "pdf": "PDF"
        case "social": "Social"
        case "reminder": "Reminder"
        default: type.capitalized
        }
    }

    /// The filter menu's plural labels (Paper 03).
    static func typePlural(_ type: String) -> String {
        switch type {
        case "link": "Links"
        case "note": "Notes"
        case "image": "Images"
        case "voice": "Voice"
        case "video": "Video"
        case "clip": "Clips"
        case "pdf": "PDFs"
        case "social": "Social"
        case "reminder": "Reminders"
        default: type.capitalized
        }
    }

    /// VoiceOver's name for a row: its type, then its title.
    static func itemAccessibility(type: String, title: String) -> String {
        "\(typeName(type)): \(title)"
    }

    static func toProcess(_ count: Int) -> String {
        count == 0 ? "Nothing to process" : "\(count) to process"
    }

    // MARK: Inbox Zero (`empty.*`, Paper 21)

    static let zeroTitle = "Inbox Zero"
}
