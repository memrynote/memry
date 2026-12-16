import Foundation

// JP032. The words the journal screens say, after desktop's
// `packages/i18n/src/locales/en/journal.json`, `settings.json` `journal.*`
// and `inbox.json` `reminder.presets.*`. Where a J-artboard and desktop
// differ, desktop's wording wins (D1). Localized through the String Catalog,
// as the other `*Copy.swift` files are; per-screen additions go in
// `JournalCopy+<Screen>.swift`. The words the Journal widget shares are in
// `MemryWidgetsShared/JournalCopy+Shared.swift`.

extension JournalCopy {
    static let title = String(localized: "Journal")
    static let loading = String(localized: "Opening the journal")
    static let tryAgain = String(localized: "Try again")
    static let dismiss = String(localized: "Dismiss")

    // MARK: Dates (journal.json `date.*`)

    static let today = String(localized: "Today", comment: "Relative date label: the current day")
    static let yesterday = String(localized: "Yesterday")
    static let tomorrow = String(localized: "Tomorrow")
    static let future = String(localized: "Future", comment: "Journal section label: days after today")

    /// The system's names in the user's locale (en-US: "Sunday", "Sun",
    /// "January", "Jan"), standalone forms for a name shown on its own.
    private static var symbols: Calendar {
        var calendar = Calendar(identifier: .gregorian)
        calendar.locale = .current
        return calendar
    }

    static var weekdays: [String] { symbols.standaloneWeekdaySymbols }
    static var weekdaysShort: [String] { symbols.shortStandaloneWeekdaySymbols }
    static var months: [String] { symbols.standaloneMonthSymbols }
    static var monthsShort: [String] { symbols.shortStandaloneMonthSymbols }

    /// Month name, 1-12.
    static func monthName(_ month: Int) -> String {
        months[max(0, min(11, month - 1))]
    }

    static func monthShort(_ month: Int) -> String {
        monthsShort[max(0, min(11, month - 1))]
    }

    /// Weekday name, 0 = Sunday.
    static func weekdayName(_ weekday: Int) -> String {
        weekdays[((weekday % 7) + 7) % 7]
    }

    static func weekdayShort(_ weekday: Int) -> String {
        weekdaysShort[((weekday % 7) + 7) % 7]
    }

    /// A month grid's column head, 0 = Sunday: the short name's first two
    /// characters ("Mo"). Where those do not tell the week's days apart
    /// (Hebrew's all begin "יו"), the very short name ("א׳"), then the short one.
    static func weekdayHead(_ weekday: Int) -> String {
        weekdayHeads[((weekday % 7) + 7) % 7]
    }

    private static let weekdayHeads: [String] = {
        let heads = weekdaysShort.map { String($0.prefix(2)) }
        if Set(heads).count == heads.count { return heads }
        let veryShort = symbols.veryShortStandaloneWeekdaySymbols
        return Set(veryShort).count == veryShort.count ? veryShort : weekdaysShort
    }()

    /// The weekday line's relative part: "Today", "Yesterday", "Tomorrow",
    /// "3 days ago", "in 3 days" (J10's "Monday · 3 days ago").
    static func relative(days: Int) -> String {
        switch days {
        case 0: today
        case -1: yesterday
        case 1: tomorrow
        case ..<0: String(localized: "\(-days) days ago")
        default: String(localized: "in \(days) days")
        }
    }

    // MARK: Placeholders (journal.json `editor.placeholder.*`)

    static let placeholderPast = String(localized: "Reflect on this day...")
    static let placeholderFuture = String(localized: "What are you planning...")

    // MARK: Navigation (journal.json `nav.*`, `action.*`)

    static let previousDay = String(localized: "Previous day")
    static let nextDay = String(localized: "Next day")
    static let previousMonth = String(localized: "Previous month")
    static let nextMonth = String(localized: "Next month")
    static let previousYear = String(localized: "Previous year")
    static let nextYear = String(localized: "Next year")
    static let goToToday = String(localized: "Go to Today")
    static let goToYearView = String(localized: "Go to year view")
    static let month = String(localized: "Month", comment: "Menu item: open the month view")
    static let year = String(localized: "Year", comment: "Menu item: open the year view")
    static let goToDate = String(localized: "Go to date…")
    static let moreOptions = String(localized: "More options")
    static let findInPage = String(localized: "Find in page")
    static let export = String(localized: "Export…", comment: "Menu item: export this day")
    static let journalSettings = String(localized: "Journal Settings")
    static let fullWidth = String(localized: "Full width")

    // MARK: Month and Year (journal.json `empty.*`, `count.*`)

    static let daysWithEntries = String(localized: "days with entries")
    static let charactersWritten = String(localized: "characters written")

    static func entries(_ count: Int) -> String {
        count == 1 ? String(localized: "1 entry") : String(localized: "\(count) entries")
    }

