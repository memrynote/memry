import Foundation
import MemryCore
import UserNotifications

// Calendar event alert identifiers, privacy-safe notification formatting,
// notification action categories, and tap payload parsing.

enum CalendarNotificationIds {
    static let prefix = "memry.cal."
    static let testIdentifier = "memry.reminder.test"
    static let maxFollowUps = 3
    static let horizonDays: Int64 = 14
    static let horizonMs: Int64 = horizonDays * 86_400_000

    static func identifier(for alertId: String) -> String {
        prefix + alertId
    }

    static func followUpIdentifier(base: String, index: Int) -> String {
        "\(base).r\(index)"
    }

    static let snoozeFireKey = "snoozeFireAt"

    static func snoozeIdentifier(for alertId: String) -> String {
        identifier(for: alertId) + ".snooze"
    }

    static func allIdentifiers(for alertId: String) -> [String] {
        let base = identifier(for: alertId)
        return [base, snoozeIdentifier(for: alertId)] + (1 ... maxFollowUps).map { followUpIdentifier(base: base, index: $0) }
    }

    static func allReminderIdentifiers(for reminderId: String) -> [String] {
        let base = ReminderNotification.identifierPrefix + reminderId
        return [base] + (1 ... maxFollowUps).map { followUpIdentifier(base: base, index: $0) }
    }

    static func isManagedIdentifier(_ identifier: String) -> Bool {
        identifier.hasPrefix(ReminderNotification.identifierPrefix) || identifier.hasPrefix(prefix)
    }
}

enum NotificationCategories {
    static let reminder = "memry.category.reminder"
    static let calendarAlert = "memry.category.calendar"
    static let dismissAction = "memry.action.dismiss"
    static let snoozeReminderAction = "memry.action.reminder.snooze15"
    static let snoozeCalendarAction = "memry.action.calendar.snooze5"

    static func register(center: UNUserNotificationCenter = .current()) {
        let dismiss = UNNotificationAction(
            identifier: dismissAction,
            title: CalendarAlertCopy.dismiss,
            options: []
        )
        let snooze15 = UNNotificationAction(
            identifier: snoozeReminderAction,
            title: CalendarAlertCopy.snooze15m,
            options: []
        )
        let snooze5 = UNNotificationAction(
            identifier: snoozeCalendarAction,
            title: CalendarAlertCopy.snooze5m,
            options: []
        )
        let reminderCategory = UNNotificationCategory(
            identifier: reminder,
            actions: [snooze15, dismiss],
            intentIdentifiers: [],
            options: []
        )
        let calendarCategory = UNNotificationCategory(
            identifier: calendarAlert,
            actions: [snooze5, dismiss],
            intentIdentifiers: [],
            options: []
        )
        center.setNotificationCategories([reminderCategory, calendarCategory])
    }
}

/// Parsed calendar alert notification payload for tap, dismiss, and snooze routing.
struct CalendarAlertTap: Equatable, Sendable {
    static let kindKey = "memryKind"
    static let kindValue = "calendar_alert"
    static let vaultKey = "vaultId"

    let alertId: String
    let eventId: String
    let dayKey: String
    let vaultId: String?

    var routeEventId: String {
        alertId.hasPrefix("external_event:") ? CalendarLink.externalEventProjectionId(eventId) : eventId
    }

    init?(userInfo: [AnyHashable: Any]) {
        guard userInfo[Self.kindKey] as? String == Self.kindValue,
              let alertId = userInfo["alertId"] as? String, !alertId.isEmpty,
              let eventId = userInfo["eventId"] as? String, !eventId.isEmpty
        else { return nil }
        self.alertId = alertId
        self.eventId = eventId
        self.dayKey = userInfo["dayKey"] as? String ?? ""
        self.vaultId = userInfo[Self.vaultKey] as? String
    }
}

