import Foundation

// JP040, JP041, JP051. The Day page's words: the date header, the placeholder
// choice, the "Today" capsule, the stats footer line and the
// keyboard shortcut titles. Desktop wording (`journal.json`) where desktop
// has the string (D1).

extension JournalCopy {
    // MARK: Date header (J01, J10)

    /// Weekday, 0 = Sunday, of a `YYYY-MM-DD` key.
    static func weekday(of date: String) -> Int {
        guard let day = JournalDates.date(date) else { return 0 }
        return JournalDates.calendar.component(.weekday, from: day) - 1
    }

    /// The line above the title: "Thursday" on today (the TODAY badge says
    /// the rest), "Monday · 3 days ago" off today (J10).
    static func weekdayLine(date: String, today: String) -> String {
        let name = weekdayName(weekday(of: date))
        let offset = JournalDates.days(from: today, to: date)
        guard offset != 0 else { return name }
        let distance = relative(days: offset)
        return String(localized: "\(name) · \(distance)", comment: "Weekday · relative day: Monday · 3 days ago")
    }

    /// The serif title: "September 24".
    static func dayTitle(_ date: String) -> String {
        JournalDates.display(date) { $0.month(.wide).day() } ?? date
    }

    /// The inline navigation title after scroll: "Thu, Sep 24" (J03).
    static func inlineTitle(_ date: String) -> String {
        JournalDates.display(date) { $0.weekday(.abbreviated).month(.abbreviated).day() } ?? date
    }

    /// VoiceOver reads the header as one heading:
    /// "Thursday, September 24, 2099, Today".
    static func headerLabel(date: String, today: String) -> String {
        let base = JournalDates.display(date) { $0.weekday(.wide).month(.wide).day().year() } ?? date
        let distance = relative(days: JournalDates.days(from: today, to: date))
        return String(localized: "\(base), \(distance)", comment: "VoiceOver: full date, relative day")
    }

    static let todayBadge = String(localized: "TODAY", comment: "Badge on the current day")
    static let titleMenuHint = String(localized: "Opens Month, Year and Go to date")

    // MARK: Placeholder (journal.json `editor.placeholder.*`)

    /// Desktop picks the placeholder by the day's place relative to today.
    static func placeholder(date: String, today: String) -> String {
        let offset = JournalDates.days(from: today, to: date)
        if offset == 0 { return placeholderToday }
        return offset < 0 ? placeholderPast : placeholderFuture
    }

    static let firstLineLabel = String(localized: "Write in this day")
    static let loadingDay = String(localized: "Opening this day")

    // MARK: Navigation (J10)

    static let backToMonth = String(localized: "Back to month")

    // MARK: Stats footer (journal.json `stats.*`, `count.*`)

    /// Desktop reads at 200 words a minute, rounds up, and says "< 1 min"
    /// only for an empty entry (`journal-stats-footer.tsx`).
    static func readingTime(words: UInt64) -> String {
        let minutes = Int((words + 199) / 200)
        return minutes < 1 ? lessThanOneMinute : self.minutes(minutes)
    }

    /// Desktop's modified label: the modified instant (else the created one)
    /// as a medium date, "—" when the payload carried neither.
    static func modifiedDate(modifiedAt: Int64?, createdAt: Int64?) -> String {
        guard let milliseconds = modifiedAt ?? createdAt else { return "—" }
        return Date(timeIntervalSince1970: Double(milliseconds) / 1000)
            .formatted(.dateTime.month(.abbreviated).day().year())
    }

    /// "142 words · 812 characters · 1 min read · Modified Sep 24, 2099".
    static func statsLine(words: UInt64, characters: UInt64, modifiedAt: Int64?, createdAt: Int64?) -> String {
        let wordCount = self.words(words)
        let characterCount = self.characters(characters)
        let time = read(readingTime(words: words))
        let edited = modified(modifiedDate(modifiedAt: modifiedAt, createdAt: createdAt))
        return String(
            localized: "\(wordCount) · \(characterCount) · \(time) · \(edited)",
            comment: "Stats footer line"
        )
    }

    static let documentStatistics = String(localized: "Document statistics")
}
