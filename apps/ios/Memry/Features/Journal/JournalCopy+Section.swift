import Foundation

// JP050, JP052. The Day section's words (Paper J01, J03, J10: "Due today",
// "Due Sep 21", "2 overdue"; desktop `journal.json` `count.overdue`) and the
// cross-tab rows that open a day.

extension JournalCopy {
    enum Section {
        static let dueToday = String(localized: "Due today")

        /// "Due Sep 21" for a `YYYY-MM-DD` key.
        static func due(on date: String) -> String {
            JournalCopy.dueOn(JournalCopy.shortDayLabel(date))
        }

        /// The header's count, as VoiceOver reads it.
        static func taskCount(_ count: Int) -> String {
            count == 1 ? String(localized: "1 task") : String(localized: "\(count) tasks")
        }

        /// desktop `count.overdue`.
        static func overdue(_ count: Int) -> String { JournalCopy.overdue(count) }

        static let overdueHint = String(localized: "Opens Tasks")
    }

    /// The label a journal row carries outside the tab (search, backlinks).
    static let journalKind = String(localized: "Journal", comment: "Label for an item that is a journal day")
    static let openInJournal = String(localized: "Opens the day in Journal")
}
