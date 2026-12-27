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
        make(
            date: date,
            time: time,
            today: today,
            isDone: isDone,
            locale: .current,
            timeZone: .current,
            calendar: .current
        )
    }

    /// Locale-, time-zone-, and calendar-parameterized entry point shared by
    /// `make(date:time:today:isDone:)` and unit tests verifying formatting
    /// parity across locales, time zones, and DST boundaries.
    static func make(
        date: String,
        time: String?,
        today: String,
        isDone: Bool,
        locale: Locale,
        timeZone: TimeZone,
        calendar: Calendar
    ) -> TaskDueLabel? {
        TaskDateCache.shared.dueLabel(
            date: date,
            time: time,
            today: today,
            isDone: isDone,
            locale: locale,
            timeZone: timeZone,
            calendar: calendar
        )
    }

    /// What a row shows when the screen already names the day (a Today or
    /// Tomorrow group, or the Today and Tomorrow views): the time, or nothing.
    func text(omittingDay: Bool) -> String? {
        omittingDay ? time : text
    }

    /// `14:30` as the user's clock shows it.
    static func prettyTime(_ time: String) -> String? {
        prettyTime(time, locale: .current, timeZone: .current, calendar: .current)
    }

    static func prettyTime(
        _ time: String,
        locale: Locale,
        timeZone: TimeZone,
        calendar: Calendar
    ) -> String? {
        TaskDateCache.shared.prettyTime(time, locale: locale, timeZone: timeZone, calendar: calendar)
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
    private static let isoStyle = Date.ISO8601FormatStyle(
        includingFractionalSeconds: true,
        timeZone: TimeZone(secondsFromGMT: 0) ?? .gmt
    )

    static func calendar(in zone: TimeZone) -> Calendar {
        TaskDateCache.shared.calendar(in: zone)
    }

    static func localInstant(_ date: Date, zone: TimeZone = .current) -> String {
        TaskDateCache.shared.localInstant(date, zone: zone)
    }

    /// The `YYYY-MM-DD` of `date` in `zone`.
    static func key(_ date: Date, zone: TimeZone = .current) -> String {
        TaskDateCache.shared.key(date, zone: zone)
    }

    /// A stored `YYYY-MM-DD` (or a timestamp's day) as a local date.
    static func date(_ key: String) -> Date? {
        TaskDateCache.shared.date(key, zone: .current)
    }

    /// A stored `YYYY-MM-DD` (or a timestamp's day) as a local date in `zone`.
    static func date(_ key: String, zone: TimeZone) -> Date? {
        TaskDateCache.shared.date(key, zone: zone)
    }

    /// An instant as desktop writes one (`toISOString`).
    static func iso(_ date: Date) -> String {
        date.formatted(isoStyle)
    }
}

/// Thread-safe cache of `DateFormatter`s, Gregorian `Calendar`s, and formatted
/// due-label strings. Automatically invalidates on any `Locale`, `TimeZone`,
/// `Calendar`, or `today` change, and bounds its memo tables so both the app
/// and the widget extension stay memory-bounded under Swift 6 strict
/// concurrency.
private final class TaskDateCache: @unchecked Sendable {
    static let shared = TaskDateCache()

    private struct ZoneFormatters {
        let calendar: Calendar
        let dayFormatter: DateFormatter
        let instantFormatter: DateFormatter
    }

    private struct FormatContext: Equatable {
        let locale: Locale
        let timeZone: TimeZone
        let calendar: Calendar
    }

    private struct FormatStyles {
        let monthDay: Date.FormatStyle
        let weekday: Date.FormatStyle
        let monthDayYear: Date.FormatStyle
        let time: Date.FormatStyle
    }

    private struct DayEntry {
        let day: String
        let tone: TaskDueLabel.Tone
    }

    private let lock = NSLock()
    private var zoneCache: [TimeZone: ZoneFormatters] = [:]
    private var context: FormatContext?
    private var styles: FormatStyles?
    private var todayKey = ""
    private var dayCache: [String: DayEntry] = [:]
    private var timeCache: [String: String?] = [:]

    func calendar(in zone: TimeZone) -> Calendar {
        lock.withLock { formattersLocked(for: zone).calendar }
    }

    func localInstant(_ date: Date, zone: TimeZone) -> String {
        lock.withLock { formattersLocked(for: zone).instantFormatter.string(from: date) }
    }

    func key(_ date: Date, zone: TimeZone) -> String {
        lock.withLock { formattersLocked(for: zone).dayFormatter.string(from: date) }
    }

    func date(_ key: String, zone: TimeZone) -> Date? {
        let prefix = String(key.prefix(10))
        return lock.withLock { formattersLocked(for: zone).dayFormatter.date(from: prefix) }
    }

