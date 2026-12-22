import MemryCore
import SwiftUI

/// Settings › Calendar › Notifications: synced default event reminder lead time
/// (`calendar.defaultEventReminderMinutes`) and external calendar alert toggle
/// (`calendar.notifyExternalEvents`).
struct CalendarNotificationsSection: View {
    let store: SettingsStore

    private static let presetMinutes: [UInt32] = [0, 5, 10, 15, 30, 60, 1440]

    var body: some View {
        Section {
            if let failure = store.failure { ErrorNotice(error: failure, code: nil) }
            Picker(CalendarNotificationsCopy.defaultReminder, selection: defaultReminderBinding) {
                Text(CalendarNotificationsCopy.none).tag(UInt32?.none)
                if let current = store.calendarNotifications.defaultEventReminderMinutes,
                   !Self.presetMinutes.contains(current) {
                    Text(CalendarNotificationsCopy.optionLabel(current)).tag(Optional(current))
                }
                ForEach(Self.presetMinutes, id: \.self) { minutes in
                    Text(CalendarNotificationsCopy.optionLabel(minutes)).tag(Optional(minutes))
                }
            }
            .tint(Tokens.Text.secondary.color)
            .accessibilityIdentifier("calendar.settings.defaultReminder")

            Toggle(CalendarNotificationsCopy.externalReminders, isOn: externalEventsBinding)
                .tint(Tokens.Tint.base.color)
                .accessibilityIdentifier("calendar.settings.notifyExternalEvents")
        } header: {
            Text(CalendarNotificationsCopy.sectionTitle)
        } footer: {
            Text(CalendarNotificationsCopy.footer)
        }
    }

    private var defaultReminderBinding: Binding<UInt32?> {
        Binding(
            get: { store.calendarNotifications.defaultEventReminderMinutes },
            set: { next in
                Task { await save(defaultMinutes: next, notifyExternal: store.calendarNotifications.notifyExternalEvents) }
            }
        )
    }

    private var externalEventsBinding: Binding<Bool> {
        Binding(
            get: { store.calendarNotifications.notifyExternalEvents },
            set: { next in
                Task { await save(defaultMinutes: store.calendarNotifications.defaultEventReminderMinutes, notifyExternal: next) }
            }
        )
    }

    private func save(defaultMinutes: UInt32?, notifyExternal: Bool) async {
        await store.setCalendarNotifications(defaultEventReminderMinutes: defaultMinutes, notifyExternalEvents: notifyExternal)
        if store.failure == nil, defaultMinutes != nil || notifyExternal {
            await ReminderScheduler.shared.requestPermissionIfNeeded()
            ReminderScheduler.shared.scheduleRefill()
        }
    }
}

enum CalendarNotificationsCopy {
    static let sectionTitle = String(localized: "Notifications")
    static let defaultReminder = String(localized: "Default event reminder")
    static let externalReminders = String(localized: "External calendar reminders")
    static let none = String(localized: "None", comment: "Option: no default event reminder")
    static let footer = String(
        localized: "Shared with your other devices. When turned on, Google Calendar, CalDAV, and Apple Calendar events with reminders will also notify."
    )

    static func optionLabel(_ minutes: UInt32) -> String {
        switch minutes {
        case 0: String(localized: "At time of event")
        case 5: String(localized: "5 minutes before")
        case 10: String(localized: "10 minutes before")
        case 15: String(localized: "15 minutes before")
        case 30: String(localized: "30 minutes before")
        case 60: String(localized: "1 hour before")
        case 1440: String(localized: "1 day before")
        default: String(localized: "\(Int(minutes)) minutes before")
        }
    }
}
