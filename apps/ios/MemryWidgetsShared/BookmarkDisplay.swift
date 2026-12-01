import Foundation

// #4928. How a bookmark is drawn, shared by the Notes root's Bookmarks rows
// (`BookmarkRow`) and the Notes widget.

enum BookmarkDisplay {
    /// A journal day is named by its date, as the Journal tab names it.
    static func journalTitle(_ date: String) -> String {
        let parser = DateFormatter()
        parser.calendar = Calendar(identifier: .gregorian)
        parser.locale = Locale(identifier: "en_US_POSIX")
        parser.dateFormat = "yyyy-MM-dd"
        return parser.date(from: date)?.formatted(date: .long, time: .omitted) ?? date
    }

    /// Desktop's `bookmarkIcon`, in SF Symbols.
    static func symbol(for itemType: String) -> String {
        switch itemType {
        case "journal": "calendar"
        case "task": "checkmark.square"
        case "folder": "folder"
        case "tag": "number"
        default: "doc"
        }
    }
}
