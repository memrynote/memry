import Foundation
import MemryCore

// Spec 007: copy for sheets, the timeline and alerts (`calendar.json`
// `delete-dialog`, `timeline`, `promote-dialog`, `task-popover`,
// `notePopover`, `phaseI.inboxSnoozePopover`, `subscribedEvent`, `metadata`).

extension CalendarCopy {
    static let cancel = String(localized: "Cancel")
    static let close = String(localized: "Close")
    static let save = String(localized: "Save")
    static let clear = String(localized: "Clear", comment: "Button: clear the value")
    static let done = String(localized: "Done", comment: "Button: finish and close")
    static let more = String(localized: "More…")

    // MARK: Delete (22)

    static let deleteTitle = String(localized: "Delete event?")
    static let deleteConfirm = String(localized: "Delete")

    static func deleteMessage(_ item: CalendarItem) -> String {
        item.binding?.provider == "google"
            ? String(localized: """
                "\(item.title)" will be removed from memrynote and Google Calendar. \
                This action cannot be undone.
                """)
            : String(localized: "\"\(item.title)\" will be permanently deleted. This action cannot be undone.")
    }

    // MARK: Promote (18)

    static let promoteTitle = String(localized: "Edit this event in memrynote?")
    static let promoteBody = String(localized: """
        Editing this event will create a linked copy in memrynote so changes sync both ways. Continue?
        """)
    static let promoteDontAsk = String(localized: "Don't ask again")
    static let promoteConfirm = String(localized: "Edit in memrynote")
    static let promoteAgentNotice = String(localized: """
        The AI agent can read this copy, even though AI access to Google Calendar is off. \
        Your original Google event stays private to the agent.
        """)

    // MARK: Peek, search

    static let openDay = String(localized: "Open day")
    static func itemCount(_ count: Int) -> String {
        count == 1 ? String(localized: "1 item") : String(localized: "\(count) items")
    }

    // MARK: Timeline (`timeline.*`)

    static let zoom = String(localized: "Zoom", comment: "Timeline zoom level picker")
    static func zoom(_ zoom: TimelineZoom) -> String {
        switch zoom {
        case .weeks: String(localized: "Weeks", comment: "Timeline zoom level")
        case .months: String(localized: "Months", comment: "Timeline zoom level")
        case .quarters: String(localized: "Quarters", comment: "Timeline zoom level")
        }
    }

    static let timelineEmptyTitle = String(localized: "Nothing on the timeline here")
    static let timelineEmptyBody = String(localized: """
        Tasks with a start or due date, and all-day or multi-day events, appear here. \
        Turn on tasks without dates in Display to plan them.
        """)
    static let untitled = String(localized: "Untitled")
    static let timelineEvents = String(localized: "Events")
    static let timelineTasks = String(localized: "Tasks")
    static let timelineNoDate = String(localized: "No date")
    static let timelineScheduleHint = String(localized: "Tap a day to set a date")
    static let timelineOverdue = String(localized: "overdue")

    static func timelineStatus(_ status: String) -> String {
        switch status {
        case "in_progress": String(localized: "In progress", comment: "Task status")
        case "done": String(localized: "calendar.status.done", defaultValue: "Done", comment: "Task status: completed")
        default: String(localized: "To do", comment: "Task status")
        }
    }

    static func timelinePriority(_ priority: Int64) -> String {
        switch priority {
        case 4: String(localized: "Urgent", comment: "Task priority")
        case 3: String(localized: "High", comment: "Task priority")
        case 2: String(localized: "Medium", comment: "Task priority")
        case 1: String(localized: "Low", comment: "Task priority")
        default: String(localized: "No priority")
        }
    }

    static func dayText(_ key: String) -> String {
        CalendarDates.start(of: key).formatted(.dateTime.month(.abbreviated).day())
    }

    static func timelineSpan(_ start: String, _ end: String) -> String {
        String(localized: "\(dayText(start)) – \(dayText(end))", comment: "Date range")
    }
    static func timelineDue(_ date: String) -> String { String(localized: "Due \(dayText(date))") }
    static func timelineStarts(_ date: String) -> String { String(localized: "Starts \(dayText(date))") }
    static func timelineReschedule(_ title: String) -> String { String(localized: "Reschedule \"\(title)\"") }

    static let groupBy = String(localized: "Group by")
    static let orderBy = String(localized: "Order by")
    static let show = String(localized: "Show", comment: "Heading: which items the timeline shows")
    static let display = String(localized: "Display", comment: "Menu title: timeline display options")
    static let showEvents = String(localized: "Events")
    static let showUndated = String(localized: "Tasks without dates")
    static let showCompleted = String(localized: "Completed tasks")
    static let showSubtasks = String(localized: "Subtasks")

