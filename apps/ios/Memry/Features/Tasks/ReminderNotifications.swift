import Foundation
import MemryCore
import Observation
import UserNotifications

// TP053, FR-061/062. Schedules the unified 60-slot local notification window
// (see ``ReminderSchedulePlan``) for reminders, follow-up repeats, and calendar
// event alerts, with permission management and test delivery.

/// Whether this app may alert.
enum ReminderAuthorization: Equatable, Sendable {
    case notDetermined, allowed, denied
}

/// The seam over `UNUserNotificationCenter`, so the scheduler is testable
/// without a permission prompt.
protocol ReminderNotificationCenter: Sendable {
    func authorization() async -> ReminderAuthorization
    func requestAuthorization() async -> Bool
    func pendingIdentifiers() async -> [String]
    func add(_ notifications: [ReminderNotification], now: Date) async
    func removePending(_ identifiers: [String])
    func removeDelivered(_ identifiers: [String])
}

/// The system center.
struct SystemReminderCenter: ReminderNotificationCenter {
    func authorization() async -> ReminderAuthorization {
        switch await UNUserNotificationCenter.current().notificationSettings().authorizationStatus {
        case .notDetermined: .notDetermined
        case .authorized, .provisional, .ephemeral: .allowed
        default: .denied
        }
    }

    func requestAuthorization() async -> Bool {
        do {
            return try await UNUserNotificationCenter.current().requestAuthorization(options: [.alert, .sound])
        } catch {
            Log.app.error("notification permission request failed")
            return false
        }
    }

    func pendingIdentifiers() async -> [String] {
        await UNUserNotificationCenter.current().pendingNotificationRequests().map(\.identifier)
    }

    func add(_ notifications: [ReminderNotification], now: Date) async {
        var failed = 0
        for notification in notifications {
            let interval = notification.fireAt.timeIntervalSince(now)
            guard interval > 0 else { continue }
            let content = UNMutableNotificationContent()
            content.title = notification.title
            content.body = notification.body
            content.sound = .default
            content.userInfo = notification.userInfo
            content.categoryIdentifier = notification.categoryIdentifier
            content.threadIdentifier = notification.targetType + "." + notification.targetId
            let trigger = UNTimeIntervalNotificationTrigger(timeInterval: interval, repeats: false)
            let request = UNNotificationRequest(identifier: notification.identifier, content: content, trigger: trigger)
            do {
                try await UNUserNotificationCenter.current().add(request)
            } catch {
                failed += 1
            }
        }
        if failed > 0 { Log.app.error("some reminder notifications were not scheduled", .count(failed)) }
    }

    func removePending(_ identifiers: [String]) {
        guard !identifiers.isEmpty else { return }
        UNUserNotificationCenter.current().removePendingNotificationRequests(withIdentifiers: identifiers)
    }

    func removeDelivered(_ identifiers: [String]) {
        guard !identifiers.isEmpty else { return }
        UNUserNotificationCenter.current().removeDeliveredNotifications(withIdentifiers: identifiers)
    }
}

/// Keeps the phone's pending notifications equal to the nearest unified window
/// of the open vault's reminders and calendar event alerts.
@MainActor
@Observable
final class ReminderScheduler {
    static let shared = ReminderScheduler(center: SystemReminderCenter())

    private(set) var beyondWindow = 0
    private(set) var scheduled: [ReminderNotification] = []
    private(set) var authorization: ReminderAuthorization = .notDetermined

    private let center: any ReminderNotificationCenter
    private var pendingRefill: Task<Void, Never>?
    @ObservationIgnored weak var tasksStore: TasksStore?
    @ObservationIgnored weak var calendarStore: CalendarStore?
    @ObservationIgnored weak var settingsStore: SettingsStore?

    init(center: any ReminderNotificationCenter) {
        self.center = center
    }

    func attach(tasks: TasksStore? = nil, calendar: CalendarStore? = nil, settings: SettingsStore? = nil) {
        if let tasks { tasksStore = tasks }
        if let calendar { calendarStore = calendar }
        if let settings { settingsStore = settings }
    }