    func prettyTime(
        _ time: String,
        locale: Locale,
        timeZone: TimeZone,
        calendar: Calendar
    ) -> String? {
        let nextContext = FormatContext(locale: locale, timeZone: timeZone, calendar: calendar)
        return lock.withLock {
            let activeStyles = stylesLocked(for: nextContext)
            return prettyTimeLocked(time, timeZone: timeZone, style: activeStyles.time)
        }
    }

    // swiftlint:disable:next function_parameter_count
    func dueLabel(
        date: String,
        time: String?,
        today: String,
        isDone: Bool,
        locale: Locale,
        timeZone: TimeZone,
        calendar: Calendar
    ) -> TaskDueLabel? {
        let dayKey = String(date.prefix(10))
        let nowKey = String(today.prefix(10))
        let nextContext = FormatContext(locale: locale, timeZone: timeZone, calendar: calendar)

        return lock.withLock {
            let activeStyles = stylesLocked(for: nextContext)
            if todayKey != nowKey {
                todayKey = nowKey
                dayCache.removeAll(keepingCapacity: true)
            }

            let entry: DayEntry
            if let cached = dayCache[dayKey] {
                entry = cached
            } else {
                let zoned = formattersLocked(for: timeZone)
                guard let due = zoned.dayFormatter.date(from: dayKey),
                      let now = zoned.dayFormatter.date(from: nowKey) else { return nil }
                let days = zoned.calendar.dateComponents([.day], from: now, to: due).day ?? 0
                let day: String
                let tone: TaskDueLabel.Tone
                switch days {
                case ..<(-1):
                    day = due.formatted(activeStyles.monthDay)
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
                    day = due.formatted(activeStyles.weekday)
                    tone = .upcoming
                default:
                    let sameYear = zoned.calendar.component(.year, from: due) == zoned.calendar.component(.year, from: now)
                    day = sameYear
                        ? due.formatted(activeStyles.monthDay)
                        : due.formatted(activeStyles.monthDayYear)
                    tone = .later
                }
                entry = DayEntry(day: day, tone: tone)
                if dayCache.count >= 512 { dayCache.removeAll(keepingCapacity: true) }
                dayCache[dayKey] = entry
            }

            let pretty = time.flatMap { prettyTimeLocked($0, timeZone: timeZone, style: activeStyles.time) }
            let text = pretty.map { "\(entry.day) \($0)" } ?? entry.day
            return TaskDueLabel(text: text, tone: isDone ? .done : entry.tone, day: entry.day, time: pretty)
        }
    }

    private func formattersLocked(for zone: TimeZone) -> ZoneFormatters {
        if let existing = zoneCache[zone] { return existing }
        if zoneCache.count >= 16 { zoneCache.removeAll(keepingCapacity: true) }
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = zone
        let posix = Locale(identifier: "en_US_POSIX")

        let dayFormatter = DateFormatter()
        dayFormatter.calendar = calendar
        dayFormatter.locale = posix
        dayFormatter.timeZone = zone
        dayFormatter.dateFormat = "yyyy-MM-dd"

        let instantFormatter = DateFormatter()
        instantFormatter.calendar = calendar
        instantFormatter.locale = posix
        instantFormatter.timeZone = zone
        instantFormatter.dateFormat = "yyyy-MM-dd'T'HH:mm:ss"

        let built = ZoneFormatters(
            calendar: calendar,
            dayFormatter: dayFormatter,
            instantFormatter: instantFormatter
        )
        zoneCache[zone] = built
        return built
    }

    private func stylesLocked(for next: FormatContext) -> FormatStyles {
        if let styles, context == next { return styles }
        context = next
        todayKey = ""
        dayCache.removeAll(keepingCapacity: true)
        timeCache.removeAll(keepingCapacity: true)
        let base = Date.FormatStyle(locale: next.locale, calendar: next.calendar, timeZone: next.timeZone)
        let built = FormatStyles(
            monthDay: base.month(.abbreviated).day(),
            weekday: base.weekday(.wide),
            monthDayYear: base.month(.abbreviated).day().year(),
            time: Date.FormatStyle(
                date: .omitted,
                time: .shortened,
                locale: next.locale,
                calendar: next.calendar,
                timeZone: next.timeZone
            )
        )
        styles = built
        return built
    }

    private func prettyTimeLocked(_ time: String, timeZone: TimeZone, style: Date.FormatStyle) -> String? {
        if let cached = timeCache[time] { return cached }
        let parts = time.split(separator: ":").compactMap { Int($0) }
        guard parts.count >= 2 else { return nil }
        var components = DateComponents()
        components.hour = parts[0]
        components.minute = parts[1]
        guard let date = formattersLocked(for: timeZone).calendar.date(from: components) else { return nil }
        let formatted = date.formatted(style)
        if timeCache.count >= 256 { timeCache.removeAll(keepingCapacity: true) }
        timeCache[time] = formatted
        return formatted
    }
}
