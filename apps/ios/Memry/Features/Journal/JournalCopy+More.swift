import Foundation

// JP047, the Day page's More menu. The item titles are desktop's
// (`JournalCopy.findInPage`, `.export`, `.journalSettings`); the rest match the
// note page's menu, which is where desktop has them.
extension JournalCopy {
    static let exportAccessibilityLabel = String(localized: "Export this day as a text file")
    static let share = String(localized: "Share", comment: "Menu item: share this day")
    static let backlinks = String(localized: "Backlinks")
    static let reminder = String(localized: "Reminder", comment: "Menu item: set a reminder")
    static let addToFavorites = String(localized: "Add to favorites")
    static let removeFromFavorites = String(localized: "Remove from favorites")
    static let deleteDay = String(localized: "Delete entry")
    static let deleteDayTitle = String(localized: "Delete this day's entry?")
    static let deleteDayMessage = String(localized: "It will be removed from every device signed in to this vault.")
    static let keep = String(localized: "Keep", comment: "Button: keep the entry, do not delete")
}
