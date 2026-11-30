import Foundation

// #4925. The calendar copy the Up Next widget shares with the Calendar,
// declared here so the widget extension, which links no `MemryCore`, compiles
// it. Each screen's own strings stay in `CalendarCopy.swift` in the app.

enum CalendarCopy {
    static let today = "Today"
    static let allDay = "All day"
    static let noEvents = "No events"
}
