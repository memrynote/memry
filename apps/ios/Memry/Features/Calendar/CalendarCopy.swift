import Foundation

// Spec 007: every string the calendar shows, in desktop's wording
// (`packages/i18n/src/locales/en/calendar.json`, the `calendar` block of
// `settings.json`), localized through the String Catalog as the Tasks and
// Inbox copy are (spec-defect 98).

extension CalendarCopy {
    static let title = String(localized: "Calendar")
    static let yearHint = String(localized: "tap a day to peek, a month to open")

    // MARK: Views (`view.*`)

    static func view(_ mode: CalendarViewMode) -> String {
        switch mode {
        case .day: String(localized: "Day", comment: "Calendar view mode")
        case .week: String(localized: "Week", comment: "Calendar view mode")
        case .month: String(localized: "Month", comment: "Calendar view mode")
        case .year: String(localized: "Year", comment: "Calendar view mode")
        case .timeline: String(localized: "Timeline", comment: "Calendar view mode")
        }
    }

    static let goToDate = String(localized: "Go to date…")
    static let calendarSettings = String(localized: "Calendar settings")
    static let titleMenuHint = String(localized: "Switch the view or jump to a date")
    static let previousPeriod = String(localized: "Previous period")
    static let nextPeriod = String(localized: "Next period")
    static let createEvent = String(localized: "Create event")
    static let createEventHint = String(localized: "Adds an event on the day in view")

    // MARK: Search and filter

    static let searchOpen = String(localized: "Search calendar")
    static let searchPlaceholder = String(localized: "Search events, tasks, reminders…")
    static let clearSearch = String(localized: "Clear search")
    static let searchHint = String(localized: "Tap a result to jump to its day and open it.")
    static let noResults = String(localized: "No matches")
    static let thisWeek = String(localized: "This week", comment: "Calendar search: results heading")
    static let later = String(localized: "Later", comment: "Calendar search: heading for results after this week")
    static let earlier = String(localized: "Earlier", comment: "Calendar search: heading for results before this week")
    static let filterCalendars = String(localized: "Calendars")
    static let filterScope = String(localized: "Filters apply on this \(ThisDevice.noun) only")
    static let filterButton = String(localized: "Filter calendars")
    static let sources = String(localized: "Sources")
    static let memryItems = String(localized: "memrynote items")
    static let importedCalendars = String(localized: "Imported calendars")
    static let eventTypes = String(localized: "Event types")
    static let googleCalendars = String(localized: "Google calendars")
    static let refreshCalendars = String(localized: "Refresh Google calendars")
    static let notSyncing = String(localized: "Not syncing · tick to turn on")
    static let enableSourceFailed = String(localized: "Could not turn that calendar on.")
    static let manageAccounts = String(localized: "Manage accounts")
    static let noImportedCalendars = String(localized: "No imported calendars yet.")

    static func providerCalendars(_ provider: String) -> String {
        switch provider {
        case "google": googleCalendars
        case "ics": String(localized: "Subscribed calendars")
        case "caldav": String(localized: "CalDAV calendars")
        case "apple-eventkit": String(localized: "This \(ThisDevice.noun)", comment: "The calendars on this device")
        default: String(localized: "Other calendars")
        }
    }

    // MARK: Visual types (`visual-type.*`)

    static func visualType(_ type: String) -> String {
        switch type {
        case "external_event": String(localized: "Imported event")
        case "note": String(localized: "Note", comment: "Calendar item kind")
        case "note_date": String(localized: "Date reminder")
        case "task": String(localized: "Task", comment: "Calendar item kind")
        case "reminder": String(localized: "Reminder", comment: "Calendar item kind")
        case "snooze": String(
            localized: "calendar.kind.snooze", defaultValue: "Snooze",
            comment: "Calendar item kind (noun): a snoozed inbox item"
        )
        default: String(localized: "Event", comment: "Calendar item kind")
        }
    }

    // MARK: Time

    static let allDayLower = String(localized: "all-day")
    static let noon = String(localized: "Noon")
    static let loading = String(localized: "Loading calendar…")
    static let newEvent = String(localized: "New Event")

    static func moreEvents(_ count: Int) -> String {
        count == 1 ? String(localized: "1 more event") : String(localized: "\(count) more events")
    }

    /// `chip.duration-*`.
    static func duration(minutes: Int) -> String {
        let hours = minutes / 60, rest = minutes % 60
        if hours == 0 { return String(localized: "\(rest)m", comment: "Duration in minutes") }
        return rest == 0
            ? String(localized: "\(hours)h", comment: "Duration in hours")
            : String(localized: "\(hours)h \(rest)m", comment: "Duration in hours and minutes")
    }

    static func dayOf(_ day: Int, _ total: Int) -> String { String(localized: "Day \(day) of \(total)") }

    // MARK: Chips

    static func completeTask(_ title: String) -> String { String(localized: "Complete \(title)") }
    static let taskCompleted = String(localized: "Task completed")
    static let couldNotComplete = String(localized: "Could not complete task")
    static let undo = String(localized: "Undo")
    static let undoHint = String(localized: "Reverts the last change")
    static let moveEarlier = String(localized: "Move 15 minutes earlier")
    static let moveLater = String(localized: "Move 15 minutes later")
    static let open = String(localized: "Open", comment: "Button: open the calendar item")
    static let delete = String(localized: "Delete event")
    static let addToProject = String(localized: "Add to project")
    static func newEventAt(_ time: String) -> String { String(localized: "New event at \(time)") }
    /// Paper 16: "Moved to 12:00".
    static func movedTo(_ time: String) -> String { String(localized: "Moved to \(time)") }
    static func resizedTo(_ start: String, _ end: String) -> String { String(localized: "Now \(start) – \(end)") }
    static let taskRescheduled = String(localized: "Task rescheduled")
    static func tasksRescheduled(_ count: Int) -> String { String(localized: "\(count) tasks rescheduled") }
    static let moveEvent = String(localized: "Move event")
    static let rescheduleTask = String(localized: "Reschedule task")

    // MARK: Errors (`phaseI.errors.*`)

    static let couldNotSave = String(localized: "Could not save event. Try again.")
    static let couldNotCreate = String(localized: "Could not create event. Try again.")
    static let couldNotEdit = String(localized: "Could not edit this event. Try again.")
    static let couldNotDelete = String(localized: "Failed to delete event")
    static let projectUpdateFailed = String(localized: "Could not update the event's project")
}