    /// Paper 07: "By project · 7 tasks · 1 event".
    static func timelineSummary(_ groupBy: TimelineGroupBy, tasks: Int, events: Int) -> String {
        let grouping = switch groupBy {
        case .project: String(localized: "By project")
        case .status: String(localized: "By status")
        case .priority: String(localized: "By priority")
        case .none: String(localized: "All tasks")
        }
        let taskText = tasks == 1 ? String(localized: "1 task") : String(localized: "\(tasks) tasks")
        guard events > 0 else { return String(localized: "\(grouping) · \(taskText)") }
        let eventText = events == 1 ? String(localized: "1 event") : String(localized: "\(events) events")
        return String(localized: "\(grouping) · \(taskText) · \(eventText)")
    }

    static func groupBy(_ value: TimelineGroupBy) -> String {
        switch value {
        case .project: String(localized: "Project")
        case .status: String(localized: "Status")
        case .priority: String(localized: "Priority")
        case .none: String(localized: "No grouping")
        }
    }

    static func orderBy(_ value: TimelineOrderBy) -> String {
        switch value {
        case .start: String(localized: "Start date")
        case .due: String(localized: "Due date")
        case .title: String(localized: "Title")
        }
    }

    static let moveWeekEarlier = String(localized: "1 week earlier")
    static let moveWeekLater = String(localized: "1 week later")
    static let complete = String(localized: "Complete", comment: "Button: mark the task complete")
    static let uncomplete = String(localized: "Reopen")
    static let openTask = String(localized: "Open task")
    static let openInTasks = String(localized: "Open in Tasks")
    static let setStart = String(localized: "Set start date…")
    static let setDue = String(localized: "Set due date…")
    static func dayCount(_ days: Int) -> String {
        days == 1 ? String(localized: "1 day") : String(localized: "\(days) days")
    }
    static let changeProject = String(localized: "Change project")
    static let clearDates = String(localized: "Clear dates")

    // MARK: Task sheet (17, `task-popover.*`)

    static let taskKind = String(localized: "Task", comment: "Calendar item kind")
    static let move = String(localized: "Move", comment: "Menu: move the task to another time")
    static let laterToday = String(localized: "Later", comment: "Button: snooze until later today")
    static let tomorrow = String(localized: "Tomorrow")
    static let nextWeek = String(localized: "Next week")
    static let sourceNote = String(localized: "Source note")
    static let pickDateTime = String(localized: "Pick date & time…")
    static let removeDueDate = String(localized: "Remove due date")
    static let markDone = String(localized: "Mark done")
    static let markNotDone = String(localized: "Mark not done")
    static let moreActions = String(localized: "More actions")
    static let subtasks = String(localized: "Subtasks")
    static func subtasksCounter(_ done: Int, _ total: Int) -> String { String(localized: "\(done) of \(total) done") }

    // MARK: Note, snooze, reminder (20, 21)

    static let noteKind = String(localized: "Note", comment: "Calendar item kind")
    static let dateReminderKind = String(localized: "Date reminder")
    static let openNote = String(localized: "Open note")
    static let snoozeKind = String(localized: "Snoozed inbox item")
    static let openInInbox = String(localized: "Open in inbox")
    static let unsnoozeNow = String(localized: "Unsnooze now")
    static let reschedule = String(localized: "Reschedule")
    static let reminderKind = String(localized: "Reminder", comment: "Calendar item kind")
    static func backAt(_ time: String) -> String { String(localized: "back at \(time)") }

    // MARK: Event sheets (14, 19, `metadata.*`, `subscribedEvent.*`)

    static let eventKind = String(localized: "Event", comment: "Calendar item kind")
    static let readOnly = String(localized: "Read-only")
    static let subscribedKind = String(localized: "Subscribed calendar")
    static let thisDevice = String(localized: "This \(ThisDevice.noun)", comment: "The calendars on this device")
    static let joinMeeting = String(localized: "Join meeting")
    static let noteFootnote = String(localized: """
        A note's date property shows as an all-day item. \
        An inline date in the text shows as a dashed, timed item and opens the note at that line.
        """)
    static let snoozeFootnote = String(localized: """
        Reschedule opens the same snooze menu as Inbox: \
        Later today, Tomorrow, This weekend, Next week, Pick a date.
        """)
    static let join = String(localized: "Join", comment: "Button: join the video call")
    static let videoCall = String(localized: "Video call")
    static let moreFields = String(localized: "More fields")
    static let attendees = String(localized: "Attendees")
    static let reminders = String(localized: "Reminders")
    static let defaultReminders = String(localized: "Default reminders")
    static let visibility = String(localized: "Visibility")
    static let showMore = String(localized: "Show more")
    static let showLess = String(localized: "Show less")
    static let organizer = String(localized: "organizer", comment: "Attendee role: the event organizer")
    static let detailsFailed = String(localized: """
        Could not load the attendees and links for this event. The event itself is unchanged.
        """)
    static let location = String(localized: "Location")
    static let notes = String(localized: "Notes")
    /// Paper 19: "Change this in Proton. memrynote only reads subscribed calendars."
    static func changeItIn(_ place: String) -> String {
        String(localized: "Change this in \(place). memrynote only reads this calendar.")
    }

