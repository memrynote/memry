import Foundation
import MemryCore

/// One local notification the scheduler asks for.
struct ReminderNotification: Equatable, Sendable {
    static let identifierPrefix = "memry.reminder."

    let reminderId: String
    let targetType: String
    let targetId: String
    let title: String
    let body: String
    let fireAt: Date
    let customIdentifier: String?
    let categoryIdentifier: String
    let extraUserInfo: [String: String]

    init(
        reminderId: String,
        targetType: String,
        targetId: String,
        title: String,
        body: String,
        fireAt: Date,
        customIdentifier: String? = nil,
        categoryIdentifier: String = NotificationCategories.reminder,
        extraUserInfo: [String: String] = [:]
    ) {
        self.reminderId = reminderId
        self.targetType = targetType
        self.targetId = targetId
        self.title = title
        self.body = body
        self.fireAt = fireAt
        self.customIdentifier = customIdentifier
        self.categoryIdentifier = categoryIdentifier
        self.extraUserInfo = extraUserInfo
    }

    var identifier: String { customIdentifier ?? (Self.identifierPrefix + reminderId) }

    /// What a tap or action hands back to the shell (`ReminderTap` / `CalendarAlertTap`).
    var userInfo: [String: String] {
        var info = extraUserInfo
        info["reminderId"] = reminderId
        info["targetType"] = targetType
        info["targetId"] = targetId
        return info
    }
}

/// The nearest unified window of schedulable reminders, calendar alerts, and follow-up repeats.
struct ReminderSchedulePlan: Equatable, Sendable {
    /// iOS keeps 64 pending requests per app; four stay free for Inbox.
    static let window = 60

    let notifications: [ReminderNotification]
    /// Schedulable primary notifications past the window, waiting for a refill.
    let beyondWindow: Int

    private struct PlannedPrimary {
        let notification: ReminderNotification
        let endAt: Date?
        let calendarAlert: UpcomingCalendarAlert?
    }

    /// Backwards-compatible reminder-only entry point.
    static func make(_ due: [DueReminderItem], now: Date, window: Int = window) -> ReminderSchedulePlan {
        make(due: due, calendarAlerts: [], now: now, notificationsEnabled: true, repeatIntervalMinutes: nil, window: window)
    }

