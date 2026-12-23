import Foundation

// #4925. The calendar copy the Up Next widget shares with the Calendar,
// declared here so the widget extension, which links no `MemryCore`, compiles
// it. Each screen's own strings stay in `CalendarCopy.swift` in the app.

enum CalendarCopy {
    static let today = String(localized: "Today", comment: "Heading: the current day")
    static let allDay = String(localized: "All day")
    static let noEvents = String(localized: "No events")
}