    static func response(_ value: String) -> String {
        switch value {
        case "accepted": String(localized: "Accepted", comment: "Attendee response")
        case "declined": String(localized: "Declined", comment: "Attendee response")
        case "tentative": String(localized: "Tentative", comment: "Attendee response")
        default: String(localized: "Pending", comment: "Attendee response")
        }
    }

    static func visibilityValue(_ value: String) -> String {
        switch value {
        case "private": String(localized: "Private", comment: "Event visibility")
        case "public": String(localized: "Public", comment: "Event visibility")
        case "confidential": String(localized: "Confidential", comment: "Event visibility")
        default: String(localized: "Default", comment: "Event visibility")
        }
    }

    /// `subscribedEvent.alert*`.
    static func alert(minutes: Int) -> String {
        if minutes == 0 { return String(localized: "Alert at start time") }
        if minutes % 1440 == 0 {
            let days = minutes / 1440
            return days == 1 ? String(localized: "Alert 1 day before") : String(localized: "Alert \(days) days before")
        }
        if minutes % 60 == 0 {
            let hours = minutes / 60
            return hours == 1
                ? String(localized: "Alert 1 hour before") : String(localized: "Alert \(hours) hours before")
        }
        return minutes == 1
            ? String(localized: "Alert 1 minute before") : String(localized: "Alert \(minutes) minutes before")
    }

    /// An alert after the first in a list: `alert(minutes:)` without "Alert".
    private static func alertOffset(minutes: Int) -> String {
        if minutes == 0 { return String(localized: "at start time", comment: "Second and later alert in a list") }
        if minutes % 1440 == 0 {
            let days = minutes / 1440
            return days == 1 ? String(localized: "1 day before") : String(localized: "\(days) days before")
        }
        if minutes % 60 == 0 {
            let hours = minutes / 60
            return hours == 1 ? String(localized: "1 hour before") : String(localized: "\(hours) hours before")
        }
        return minutes == 1 ? String(localized: "1 minute before") : String(localized: "\(minutes) minutes before")
    }

    /// Paper 19: "Alert 1 day before, 1 hour before".
    static func alerts(_ minutes: [Int]) -> String {
        let sorted = minutes.sorted(by: >)
        guard let first = sorted.first else { return "" }
        return ([alert(minutes: first)] + sorted.dropFirst().map { alertOffset(minutes: $0) }).joined(separator: ", ")
    }

    static func attendeeCount(_ count: Int) -> String {
        count == 1 ? String(localized: "1 attendee") : String(localized: "\(count) attendees")
    }

    // MARK: Editor (13, `form.*`)

    static let newEventTitle = String(localized: "New event")
    static let editEventTitle = String(localized: "Edit event")
    static let editorFooter = String(localized: """
        Default goes to your default calendar (Settings › Calendar). Project links after the event is saved.
        """)
    static let titlePlaceholder = String(localized: "New Event")
    static let notesPlaceholder = String(localized: "Add notes or URL")
    static let starts = String(localized: "Starts")
    static let ends = String(localized: "Ends")
    static let calendar = String(localized: "Calendar")
    static let project = String(localized: "Project")
    static let noProject = String(localized: "No project")
    static let color = String(localized: "Color")
    static let defaultColor = String(localized: "Default color")
    static let useDefaultCalendar = String(localized: "Use default calendar")
    static let memryCalendarDefault = String(localized: "Default (memrynote)")
    static func primaryCalendar(_ title: String) -> String {
        String(localized: "\(title) · primary", comment: "Calendar picker: the account's primary Google calendar")
    }
    static func removeFrom(_ project: String) -> String { String(localized: "Remove from \(project)") }
    static let searchProjects = String(localized: "Search projects…")

    /// A `Tokens.Calendar.eventColors` name (Google's), as menus and the
    /// meta line show it. Any other value (an older row's hex) shows as is.
    static func colorName(_ name: String) -> String {
        colorNames[name] ?? name.prefix(1).uppercased() + name.dropFirst()
    }

    private static let colorNames: [String: String] = [
        "tomato": String(localized: "Tomato", comment: "Google Calendar event colour"),
        "flamingo": String(localized: "Flamingo", comment: "Google Calendar event colour"),
        "tangerine": String(localized: "Tangerine", comment: "Google Calendar event colour"),
        "banana": String(localized: "Banana", comment: "Google Calendar event colour"),
        "sage": String(localized: "Sage", comment: "Google Calendar event colour"),
        "basil": String(localized: "Basil", comment: "Google Calendar event colour"),
        "peacock": String(localized: "Peacock", comment: "Google Calendar event colour"),
        "blueberry": String(localized: "Blueberry", comment: "Google Calendar event colour"),
        "lavender": String(localized: "Lavender", comment: "Google Calendar event colour"),
        "grape": String(localized: "Grape", comment: "Google Calendar event colour"),
        "graphite": String(localized: "Graphite", comment: "Google Calendar event colour")
    ]
}
