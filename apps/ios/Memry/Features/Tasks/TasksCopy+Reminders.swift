import Foundation

// TP053. The reminder strings, mirroring desktop's `tasks.json` `reminders.*`,
// `inbox.json` `reminder.*` / `phaseF.componentsReminderReminderPicker.*` and
// `system.json` `notification.reminder.*`. Every name starts with `reminder`
// so no other block's extension can collide with it.

extension TasksCopy {
    // MARK: Section (`tasks.json` `task.reminder`, `reminders.*`)

    static let reminderSectionTitle = String(localized: "Reminder")
    static let reminderSet = String(localized: "Set reminder")
    static let reminderNone = String(localized: "No reminders")

    static func reminderSummary(_ date: String, more: Int) -> String {
        more > 0 ? String(localized: "Reminder: \(date) (+\(more) more)") : String(localized: "Reminder: \(date)")
    }

    static let reminderToastSet = String(localized: "Reminder set")
    static let reminderToastUpdated = String(localized: "Reminder updated")
    static let reminderToastDeleted = String(localized: "Reminder deleted")
    static let reminderToastDismissed = String(localized: "Reminder dismissed")
    static let reminderToastSnoozed = String(localized: "Reminder snoozed")

    // MARK: Picker (`phaseF.componentsReminderReminderPicker.*`)

    static let reminderRemindMe = String(localized: "Remind me")
    static let reminderPickDateTime = String(localized: "Pick date & time")
    static let reminderNotePlaceholder = String(localized: "Add a note (optional)")
    static let reminderNoteLabel = String(localized: "Note (optional)")
    static let reminderNoteHint = String(localized: "Why are you setting this reminder?")
    static let reminderBackToPresets = String(localized: "Back to presets")
    static let reminderTime = String(localized: "Time")
    static let reminderDate = String(localized: "Date", comment: "Reminder picker field: the reminder's date")
    static let reminderEdit = String(localized: "Edit reminder")
    static let reminderDelete = String(localized: "Delete reminder")
    static let reminderSave = String(localized: "Save")
    static let reminderCancel = String(localized: "Cancel")
    static let reminderActions = String(localized: "Reminder actions")

    // MARK: Presets (`inbox.json` `reminder.presets.*`)

    static let reminderPresetLaterToday = String(localized: "Later Today")

    static func reminderPresetInHours(_ count: Int) -> String {
        count == 1 ? String(localized: "In 1 hour") : String(localized: "In \(count) hours")
    }

    static let reminderPresetTomorrow = String(localized: "Tomorrow", comment: "Reminder preset: tomorrow")
    static let reminderPresetTomorrowDetail = String(localized: "Tomorrow at 9 AM")
    static let reminderPresetNextWeek = String(localized: "Next Week")
    static let reminderPresetNextWeekDetail = String(localized: "Monday at 9 AM")
    static let reminderPresetInOneMonth = String(localized: "In 1 Month")
    static let reminderPresetSameDayNextMonth = String(localized: "Same day next month")

    // MARK: Snooze (`inbox.json` `reminder.snooze`, reminder snooze presets)

    static let reminderSnooze = String(localized: "Snooze", comment: "Button: snooze the reminder")
    static let reminderDismiss = String(localized: "Dismiss")
    static func reminderSnoozeInMinutes(_ count: Int) -> String { String(localized: "In \(count) Minutes") }

    static func reminderSnoozeInHours(_ count: Int) -> String {
        count == 1 ? String(localized: "In 1 Hour") : String(localized: "In \(count) Hours")
    }

    static let reminderSnoozeTomorrowMorning = String(localized: "Tomorrow Morning")

    // MARK: Dates (`inbox.json` `reminder.dateTime.*`)

    static func reminderTodayAt(_ time: String) -> String { String(localized: "Today at \(time)") }
    static func reminderTomorrowAt(_ time: String) -> String { String(localized: "Tomorrow at \(time)") }

    static func reminderDateAt(_ date: String, _ time: String) -> String {
        String(localized: "\(date) at \(time)", comment: "A reminder's date and time, e.g. 'May 17 at 3:00 PM'")
    }

    static let reminderPast = String(localized: "Past due")
    static let reminderSnoozedState = String(localized: "Snoozed", comment: "State: the reminder is snoozed")

    // MARK: Notifications (`system.json` `notification.reminder.*`)

    static let reminderNotificationDefault = String(localized: "Reminder")

    static func reminderNotificationDue(_ date: String) -> String {
        String(localized: "Due \(date)", comment: "Notification subtitle: when the task is due")
    }

    static func reminderNotificationBody(targetType: String) -> String {
        switch targetType {
        case "task": String(localized: "Task reminder")
        case "note": String(localized: "Note reminder")
        case "journal": String(localized: "Journal reminder")
        case "highlight": String(localized: "Highlight reminder")
        default: String(localized: "Reminder due")
        }
    }

    // MARK: Platform limits (FR-062)

    static func reminderWindowLimit(_ window: Int, beyond: Int) -> String {
        beyond == 1
            ? String(localized: """
                This \(ThisDevice.noun) holds the next \(window) reminders at a time. \
                \(beyond) later one is scheduled as earlier ones fire, each time Memry opens.
                """)
            : String(localized: """
                This \(ThisDevice.noun) holds the next \(window) reminders at a time. \
                \(beyond) later ones are scheduled as earlier ones fire, each time Memry opens.
                """)
    }

    static let reminderNotificationsOff = String(
        localized: "Notifications are off for Memry, so reminders will not alert on this \(ThisDevice.noun)."
    )
    static let reminderOpenSettings = String(localized: "Open Settings")

    // MARK: More tab

    static let reminderMoreTasksRow = String(localized: "Tasks")
    static let reminderMoreTasksDetail = String(localized: "Default project, sort, view and stale inbox days")
}