    /// Reads due reminders, upcoming calendar alerts, and synced settings, then
    /// replaces this app's pending requests with the unified 60-slot window.
    func refill(from store: TasksStore? = nil) async {
        let activeTasks = store ?? tasksStore
        let now = activeTasks?.clock() ?? calendarStore?.clock() ?? Date()
        authorization = await center.authorization()
        let reminderSettings = settingsStore?.reminderNotifications
            ?? ReminderNotificationSettings(notificationsEnabled: true, repeatIntervalMinutes: nil)
        let due = if let activeTasks {
            await activeTasks.read { try $0.dueReminders(untilMs: nil) } ?? []
        } else {
            [DueReminderItem]()
        }
        let calendarAlerts = await loadCalendarAlerts(now: now)
        let plan = ReminderSchedulePlan.make(
            due: due,
            calendarAlerts: calendarAlerts,
            now: now,
            notificationsEnabled: reminderSettings.notificationsEnabled,
            repeatIntervalMinutes: reminderSettings.repeatIntervalMinutes.map(Int.init)
        )
        beyondWindow = plan.beyondWindow
        guard reminderSettings.notificationsEnabled else {
            let managed = await center.pendingIdentifiers().filter {
                CalendarNotificationIds.isManagedIdentifier($0) && $0 != CalendarNotificationIds.testIdentifier
            }
            center.removePending(managed)
            scheduled = []
            return
        }
        guard authorization == .allowed else {
            scheduled = []
            return
        }
        let keep = Set(plan.notifications.map(\.identifier))
        let stale = await center.pendingIdentifiers().filter {
            CalendarNotificationIds.isManagedIdentifier($0)
                && $0 != CalendarNotificationIds.testIdentifier
                && !keep.contains($0)
        }
        center.removePending(stale)
        await center.add(plan.notifications, now: now)
        scheduled = plan.notifications
        Log.app.info("reminder window refilled", .count(plan.notifications.count))
    }

    private func loadCalendarAlerts(now: Date) async -> [UpcomingCalendarAlert] {
        guard let calendarStore else { return [] }
        let nowMs = Int64((now.timeIntervalSince1970 * 1000).rounded(.down))
        let horizonMs = CalendarNotificationIds.horizonMs
        let horizonEnd = now.addingTimeInterval(TimeInterval(horizonMs) / 1000)
        let zone = CalendarDates.zone(from: now, to: horizonEnd)
        let core = calendarStore.core
        var alerts = await calendarStore.read {
            try core.upcomingAlerts(nowMs: nowMs, horizonMs: horizonMs, zone: zone)
        } ?? []
        let notifyExternal = settingsStore?.calendarNotifications.notifyExternalEvents
            ?? calendarStore.notifyExternalEvents
        if notifyExternal {
            let local = CalendarEventKitStore.shared.upcomingAlerts(
                now: now,
                horizonMs: horizonMs,
                synced: calendarStore.sources
            )
            alerts.append(contentsOf: local)
        }
        return alerts
    }

    func scheduleRefill(from store: TasksStore? = nil) {
        if let store { tasksStore = store }
        pendingRefill?.cancel()
        pendingRefill = Task { [weak self] in
            try? await Task.sleep(for: .milliseconds(300))
            guard !Task.isCancelled else { return }
            await self?.refill(from: store)
        }
    }

    func requestPermissionIfNeeded() async {
        authorization = await center.authorization()
        guard authorization == .notDetermined else { return }
        authorization = await center.requestAuthorization() ? .allowed : .denied
    }

    /// Schedules a one-shot test notification 2 seconds from now.
    func sendTest(now: Date = Date()) async -> Bool {
        await requestPermissionIfNeeded()
        guard authorization == .allowed else { return false }
        let test = ReminderNotification(
            reminderId: "test",
            targetType: "reminder",
            targetId: "test",
            title: CalendarAlertCopy.testTitle,
            body: CalendarAlertCopy.testBody,
            fireAt: now.addingTimeInterval(2),
            customIdentifier: CalendarNotificationIds.testIdentifier,
            categoryIdentifier: NotificationCategories.reminder
        )
        await center.add([test], now: now)
        return true
    }

    /// Pulls a reminder's primary and follow-up pending requests and delivered banners.
    func forget(reminderId: String) {
        let identifiers = CalendarNotificationIds.allReminderIdentifiers(for: reminderId)
        center.removePending(identifiers)
        center.removeDelivered(identifiers)
    }

    /// Pulls a calendar alert's primary, snoozed, and follow-up requests and banners.
    func forgetCalendarAlert(alertId: String) {
        let identifiers = CalendarNotificationIds.allIdentifiers(for: alertId)
            + [CalendarNotificationIds.identifier(for: alertId) + ".snooze"]
        center.removePending(identifiers)
        center.removeDelivered(identifiers)
    }

    /// Schedules a one-shot snoozed calendar alert notification.
    func snoozeCalendarAlert(_ tap: CalendarAlertTap, minutes: Int = 5, now: Date = Date()) async {
        forgetCalendarAlert(alertId: tap.alertId)
        let fireAt = now.addingTimeInterval(TimeInterval(minutes * 60))
        let snoozed = CalendarAlertFormat.snoozedNotification(from: tap, fireAt: fireAt)
        await center.add([snoozed], now: now)
    }

    func clearAll() async {
        pendingRefill?.cancel()
        let ours = await center.pendingIdentifiers().filter(CalendarNotificationIds.isManagedIdentifier)
        center.removePending(ours)
        scheduled = []
        beyondWindow = 0
    }
}