    /// Unified 60-slot planner combining reminders, calendar event alerts, and repeats.
    static func make(
        due: [DueReminderItem],
        calendarAlerts: [UpcomingCalendarAlert] = [],
        now: Date,
        notificationsEnabled: Bool = true,
        repeatIntervalMinutes: Int? = nil,
        window: Int = window
    ) -> ReminderSchedulePlan {
        guard notificationsEnabled, window > 0 else {
            return ReminderSchedulePlan(notifications: [], beyondWindow: 0)
        }
        let nowMs = Int64((now.timeIntervalSince1970 * 1000).rounded(.down))

        var primaries: [PlannedPrimary] = due
            .filter { $0.targetExists && !$0.targetCompleted && $0.fireAtMs > nowMs }
            .map { item in
                let content = text(of: item)
                let fireAt = Date(timeIntervalSince1970: TimeInterval(item.fireAtMs) / 1000)
                let notification = ReminderNotification(
                    reminderId: item.reminder.id,
                    targetType: item.reminder.targetType,
                    targetId: item.reminder.targetId,
                    title: content.title,
                    body: content.body,
                    fireAt: fireAt
                )
                return PlannedPrimary(notification: notification, endAt: nil, calendarAlert: nil)
            }

        for alert in calendarAlerts where alert.fireAtMs > nowMs && alert.endAtMs > nowMs {
            let fireAt = Date(timeIntervalSince1970: TimeInterval(alert.fireAtMs) / 1000)
            let endAt = Date(timeIntervalSince1970: TimeInterval(alert.endAtMs) / 1000)
            primaries.append(PlannedPrimary(
                notification: CalendarAlertFormat.notification(for: alert, fireAt: fireAt),
                endAt: endAt,
                calendarAlert: alert
            ))
        }

        primaries.sort { lhs, rhs in
            if lhs.notification.fireAt != rhs.notification.fireAt {
                return lhs.notification.fireAt < rhs.notification.fireAt
            }
            return lhs.notification.identifier < rhs.notification.identifier
        }

        let selectedPrimaries = Array(primaries.prefix(window))
        let beyond = max(0, primaries.count - window)
        var scheduled = selectedPrimaries.map(\.notification)

        if let intervalMinutes = repeatIntervalMinutes, intervalMinutes > 0, scheduled.count < window {
            let intervalSeconds = TimeInterval(intervalMinutes * 60)
            var followUps: [ReminderNotification] = []
            for entry in selectedPrimaries {
                for index in 1 ... CalendarNotificationIds.maxFollowUps {
                    let repeatFire = entry.notification.fireAt.addingTimeInterval(intervalSeconds * Double(index))
                    if let endAt = entry.endAt, repeatFire >= endAt { break }
                    if let alert = entry.calendarAlert {
                        followUps.append(CalendarAlertFormat.notification(for: alert, fireAt: repeatFire, followUpIndex: index))
                    } else {
                        let base = entry.notification
                        followUps.append(ReminderNotification(
                            reminderId: base.reminderId,
                            targetType: base.targetType,
                            targetId: base.targetId,
                            title: base.title,
                            body: base.body,
                            fireAt: repeatFire,
                            customIdentifier: CalendarNotificationIds.followUpIdentifier(base: base.identifier, index: index),
                            categoryIdentifier: base.categoryIdentifier,
                            extraUserInfo: base.extraUserInfo
                        ))
                    }
                }
            }
            followUps.sort { lhs, rhs in
                if lhs.fireAt != rhs.fireAt { return lhs.fireAt < rhs.fireAt }
                return lhs.identifier < rhs.identifier
            }
            scheduled.append(contentsOf: followUps.prefix(window - scheduled.count))
        }

        return ReminderSchedulePlan(notifications: scheduled, beyondWindow: beyond)
    }

    /// Never the reminder's note: iOS stores notification text in plaintext
    /// outside the vault (spec 002 research R12).
    private static func text(of item: DueReminderItem) -> (title: String, body: String) {
        if item.reminder.targetType == "journal",
           let longDate = JournalCopy.notificationLongDate(item.reminder.targetId) {
            return (JournalCopy.notificationTitle, JournalCopy.notificationBody(longDate: longDate))
        }
        let title = nonEmpty(item.targetTitle) ?? nonEmpty(item.reminder.title) ?? TasksCopy.reminderNotificationDefault
        let due = nonEmpty(item.targetDueDate).flatMap { dueLabel(date: $0, time: nonEmpty(item.targetDueTime)) }
        let context = [due.map(TasksCopy.reminderNotificationDue), nonEmpty(item.targetProject)]
            .compactMap(\.self)
            .joined(separator: " · ")
        let body = context.isEmpty ? TasksCopy.reminderNotificationBody(targetType: item.reminder.targetType) : context
        return (title, body)
    }

    static func dueLabel(date: String, time: String?, locale: Locale = .current) -> String? {
        let parts = date.split(separator: "-").compactMap { Int($0) }
        guard parts.count == 3 else { return nil }
        let clock = time?.split(separator: ":").compactMap { Int($0) } ?? []
        var components = DateComponents(year: parts[0], month: parts[1], day: parts[2])
        components.hour = clock.first ?? 0
        components.minute = clock.count > 1 ? clock[1] : 0
        var calendar = Calendar(identifier: .gregorian)
        calendar.locale = locale
        guard let at = calendar.date(from: components) else { return nil }
        let day = at.formatted(Date.FormatStyle(locale: locale).weekday(.abbreviated).month(.abbreviated).day())
        guard clock.count == 2 else { return day }
        let hour = at.formatted(Date.FormatStyle(locale: locale).hour().minute())
        return String(localized: "\(day), \(hour)", comment: "Reminder notification: a due day, then its time")
    }

    private static func nonEmpty(_ value: String?) -> String? {
        guard let value, !value.isEmpty else { return nil }
        return value
    }
}
