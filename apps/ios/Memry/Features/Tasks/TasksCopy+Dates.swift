import Foundation
import MemryCore

// TP044 / TP045. The date sheet's and the repeat sheet's words, mirroring
// desktop's `tasks.json` (`phaseF.componentsTasksDueDatePicker`,
// `…NaturalDateInput`, `…DatePickerContent`, `…RepeatPicker`,
// `…CustomRepeatDialog`, `…StopRepeatingDialog`, `…EditRepeatingTaskDialog`,
// `…TaskRepeatSection`, `…RepeatIndicator`) and `common.json` `recurrence.*`.
// English only (D1).

extension TasksCopy {
    // MARK: Date sheet

    static let dueDateTitle = String(localized: "Due date")
    static let startDateTitle = String(localized: "Start date")
    static let dateSuggestions = String(localized: "Suggestions")
    static let dateToday = String(localized: "Today")
    static let dateTomorrow = String(localized: "Tomorrow")
    static let dateThisWeekend = String(localized: "This Weekend")
    static let dateNextWeek = String(localized: "Next Week")
    static let naturalDatePlaceholder = String(localized: "Type a date... \"next friday\", \"dec 25\"")
    static let naturalDateLabel = String(localized: "Type a date in natural language")
    static let naturalDateSelect = String(localized: "Select")
    static let naturalDateNotUnderstood = String(localized: "Couldn't understand this date")
    static let pickADate = String(localized: "Pick a date")
    static let calendarToday = String(localized: "Today")
    static let calendarTodayHint = String(localized: "Selects today in the calendar")
    static let addTime = String(localized: "Add time")
    static let time = String(localized: "Time")
    static let clearTime = String(localized: "Clear time")
    static let removeDate = String(localized: "Remove date")
    static let noDate = String(localized: "No date")
    static let dateDone = String(localized: "Done")
    static let dateCancel = String(localized: "Cancel")

    static func acceptDateCompletion(_ phrase: String) -> String { String(localized: "Complete to \(phrase)") }

    static func suggestionLabel(_ kind: TaskDateSuggestion.Kind) -> String {
        switch kind {
        case .today: dateToday
        case .tomorrow: dateTomorrow
        case .weekend: dateThisWeekend
        case .nextWeek: dateNextWeek
        }
    }

    // MARK: Repeat sheet

    static let repeatTitle = String(localized: "Repeat")
    static let doesNotRepeat = String(localized: "Does not repeat")
    static let customRepeatRow = String(localized: "Custom...")
    static let customRepeatTitle = String(localized: "Custom Repeat")
    static let currentRepeat = String(localized: "Current")
    static let repeatFromTitle = String(localized: "Repeat from")
    static let repeatFromDue = String(localized: "Due date")
    static let repeatFromCompletion = String(localized: "Completion date")
    static let repeatSave = String(localized: "Save")
    static let repeatDone = String(localized: "Done")
    static let repeatCancel = String(localized: "Cancel")
    static let repeatFrequency = String(localized: "Frequency")
    static func repeatEveryCount(_ interval: Int64) -> String { String(localized: "Repeat every \(interval)") }

    static let repeatOnTheseDays = String(localized: "On these days")
    static let repeatOn = String(localized: "Repeat on")
    static let repeatMonthDay = String(localized: "Day", comment: "Repeat editor: Day [n] of the month")
    static let repeatOfTheMonth = String(localized: "of the month", comment: "Repeat editor: Day [n] of the month")
    static let repeatDayOfMonthPicker = String(
        localized: "Day (of the month)", comment: "Repeat editor: picker for the day number of a monthly rule"
    )
    static let repeatMonthThe = String(
        localized: "The", comment: "Repeat editor: The [first] [Monday] of the month"
    )
    static let repeatEnds = String(localized: "Ends")
    static let repeatEndsNever = String(localized: "Never")
    static let repeatEndsOnDate = String(localized: "On date", comment: "Repeat editor: the series ends on a date")
    static let repeatEndsAfter = String(localized: "After", comment: "Repeat editor: ends after [n] occurrences")
    static func repeatEndsAfterCount(_ count: Int64) -> String {
        String(localized: "After \(count) occurrences", comment: "Repeat editor: the series ends after n occurrences")
    }
    static let repeatPreview = String(localized: "Preview")
    static let repeatAndMore = String(localized: "… and more")
    /// `recurrence.repeats`: a stored rule this build cannot read.
    static let repeats = String(localized: "Repeats")

    static func repeatUnit(_ frequency: String, interval: Int64) -> String {
        if interval > 1 {
            return switch frequency {
            case "daily": String(localized: "days")
            case "weekly": String(localized: "weeks")
            case "monthly": String(localized: "months")
            default: String(localized: "years")
            }
        }
        return switch frequency {
        case "daily": String(localized: "day")
        case "weekly": String(localized: "week")
        case "monthly": String(localized: "month")
        default: String(localized: "year")
        }
    }

