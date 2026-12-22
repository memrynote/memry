import MemryCore
import SwiftUI

/// Settings › General › Notifications: synced reminder toggle, repeat interval
/// for missed reminders, and a local test notification trigger.
struct ReminderNotificationsSection: View {
    let context: SettingsContext
    @State private var testSent = false
    @State private var testDenied = false

    private static let repeatOptions: [UInt32] = [5, 10, 15, 30, 60]

    var body: some View {
        let settings = context.store.reminderNotifications
        Section {
            SettingsToggleRow(
                title: ReminderNotificationSettingsCopy.enabled,
                isOn: enabledBinding,
                identifier: "settings.general.reminderNotifications"
            )
            if settings.notificationsEnabled {
                Picker(ReminderNotificationSettingsCopy.repeatLabel, selection: repeatBinding) {
                    Text(ReminderNotificationSettingsCopy.repeatOff).tag(UInt32?.none)
                    ForEach(Self.repeatOptions, id: \.self) { minutes in
                        Text(ReminderNotificationSettingsCopy.repeatOption(minutes)).tag(Optional(minutes))
                    }
                }
                .pickerStyle(.menu)
                .accessibilityIdentifier("settings.general.reminderRepeat")
            }
            Button(ReminderNotificationSettingsCopy.sendTest) {
                Task {
                    let sent = await ReminderScheduler.shared.sendTest()
                    testSent = sent
                    testDenied = !sent
                }
            }
            .foregroundStyle(Tokens.Text.tint.color)
            .accessibilityIdentifier("settings.general.reminderTest")
        } header: {
            Text(ReminderNotificationSettingsCopy.sectionTitle)
        } footer: {
            SettingsFooter(footerText)
        }
    }

    private var footerText: String {
        if testDenied { return ReminderNotificationSettingsCopy.testDenied }
        if testSent { return ReminderNotificationSettingsCopy.testSent }
        return ReminderNotificationSettingsCopy.footer
    }

    private var enabledBinding: Binding<Bool> {
        Binding(
            get: { context.store.reminderNotifications.notificationsEnabled },
            set: { next in
                let currentRepeat = context.store.reminderNotifications.repeatIntervalMinutes
                Task {
                    await context.store.setReminderNotifications(enabled: next, repeatIntervalMinutes: currentRepeat)
                    if next, context.store.failure == nil {
                        await ReminderScheduler.shared.requestPermissionIfNeeded()
                        ReminderScheduler.shared.scheduleRefill()
                    }
                }
            }
        )
    }

    private var repeatBinding: Binding<UInt32?> {
        Binding(
            get: { context.store.reminderNotifications.repeatIntervalMinutes },
            set: { next in
                let enabled = context.store.reminderNotifications.notificationsEnabled
                Task {
                    await context.store.setReminderNotifications(enabled: enabled, repeatIntervalMinutes: next)
                }
            }
        )
    }
}

enum ReminderNotificationSettingsCopy {
    static let sectionTitle = String(localized: "Notifications")
    static let enabled = String(localized: "Reminder notifications")
    static let repeatLabel = String(localized: "Repeat missed reminders")
    static let repeatOff = String(localized: "Off", comment: "Option: repeat missed reminders off")
    static let sendTest = String(localized: "Send test notification")
    static let footer = String(
        localized: "Shared with your other devices. On this device, a missed reminder can repeat up to three times."
    )
    static let testSent = String(
        localized: "Test notification sent. If nothing appears, allow notifications for Memry in Settings."
    )
    static let testDenied = String(
        localized: "Notifications are off for Memry, so reminders will not alert on this \(ThisDevice.noun)."
    )

    static func repeatOption(_ minutes: UInt32) -> String {
        switch minutes {
        case 5: String(localized: "Every 5 minutes")
        case 10: String(localized: "Every 10 minutes")
        case 15: String(localized: "Every 15 minutes")
        case 30: String(localized: "Every 30 minutes")
        case 60: String(localized: "Every 1 hour")
        default: String(localized: "Every \(Int(minutes)) minutes")
        }
    }
}
