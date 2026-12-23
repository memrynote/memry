import Foundation

// #4925. The Up Next widget's own copy, how it names days and times, and the
// gallery's sample page, which holds no vault text.

enum UpNextCopy {
    static let name = String(localized: "Up Next")
    static let description = String(localized: "Your next event and the days after it.")
    static let event = String(localized: "Event", comment: "Noun: a calendar event")
    static let reminder = String(localized: "Reminder", comment: "Noun: a reminder")
    static let tomorrow = String(localized: "Tomorrow", comment: "Day heading in the Up Next widget")
    static let noEventsToday = String(localized: "No events today")
    static let nothingElse = String(localized: "Nothing else today")
    static let now = String(localized: "Now", comment: "An event that is happening right now")

    static func moreToday(_ count: Int) -> String {
        count == 1 ? String(localized: "1 more today") : String(localized: "\(count) more today")
    }

    /// "Today", "Tomorrow", else the weekday: "Friday".
    static func day(_ key: String, today: String) -> String {
        if key == today { return CalendarCopy.today }
        guard let date = TaskDates.date(key), let first = TaskDates.date(today) else { return key }
        let tomorrow = Calendar.current.date(byAdding: .day, value: 1, to: first).map { TaskDates.key($0) }
        return key == tomorrow ? Self.tomorrow : date.formatted(.dateTime.weekday(.wide))
    }

    /// "All day", "10:00 – 11:30", or "9:00" for a point in time.
    static func time(_ item: CalendarSnapshot.Item) -> String {
        guard !item.isAllDay else { return CalendarCopy.allDay }
        let start = clock(item.startAt)
        guard let end = item.endAt, end > item.startAt else { return start }
        return String(localized: "\(start) – \(clock(end))", comment: "Time range: start – end")
    }

    /// The Lock Screen line: the start and the title.
    static func inline(_ item: CalendarSnapshot.Item) -> String {
        let start = item.isAllDay ? CalendarCopy.allDay : clock(item.startAt)
        return String(localized: "\(start) \(item.displayTitle)", comment: "Event start time, then its title")
    }

    /// `h:mm` (or `HH:mm`) in the user's locale, as the Calendar writes it.
    static func clock(_ date: Date) -> String {
        date.formatted(.dateTime.hour().minute())
    }
}

extension UpNextPage {
    /// The gallery's preview and the placeholder: a morning with a meeting
    /// running, two more today and one tomorrow.
    static func sample(now: Date = .now, zone: TimeZone = .current) -> UpNextPage {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = zone
        let today = TaskDates.key(now, zone: zone)
        let tomorrowDate = calendar.date(byAdding: .day, value: 1, to: calendar.startOfDay(for: now)) ?? now
        let tomorrow = TaskDates.key(tomorrowDate, zone: zone)
        func item(
            _ title: String, _ start: TimeInterval, _ minutes: Double, kind: String = "event"
        ) -> CalendarSnapshot.Item {
            CalendarSnapshot.Item(
                title: title, startAt: now.addingTimeInterval(start * 60),
                endAt: now.addingTimeInterval((start + minutes) * 60), isAllDay: false, color: nil, kind: kind
            )
        }
        let file = CalendarSnapshot(
            vaultId: "sample",
            writtenAt: now,
            days: [
                CalendarSnapshot.Day(date: today, items: ["a", "b", "c"]),
                CalendarSnapshot.Day(date: tomorrow, items: ["d"])
            ],
            items: [
                "a": item(String(localized: "Team standup"), -10, 30),
                "b": item(String(localized: "Design review"), 90, 60),
                "c": item(String(localized: "Call with Ana"), 240, 30, kind: "external_event"),
                "d": CalendarSnapshot.Item(
                    title: String(localized: "Dentist"), startAt: tomorrowDate.addingTimeInterval(11 * 3600),
                    endAt: tomorrowDate.addingTimeInterval(11.75 * 3600), isAllDay: false, color: nil, kind: "event"
                )
            ]
        )
        return UpNextPage(file: file, at: now, today: today, showContent: true)
    }
}