    /// VoiceOver value of the interval stepper, e.g. `3 days`.
    static func repeatIntervalValue(_ frequency: String, interval: Int64) -> String {
        if interval > 1 {
            return switch frequency {
            case "daily": String(localized: "\(interval) days")
            case "weekly": String(localized: "\(interval) weeks")
            case "monthly": String(localized: "\(interval) months")
            default: String(localized: "\(interval) years")
            }
        }
        return switch frequency {
        case "daily": String(localized: "\(interval) day")
        case "weekly": String(localized: "\(interval) week")
        case "monthly": String(localized: "\(interval) month")
        default: String(localized: "\(interval) year")
        }
    }

    static func repeatPreviewHeader(_ rule: RepeatRule) -> String {
        if rule.endType == "count", let count = rule.endCount, count > 0 {
            return String(localized: "\(count) occurrences:")
        }
        if rule.endType == "date", let end = rule.endDate {
            return String(localized: "Occurrences until \(shortDate(end)):")
        }
        return String(localized: "Next occurrences:")
    }

    /// `(1 of 10)` beside a preview date of a count-limited series.
    static func repeatPreviewIndex(_ index: Int, of total: Int64) -> String {
        String(localized: "(\(index) of \(total))")
    }

    /// The repeat indicator's tooltip line (`getRepeatProgress`).
    static func repeatProgress(done: Int64, total: Int64) -> String {
        String(localized: "\(done) of \(total) completed")
    }

    /// `buildRepeatInfoLine` (`task-repeat-section.tsx`).
    static func repeatInfoLine(_ rule: RepeatRule, repeatFrom: String?) -> String {
        let from = repeatFrom == "completion" ? repeatFromCompletion : repeatFromDue
        var parts = [String(localized: "From: \(from)")]
        if rule.endType == "never" {
            parts.append(String(localized: "Ends: Never"))
        } else if rule.endType == "date", let end = rule.endDate {
            parts.append(String(localized: "Ends: \(shortDate(end))"))
        } else if rule.endType == "count", let count = rule.endCount, count > 0 {
            parts.append(String(localized: "Ends: After \(count)x"))
        }
        parts.append(String(localized: "Done: \(rule.completedCount)x"))
        return parts.joined(separator: " | ")
    }

    static func repeatWeekdayToggle(_ day: Int, selected: Bool) -> String {
        selected ? String(localized: "\(dayNames[day]), selected") : dayNames[day]
    }

    // MARK: Recurrence labels (`getRepeatDisplayText`, `recurrence.*`)

    /// `DAY_NAMES`, Sunday first as the rule indexes them, in the user's
    /// language (`Sunday` ... `Saturday` in English).
    static var dayNames: [String] { weekdayCalendar.weekdaySymbols }
    /// `Sun` ... `Sat` in English.
    static var shortDayNames: [String] { weekdayCalendar.shortWeekdaySymbols }
    /// `S` ... `S` in English.
    static var veryShortDayNames: [String] { weekdayCalendar.veryShortWeekdaySymbols }
    /// `ORDINALS`: index 1...4, 5 = last.
    static let ordinals = [
        "",
        String(localized: "first", comment: "Repeat: the first [Monday] of the month"),
        String(localized: "second", comment: "Repeat: the second [Monday] of the month"),
        String(localized: "third", comment: "Repeat: the third [Monday] of the month"),
        String(localized: "fourth", comment: "Repeat: the fourth [Monday] of the month"),
        String(localized: "last", comment: "Repeat: the last [Monday] of the month")
    ]

    /// Gregorian, so index 0 is Sunday whatever the user's calendar.
    private static var weekdayCalendar: Calendar {
        var calendar = Calendar(identifier: .gregorian)
        calendar.locale = Calendar.current.locale
        return calendar
    }

    static func ordinal(_ week: Int64) -> String {
        ordinals.indices.contains(Int(week)) ? ordinals[Int(week)] : ""
    }

    static func dayName(_ day: Int64) -> String {
        dayNames.indices.contains(Int(day)) ? dayNames[Int(day)] : ""
    }

    /// English `getOrdinalSuffix`.
    static func ordinalSuffix(_ number: Int64) -> String {
        if (11 ... 13).contains(number % 100) { return "th" }
        switch number % 10 {
        case 1: return "st"
        case 2: return "nd"
        case 3: return "rd"
        default: return "th"
        }
    }

    /// `3rd`: the day of a monthly rule, in the user's language.
    private static func ordinalDay(_ number: Int64) -> String {
        let formatter = NumberFormatter()
        formatter.numberStyle = .ordinal
        formatter.locale = Calendar.current.locale
        return formatter.string(from: NSNumber(value: number)) ?? "\(number)"
    }

    static let everyWeekdayPreset = String(localized: "Every weekday (Mon-Fri)")

    static func everyYearOnDate(_ monthDay: String) -> String { String(localized: "Every year on \(monthDay)") }

