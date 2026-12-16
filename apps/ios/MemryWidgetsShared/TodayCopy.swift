import Foundation

// #4931. The Today widget's own copy, the summary line, and the gallery's
// sample page, which holds no vault text.

enum TodayWidgetCopy {
    static let name = String(localized: "Today", comment: "Name of the Today widget")
    static let description = String(localized: "Your next events, today's tasks, your Inbox and your journal streak.")

    /// The header: "Wednesday, November 18".
    static func date(_ day: String) -> String {
        CalendarDates.start(of: day).formatted(.dateTime.weekday(.wide).month(.wide).day())
    }
}

extension WidgetCopy {
    /// Desktop's Home header (`home.header.tasksDue`).
    static func tasksDue(_ count: Int) -> String {
        count == 1 ? String(localized: "1 task due today") : String(localized: "\(count) tasks due today")
    }

    /// Desktop's Home header (`home.header.events`).
    static func events(_ count: Int) -> String {
        count == 1 ? String(localized: "1 event") : String(localized: "\(count) events")
    }

    /// "3 tasks due today · 2 events"; a part without a count is left out.
    /// Nil with neither.
    static func todaySummary(tasks: Int?, events: Int?) -> String? {
        switch (tasks.map(tasksDue), events.map(Self.events)) {
        case let (tasks?, events?): String(localized: "\(tasks) · \(events)")
        case let (tasks?, nil): tasks
        case let (nil, events?): events
        case (nil, nil): nil
        }
    }

    /// "Calendar and Tasks are turned off".
    static func modulesOff(_ modules: [WidgetModule]) -> String {
        String(localized: "\(modules.map(\.title).formatted(.list(type: .and))) are turned off")
    }
}

extension TodayPage {
    /// The gallery's preview and the placeholder: each widget's sample.
    static func sample(now: Date = .now) -> TodayPage {
        let today = TaskDates.key(now)
        return TodayPage(
            today: today, vaultId: "sample",
            tasks: .content(.sample(.today, today: today)),
            events: .content(.sample(now: now)),
            inbox: .content(.sample(.all, now: now)),
            journal: .content(.sample(now: now))
        )
    }
}
