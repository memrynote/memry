import Foundation

// #4927. The Journal widget's own copy and the gallery's sample page, which
// holds no vault text.

enum JournalWidgetCopy {
    static let name = String(localized: "Journal")
    static let description = String(localized: "Your streak, today's entry and the month you wrote.")
    /// Today's line when its preview is hidden.
    static let writtenToday = String(localized: "Written today")

    /// "Mon, Nov 30" over today's line.
    static func date(_ day: String) -> String {
        CalendarDates.start(of: day).formatted(.dateTime.weekday(.abbreviated).month(.abbreviated).day())
    }

    /// What VoiceOver reads for a day's dot or cell: "Monday, November 3, entry".
    static func cell(_ day: String, hasEntry: Bool) -> String {
        let date = CalendarDates.start(of: day).formatted(.dateTime.weekday(.wide).month(.wide).day())
        return hasEntry ? String(localized: "\(date), entry") : String(localized: "\(date), \(JournalCopy.noEntry)")
    }

    /// What VoiceOver reads for today's line: "Today, " and its text; a
    /// redacted preview reads as written.
    static func todayLabel(_ state: JournalTodayState, redacted: Bool) -> String {
        let text = state.isPreview && redacted ? writtenToday : state.text
        return String(localized: "\(CalendarCopy.today), \(text)")
    }

    /// The streak and the best, "12-day streak, best 21".
    static func streakAndBest(_ page: JournalWidgetPage) -> String {
        String(localized: "\(JournalCopy.streak(page.streak)), \(JournalCopy.best(page.longest))")
    }

    /// The gallery's sample entry, in the widget's own words.
    static let samplePreview = String(
        localized: "Slow morning, a long walk by the water, and the book finally finished."
    )
}

extension JournalWidgetPage {
    /// The gallery's preview and the placeholder: a twelve-day streak and
    /// most days of the last four weeks written.
    static func sample(now: Date = .now, weekStartsOn: Int = 1) -> JournalWidgetPage {
        let today = CalendarDates.key(now)
        var entries: [String: JournalSnapshot.Entry] = [:]
        for offset in 1 ... 40 {
            let level = [2, 3, 1, 4, 2, 0, 3][offset % 7]
            guard level > 0 else { continue }
            entries[CalendarDates.addDays(today, -offset)] = JournalSnapshot.Entry(
                level: level, preview: nil, body: .present
            )
        }
        entries[today] = JournalSnapshot.Entry(level: 3, preview: JournalWidgetCopy.samplePreview, body: .present)
        return JournalWidgetPage(
            today: today, streak: 5, longest: 21, entries: entries, vaultId: "sample", showContent: true,
            weekStartsOn: weekStartsOn
        )
    }
}