    /// What a rule reads as, word for word desktop's `getRepeatDisplayText`.
    static func repeatSummary(_ rule: RepeatRule) -> String {
        let count = rule.interval
        switch rule.frequency {
        case "daily":
            return count == 1 ? String(localized: "Every day") : String(localized: "Every \(count) days")
        case "weekly":
            return weeklySummary(rule)
        case "monthly":
            if rule.monthlyType == "dayOfMonth", let day = rule.dayOfMonth, day != 0 {
                let nth = ordinalDay(day)
                return count == 1
                    ? String(localized: "Every month on the \(nth)", comment: "nth is an ordinal day, e.g. 3rd")
                    : String(
                        localized: "Every \(count) months on the \(nth)", comment: "nth is an ordinal day, e.g. 3rd"
                    )
            }
            if rule.monthlyType == "weekPattern", let week = rule.weekOfMonth, week != 0,
               let weekday = rule.dayOfWeekForMonth {
                let nth = ordinal(week), day = dayName(weekday)
                return count == 1
                    ? String(
                        localized: "Every month on the \(nth) \(day)", comment: "e.g. Every month on the first Monday"
                    )
                    : String(
                        localized: "Every \(count) months on the \(nth) \(day)",
                        comment: "e.g. Every 2 months on the first Monday"
                    )
            }
            return count == 1 ? String(localized: "Every month") : String(localized: "Every \(count) months")
        case "yearly":
            return count == 1 ? String(localized: "Every year") : String(localized: "Every \(count) years")
        default:
            return repeats
        }
    }

    private static func weeklySummary(_ rule: RepeatRule) -> String {
        let count = rule.interval
        guard let days = rule.daysOfWeek, !days.isEmpty else {
            return count == 1 ? String(localized: "Every week") : String(localized: "Every \(count) weeks")
        }
        if days.count == 5, [1, 2, 3, 4, 5].allSatisfy(days.contains) {
            return count == 1
                ? String(localized: "Every weekday") : String(localized: "Every \(count) weeks on weekdays")
        }
        if days.count == 2, days.contains(0), days.contains(6) {
            return count == 1
                ? String(localized: "Every weekend") : String(localized: "Every \(count) weeks on weekends")
        }
        let names = days.sorted().map { day in
            let names = days.count > 2 ? shortDayNames : dayNames
            return names.indices.contains(Int(day)) ? names[Int(day)] : ""
        }
        let list = names.joined(separator: ", ")
        return count == 1
            ? String(localized: "Every week on \(list)", comment: "list is weekday names, e.g. Monday, Friday")
            : String(localized: "Every \(count) weeks on \(list)", comment: "list is weekday names, e.g. Mon, Wed, Fri")
    }

    /// A preset's label (`getRepeatPresets`).
    static func repeatPresetLabel(_ preset: RepeatPreset) -> String {
        switch preset.kind {
        case .weekdays: everyWeekdayPreset
        case .yearly: everyYearOnDate(monthDay(preset.anchor))
        default: repeatSummary(preset.rule)
        }
    }

    // MARK: Stop / edit repeating dialogs

    static let stopRepeatingTitle = String(localized: "Stop Repeating")
    static let stopRepeatingKeep = String(localized: "Keep this task, stop future occurrences")
    static let stopRepeatingDelete = String(localized: "Delete this and all future occurrences")
    static let stopRepeatingAction = String(localized: "Stop repeating")

    static func stopRepeatingMessage(title: String, rule: RepeatRule?) -> String {
        let schedule = rule.map { repeatSummary($0).lowercased() } ?? String(localized: "on a schedule")
        return String(localized: "\"\(title)\" is set to repeat \(schedule). What would you like to do?")
    }

    static let editRepeatingTitle = String(localized: "Edit Repeating Task")
    static let editRepeatingMessage = String(localized: "You're editing a repeating task. Apply changes to:")
    static let editRepeatingOnlyThis = String(localized: "Only this occurrence")
    static let editRepeatingThisAndFuture = String(localized: "This and all future occurrences")
    static let repeatingDialogCancel = String(localized: "Cancel")

    // MARK: Formatting

    /// `Jan 5` (`formatDateShort`).
    static func shortDate(_ key: String) -> String {
        TaskDates.date(key)?.formatted(.dateTime.month(.abbreviated).day()) ?? key
    }

    /// `Wed, Jan 14` (`formatQuickOptionDate`).
    static func weekdayDate(_ key: String) -> String {
        TaskDates.date(key)?.formatted(.dateTime.weekday(.abbreviated).month(.abbreviated).day()) ?? key
    }

    /// `Wed, Jan 14, 2026`, a preview line.
    static func previewDate(_ key: String) -> String {
        TaskDates.date(key)?.formatted(.dateTime.weekday(.abbreviated).month(.abbreviated).day().year()) ?? key
    }

    /// `January 14`.
    static func monthDay(_ key: String) -> String {
        TaskDates.date(key)?.formatted(.dateTime.month(.wide).day()) ?? key
    }

    /// `Wednesday, January 14, 2026 · 9:00 AM`, the sheet's current choice.
    static func longDate(_ key: String?, time: String?) -> String {
        guard let key, let date = TaskDates.date(key) else { return noDate }
        let text = date.formatted(.dateTime.weekday(.wide).month(.wide).day().year())
        guard let time, let pretty = TaskDueLabel.prettyTime(time) else { return text }
        return String(localized: "\(text) · \(pretty)", comment: "A date, then its time")
    }
}