    static func days(_ count: Int) -> String {
        count == 1 ? String(localized: "1 day") : String(localized: "\(count) days")
    }

    /// Desktop's Year totals: thousands as "318k" (`phaseF…k`).
    static func thousands(_ value: UInt64) -> String {
        value >= 1000 ? String(localized: "\(value / 1000)k", comment: "Thousands, abbreviated") : "\(value)"
    }

    // MARK: Stats footer (journal.json `stats.*`)

    static let lessThanOneMinute = String(localized: "< 1 min")

    static func words(_ count: UInt64) -> String { String(localized: "\(count) words") }
    static func characters(_ count: UInt64) -> String { String(localized: "\(count) characters") }
    static func minutes(_ count: Int) -> String {
        String(localized: "\(count) min", comment: "Reading time in minutes")
    }

    static func read(_ time: String) -> String {
        String(localized: "\(time) read", comment: "Reading time, e.g. 1 min read")
    }

    static func modified(_ date: String) -> String { String(localized: "Modified \(date)") }

    // MARK: Day section (journal.json `section.*`, `empty.*`, `count.*`)

    static let dueToday = String(localized: "Due today")
    static func dueOn(_ date: String) -> String {
        String(localized: "Due \(date)", comment: "Task due date, e.g. Due Sep 21")
    }

    static let tasksFromThisDay = String(localized: "Tasks from this day")
    static func overdue(_ count: Int) -> String { String(localized: "\(count) overdue") }

    // MARK: Reminders (journal.json `reminder.*`, inbox.json presets)

    static let setToRevisit = String(localized: "Set reminder to revisit")
    static let hasReminders = String(localized: "Has reminders")
    static let reminderMenuTitle = String(localized: "Remind me to revisit this day")
    static let pickDateAndTime = String(localized: "Pick date & time…")
    static let presetInOneWeek = String(localized: "In 1 Week")
    static let presetInOneMonth = String(localized: "In 1 Month")
    static let presetInThreeMonths = String(localized: "In 3 Months")
    static let presetInOneYear = String(localized: "In 1 Year")
    static let reminderSet = String(localized: "Reminder set for this journal entry")
    static let reminderUpdated = String(localized: "Reminder updated")
    static let reminderDeleted = String(localized: "Reminder deleted")
    static let reminderDismissed = String(localized: "Reminder dismissed")
    static let reminderSnoozed = String(localized: "Reminder snoozed")
    static let scheduledForThisDay = String(localized: "Scheduled for this day")
    static let changeReminder = String(localized: "Change reminder")
    static let remindMe = String(localized: "Remind me")
    static let oneReminderRule = String(localized: """
        A day keeps one reminder, as on your other devices: saving moves the scheduled one. \
        The notification shows the date only, never what you wrote.
        """)

    /// D8: the notification never carries entry text.
    static let notificationTitle = String(localized: "Journal reminder")
    static func notificationBody(longDate: String) -> String { String(localized: "Revisit \(longDate)") }

    // MARK: Export (journal.json `export.noteTitle`)

    /// "Journal - September 24, 2026".
    static func exportTitle(month: Int, day: Int, year: Int) -> String {
        let name = symbols.monthSymbols[max(0, min(11, month - 1))]
        // The year as ungrouped text ("2.099" otherwise), in the locale's digits like the day.
        let yearText = year.formatted(.number.grouping(.never))
        return String(
            localized: "Journal - \(name) \(day), \(yearText)",
            comment: "Exported journal day title: month name, day, year (desktop export.noteTitle)"
        )
    }

    // MARK: Settings (settings.json `journal.*`)

    static let settingsDefaultTemplate = String(localized: "Default Template")
    static let settingsTemplate = String(localized: "Template", comment: "Settings row label: the journal template")
    static let settingsTemplateDescription = String(localized: "New entries start with this template")
    static let settingsTemplateNone = String(localized: "None", comment: "Template picker option: no template")
    static let settingsUnknownTemplate = String(localized: "Unknown template")
    static let settingsWeekdayGroup = String(localized: "Per-Day Templates")
    static let settingsWeekdayInherit = String(localized: "Use default")
    static func settingsWeekdayInheritWith(_ name: String) -> String {
        String(localized: "Default · \(name)", comment: "Weekday template: inherits the default template")
    }
    static let settingsWeekdayInheritNone = String(localized: "Default · none")
    static let settingsWeekdayMissing = String(localized: "Deleted template")
    static func settingsWeekdaySummary(_ count: Int) -> String {
        String(localized: "\(count) of 7 set", comment: "Weekdays with their own template")
    }
    static let settingsFooterGroup = String(localized: "Footer", comment: "Settings section header: the page footer")
    static let settingsShowStatsFooter = String(localized: "Show Stats Footer")
    static let settingsShowStatsFooterDescription = String(localized: "Word count, reading time, timestamps")
}
