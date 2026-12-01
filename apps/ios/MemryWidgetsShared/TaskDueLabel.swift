import Foundation
import SwiftUI

// #4923. The due label and the local calendar keys every task surface shares,
// the Tasks page and the widgets alike. No `MemryCore` here: the widget
// extension compiles this file.

/// How a due date reads, and its urgency (`formatDueDate`).
struct TaskDueLabel: Equatable {
    enum Tone: Equatable { case overdue, today, tomorrow, upcoming, later, done }

    /// The day and the time, e.g. "Tomorrow 10:00".
    let text: String
    let tone: Tone
    /// The day alone ("Today", "Sep 20").
    let day: String
    /// The time alone, when the task has one.
    let time: String?

    /// - Parameters:
    ///   - date: the stored `YYYY-MM-DD` (or timestamp) due date.
    ///   - time: `HH:MM`, shown when present.
    ///   - today: the user's `YYYY-MM-DD`.
    static func make(date: String, time: String?, today: String, isDone: Bool) -> TaskDueLabel? {
        guard let due = TaskDates.date(date), let now = TaskDates.date(today) else { return nil }
        let calendar = Calendar(identifier: .gregorian)
        let days = calendar.dateComponents([.day], from: now, to: due).day ?? 0
        let day: String
        let tone: Tone
        switch days {
        case ..<(-1):
            day = due.formatted(.dateTime.month(.abbreviated).day())
            tone = .overdue
        case -1:
            day = TasksCopy.dueYesterday
            tone = .overdue
        case 0:
            day = TasksCopy.rowToday
            tone = .today
        case 1:
            day = TasksCopy.rowTomorrow
            tone = .tomorrow
        case 2 ... 6:
            day = due.formatted(.dateTime.weekday(.wide))
            tone = .upcoming
        default:
            let sameYear = calendar.component(.year, from: due) == calendar.component(.year, from: now)
            day = sameYear
                ? due.formatted(.dateTime.month(.abbreviated).day())
                : due.formatted(.dateTime.month(.abbreviated).day().year())
            tone = .later
        }
        let pretty = time.flatMap(prettyTime)
        let text = pretty.map { "\(day) \($0)" } ?? day
        return TaskDueLabel(text: text, tone: isDone ? .done : tone, day: day, time: pretty)
    }

    /// What a row shows when the screen already names the day (a Today or
    /// Tomorrow group, or the Today and Tomorrow views): the time, or nothing.
    func text(omittingDay: Bool) -> String? {
        omittingDay ? time : text
    }

    /// `14:30` as the user's clock shows it.
    static func prettyTime(_ time: String) -> String? {
        let parts = time.split(separator: ":").compactMap { Int($0) }
        guard parts.count >= 2 else { return nil }
        var components = DateComponents()
        components.hour = parts[0]
        components.minute = parts[1]
        guard let date = Calendar(identifier: .gregorian).date(from: components) else { return nil }
        return date.formatted(date: .omitted, time: .shortened)
    }

    var color: Color {
        switch tone {
        case .overdue: Tokens.Task.dueOverdue.color
        case .today: Tokens.Task.dueToday.color
        case .tomorrow: Tokens.Task.dueTomorrow.color
        case .upcoming: Tokens.Task.dueUpcoming.color
        case .later, .done: Tokens.Text.tertiary.color
        }
    }
}

/// Local calendar conversions every task screen shares.
enum TaskDates {
    private static func formatter(_ format: String, zone: TimeZone = .current) -> DateFormatter {
        let formatter = DateFormatter()
        formatter.calendar = Calendar(identifier: .gregorian)
        formatter.locale = Locale(identifier: "en_US_POSIX")
        formatter.timeZone = zone
        formatter.dateFormat = format
        return formatter
    }

    static func localInstant(_ date: Date, zone: TimeZone = .current) -> String {
        formatter("yyyy-MM-dd'T'HH:mm:ss", zone: zone).string(from: date)
    }

    /// A Tasks-page query's `now`: the wall clock in `zone` with its UTC
    /// offset, `YYYY-MM-DDTHH:MM:SS±HH:MM`. The core reads the UTC
    /// `completedAt` on that day (#6189).
    static func queryInstant(_ date: Date, zone: TimeZone = .current) -> String {
        formatter("yyyy-MM-dd'T'HH:mm:ssxxx", zone: zone).string(from: date)
    }

    /// The `YYYY-MM-DD` of `date` in `zone`.
    static func key(_ date: Date, zone: TimeZone = .current) -> String {
        formatter("yyyy-MM-dd", zone: zone).string(from: date)
    }

    /// A stored `YYYY-MM-DD` (or a timestamp's day) as a local date.
    static func date(_ key: String) -> Date? {
        formatter("yyyy-MM-dd").date(from: String(key.prefix(10)))
    }

    /// An instant as desktop writes one (`toISOString`).
    static func iso(_ date: Date) -> String {
        date.formatted(
            Date.ISO8601FormatStyle(includingFractionalSeconds: true, timeZone: TimeZone(secondsFromGMT: 0) ?? .gmt)
        )
    }
}
