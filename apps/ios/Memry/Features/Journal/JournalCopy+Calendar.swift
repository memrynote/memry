import Foundation

// JP042–JP044. The words the title menu, Go to date, Month (J05) and Year
// (J06) say beyond `JournalCopy`: the subtitles, the go-to-date sheet and the
// VoiceOver sentences of JP057.

extension JournalCopy {
    /// The dot between subtitle parts ("2026 · 17 entries").
    static let subtitleSeparator = " · "

    // MARK: Title menu (J04)

    /// "September 2026", the Month row's title.
    static func monthAndYear(year: Int, month: Int) -> String {
        let key = JournalDates.firstOfMonth(year: year, month: month)
        return JournalDates.display(key) { $0.month(.wide).year() } ?? monthName(month)
    }

    // MARK: Go to date

    static let goToDateTitle = String(localized: "Go to date")
    static let goToDateConfirm = String(localized: "Go to this date")
    static let goToDateCancel = String(localized: "Cancel")
    static let goToDatePicker = String(localized: "Date", comment: "Date picker label")

    // MARK: Move to journal

    static let moveToJournalTitle = String(localized: "Move to journal")
    static let moveToJournalConfirm = String(localized: "Move to this date")
    static let moveToJournalQuickPicks = String(localized: "Quick picks")
    static let moveToJournalNextWeek = String(localized: "Next week")
    static let moveToJournalAlreadyHere = String(localized: "This item is already on this day.")

    static func movedToDay(_ date: String) -> String {
        String(localized: "Moved to \(shortDayLabel(date))")
    }

    /// "Sep 24".
    static func shortDayLabel(_ date: String) -> String {
        JournalDates.display(date) { $0.month(.abbreviated).day() } ?? date
    }

    // MARK: Month (J05)

    /// "Thursday 24, entry, Slept well…" (JP057).
    static func monthRowAccessibility(weekday: String, day: Int, status: String) -> String {
        String(localized: "\(weekday) \(day), \(status)", comment: "VoiceOver: weekday, day of month, entry status")
    }

    static let entryAccessibility = String(localized: "entry", comment: "VoiceOver: the day has a journal entry")
    static let openDayHint = String(localized: "Opens this day")

    // MARK: Year (J06)

    /// "September, 17 days" (JP057).
    static func yearCardAccessibility(month: Int, entryCount: Int) -> String {
        String(localized: "\(monthName(month)), \(days(entryCount))", comment: "VoiceOver: month, days with entries")
    }

    static let currentMonth = String(localized: "Current month")
    static let openMonthHint = String(localized: "Opens this month")
}