enum CalendarAlertFormat {
    /// Privacy-safe relative timing body (R12: never includes event notes/description).
    static func body(isAllDay: Bool, startAtMs: Int64, fireAtMs: Int64) -> String {
        let diffMs = startAtMs - fireAtMs
        if isAllDay {
            if diffMs <= 0 { return CalendarAlertCopy.allDayToday }
            let remainingMinutes = Int(ceil(Double(diffMs) / 60_000.0))
            if remainingMinutes >= 1440 {
                return CalendarAlertCopy.startsInDays(max(1, Int((Double(remainingMinutes) / 1440.0).rounded())))
            }
            if remainingMinutes >= 60 {
                return CalendarAlertCopy.startsInHours(max(1, Int((Double(remainingMinutes) / 60.0).rounded())))
            }
            return CalendarAlertCopy.allDayUpcoming
        }
        if diffMs <= 0 {
            return abs(diffMs) < 60_000 ? CalendarAlertCopy.startingNow : CalendarAlertCopy.started
        }
        let remainingMinutes = Int(ceil(Double(diffMs) / 60_000.0))
        if remainingMinutes >= 1440, remainingMinutes % 1440 == 0 {
            return CalendarAlertCopy.startsInDays(remainingMinutes / 1440)
        }
        if remainingMinutes >= 60, remainingMinutes % 60 == 0 {
            return CalendarAlertCopy.startsInHours(remainingMinutes / 60)
        }
        return CalendarAlertCopy.startsInMinutes(max(1, remainingMinutes))
    }

    static func notification(
        for alert: UpcomingCalendarAlert,
        fireAt: Date,
        vaultId: String? = nil,
        followUpIndex: Int? = nil,
        snoozed: Bool = false
    ) -> ReminderNotification {
        let baseId = CalendarNotificationIds.identifier(for: alert.alertId)
        let identifier = snoozed ? CalendarNotificationIds.snoozeIdentifier(for: alert.alertId)
            : followUpIndex.map { CalendarNotificationIds.followUpIdentifier(base: baseId, index: $0) } ?? baseId
        let fireMs = Int64((fireAt.timeIntervalSince1970 * 1000).rounded(.down))
        let startDate = Date(timeIntervalSince1970: TimeInterval(alert.startAtMs) / 1000)
        let title = alert.title.trimmingCharacters(in: .whitespacesAndNewlines)
        var userInfo = [
            CalendarAlertTap.kindKey: CalendarAlertTap.kindValue,
            "alertId": alert.alertId,
            "eventId": alert.eventId,
            "dayKey": CalendarDates.key(startDate)
        ]
        userInfo[CalendarAlertTap.vaultKey] = vaultId
        if snoozed { userInfo[CalendarNotificationIds.snoozeFireKey] = String(fireAt.timeIntervalSince1970) }
        return ReminderNotification(
            reminderId: alert.alertId,
            targetType: alert.sourceType,
            targetId: alert.eventId,
            title: title.isEmpty ? CalendarAlertCopy.fallbackTitle : title,
            body: body(isAllDay: alert.isAllDay, startAtMs: alert.startAtMs, fireAtMs: fireMs),
            fireAt: fireAt,
            customIdentifier: identifier,
            categoryIdentifier: NotificationCategories.calendarAlert,
            extraUserInfo: userInfo
        )
    }
}

enum CalendarAlertCopy {
    static let fallbackTitle = String(localized: "Calendar")
    static let startingNow = String(localized: "Starting now")
    static let started = String(localized: "In progress")
    static let allDayToday = String(localized: "All day today")
    static let allDayUpcoming = String(localized: "All-day event")
    static let dismiss = String(localized: "Dismiss")
    static let snooze5m = String(localized: "Snooze 5m")
    static let snooze15m = String(localized: "Snooze 15m")
    static let testTitle = String(localized: "Test reminder")
    static let testBody = String(localized: "This is how your Memry reminder notifications will appear.")

    static func startsInMinutes(_ minutes: Int) -> String {
        String(localized: "Starts in \(minutes) min")
    }

    static func startsInHours(_ hours: Int) -> String {
        hours == 1 ? String(localized: "Starts in 1 hour") : String(localized: "Starts in \(hours) hours")
    }

    static func startsInDays(_ days: Int) -> String {
        days == 1 ? String(localized: "Starts in 1 day") : String(localized: "Starts in \(days) days")
    }
}
