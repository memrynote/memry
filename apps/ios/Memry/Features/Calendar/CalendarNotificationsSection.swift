import MemryCore
import SwiftUI

/// Settings › Calendar › Notifications: synced default event reminder lead time
/// (`calendar.defaultEventReminderMinutes`) and external calendar alert toggle
/// (`calendar.notifyExternalEvents`).
struct CalendarNotificationsSection: View {
    @Bindable var store: CalendarStore
    @Environment(\.settingsContext) private var settingsContext
    @State private var fallbackDefault: UInt32?
    @State private var fallbackExternal = false

    private static let presetMinutes: [UInt32] = [0, 5, 10, 15, 30, 60, 1440]

    var body: some View {
        Section {
            Picker(CalendarNotificationsCopy.defaultReminder, selection: defaultReminderBinding) {
                Text(CalendarNotificationsCopy.none).tag(UInt32?.none)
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
        .task { await loadFallbackIfNeeded() }
    }

    private var defaultReminderBinding: Binding<UInt32?> {
        Binding(
            get: { settingsContext?.store.calendarNotifications.defaultEventReminderMinutes ?? fallbackDefault },
            set: { next in
                let notifyExternal = settingsContext?.store.calendarNotifications.notifyExternalEvents ?? fallbackExternal
                Task { await save(defaultMinutes: next, notifyExternal: notifyExternal) }
            }
        )
    }

    private var externalEventsBinding: Binding<Bool> {
        Binding(
            get: { settingsContext?.store.calendarNotifications.notifyExternalEvents ?? fallbackExternal },
            set: { next in
                let defaultMinutes = settingsContext?.store.calendarNotifications.defaultEventReminderMinutes ?? fallbackDefault
                Task { await save(defaultMinutes: defaultMinutes, notifyExternal: next) }
            }
        )
    }

    private func loadFallbackIfNeeded() async {
        guard settingsContext == nil else { return }
        let core = store.core
        let values = await store.read {
            (
                try core.setting(path: "calendar.defaultEventReminderMinutes"),
                try core.setting(path: "calendar.notifyExternalEvents")
            )
        }
        if let raw = values?.0, let number = UInt32(raw), number <= 40_320 {
            fallbackDefault = number
        } else {
            fallbackDefault = nil
        }
        fallbackExternal = values?.1 == "true"
    }

    private func save(defaultMinutes: UInt32?, notifyExternal: Bool) async {
        if defaultMinutes != nil || notifyExternal {
            await ReminderScheduler.shared.requestPermissionIfNeeded()
        }
        if let settingsStore = settingsContext?.store {
            await settingsStore.setCalendarNotifications(
                defaultEventReminderMinutes: defaultMinutes,
                notifyExternalEvents: notifyExternal
            )
        } else {
            fallbackDefault = defaultMinutes
            fallbackExternal = notifyExternal
            let minutesJson = defaultMinutes.map(String.init) ?? "null"
            let externalJson = notifyExternal ? "true" : "false"
            await store.write { core in
                try core.setSetting(path: "calendar.defaultEventReminderMinutes", valueJson: minutesJson)
                try core.setSetting(path: "calendar.notifyExternalEvents", valueJson: externalJson)
            }
        }
        await store.refreshSources()
        ReminderScheduler.shared.scheduleRefill()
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
