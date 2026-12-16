import Foundation

// JP046. The reminder screens' words beyond `JournalCopy`'s reminder block
// (J07, J08, J13; desktop `journal.json` `reminder.*`).

extension JournalCopy {
    /// A preset or reminder row's time: "Thu, Oct 1 · 09:00".
    static func reminderWhen(day: String, time: String) -> String {
        String(localized: "\(day) · \(time)", comment: "Reminder date · time")
    }

    /// Desktop's bell tooltip (`reminder.tooltip`, `reminder.tooltipMore`),
    /// read by VoiceOver on an active bell.
    static func reminderTooltip(_ date: String) -> String { String(localized: "Reminder: \(date)") }
    static func reminderTooltipMore(_ date: String, more: Int) -> String {
        String(localized: "Reminder: \(date) (+\(more) more)")
    }

    // MARK: J08 sheet

    static let reminderDate = String(localized: "Date", comment: "Reminder field label: date")
    static let reminderTime = String(localized: "Time", comment: "Reminder field label: time")
    static let reminderNote = String(
        localized: "reminder.field.note", defaultValue: "Note",
        comment: "Reminder field label: an optional remark on the reminder, not a vault note"
    )
    static let reminderNoteOptional = String(localized: "Optional", comment: "Placeholder: the note is optional")
    static let reminderSave = String(localized: "Save reminder")
    static let reminderSwipeHint = String(localized: "Swipe the reminder to delete it.")
    static let reminderSnoozedState = String(localized: "Snoozed", comment: "Reminder status")

    /// J08 footer: the one-reminder rule and the swipe hint.
    static var reminderSheetFooter: String {
        String(localized: "\(oneReminderRule) \(reminderSwipeHint)", comment: "Two sentences in a row")
    }

    // MARK: J13 notification

    /// The notification body's date: "Thursday, September 24" (long
    /// weekday, month, day; no year). `nil` for a key that is not a day.
    static func notificationLongDate(_ key: String) -> String? {
        JournalDates.display(key) { $0.weekday(.wide).month(.wide).day() }
    }
}
