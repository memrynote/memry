import Foundation

// #4351, #4380. The Day Panel's words, also the Journal rail's: the mini
// calendar, the day's agenda (desktop `journal.json` `dayTimeline.*`,
// `section.tasks`) and On this day (`pastYears.*`).

extension JournalCopy {
    enum Rail {
        /// Desktop `common.json` `dayPanel`.
        static let label = String(localized: "Day Panel")
        static let show = String(localized: "Show Day Panel")
        static let hide = String(localized: "Hide Day Panel")

        // MARK: Mini calendar

        static let previousMonth = String(localized: "Previous month")
        static let nextMonth = String(localized: "Next month")

        /// "Thursday, September 24, entry" for a calendar cell.
        static func dayCell(_ date: String, hasEntry: Bool) -> String {
            let spoken = JournalDates.display(date) { $0.weekday(.wide).month(.wide).day() } ?? date
            guard hasEntry else { return spoken }
            let entry = JournalCopy.entryAccessibility
            return String(localized: "\(spoken), \(entry)", comment: "VoiceOver: calendar day, has an entry")
        }

        // MARK: Agenda

        static let schedule = String(localized: "Day schedule")
        static let allDay = String(localized: "All day", comment: "Agenda: an event that lasts the whole day")
        static let noSchedule = String(localized: "Nothing scheduled")
        static let openEvent = String(localized: "Opens it in Calendar")

        // MARK: On this day

        static let onThisDay = String(localized: "On this day")

        /// `pastYears.count`.
        static func otherYears(_ count: Int) -> String {
            count == 1 ? String(localized: "1 other year") : String(localized: "\(count) other years")
        }

        /// How far `entry` is from the `shown` day (desktop
        /// `journal-past-years.tsx`): "Today" when it is today.
        static func sameDayDistance(_ entry: String, shown: String, today: String) -> String {
            guard entry != today else { return JournalCopy.today }
            return yearsAway(JournalDates.yearMonth(shown).year - JournalDates.yearMonth(entry).year)
        }

        /// `pastYears.yearsAgo` / `yearsLater`.
        private static func yearsAway(_ years: Int) -> String {
            switch years {
            case 1: String(localized: "1 year ago")
            case 2...: String(localized: "\(years) years ago")
            case -1: String(localized: "1 year later")
            default: String(localized: "\(-years) years later")
            }
        }

        static let sameDayLoadError = String(localized: "Couldn't load this day from other years.")
    }
}
