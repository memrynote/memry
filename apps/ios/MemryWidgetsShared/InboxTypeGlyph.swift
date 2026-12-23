import Foundation

// #4930. The capture type's symbol, shared by the Inbox screen and the Inbox
// widget. The colour is `Tokens.Inbox.type(_:)`.

/// The SF Symbol for a capture type (desktop `InboxTypeIcon`'s lucide set).
enum InboxTypeGlyph {
    static func symbol(_ type: String) -> String {
        switch type {
        case "link": "link"
        case "note": "doc.text"
        case "image": "photo"
        case "voice": "mic"
        case "video": "video"
        case "clip": "scissors"
        case "pdf": "doc.richtext"
        case "social": "at"
        case "reminder": "bell"
        default: "doc.text"
        }
    }
}
