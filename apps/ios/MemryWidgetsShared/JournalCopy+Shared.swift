import Foundation

// #4927. The journal copy the Journal widget shares with the journal screens,
// declared here so the widget extension, which links no `MemryCore`, compiles
// it. Every other journal string stays in the app's `JournalCopy*.swift`.

enum JournalCopy {
    // MARK: Placeholders (journal.json `editor.placeholder.*`)

    static let placeholderToday = String(localized: "What's on your mind today...")

    // MARK: Month and Year (journal.json `empty.*`, `count.*`)

    static let noEntry = String(localized: "No entry")
    static let notOnThisPhone = String(localized: "Not on this \(ThisDevice.noun) yet")

    static func streak(_ count: Int) -> String {
        String(localized: "\(count)-day streak")
    }

    static func best(_ count: Int) -> String {
        String(localized: "best \(count)", comment: "The longest journal streak, after the current one")
    }
}
