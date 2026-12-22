import Foundation
import MemryCore
import Observation
import UserNotifications

// Schedules the bounded local notification window, including calendar alerts.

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
    func deliveredIdentifiers() async -> [String]
    func add(_ notifications: [ReminderNotification]) async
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

    func deliveredIdentifiers() async -> [String] {
        await UNUserNotificationCenter.current().deliveredNotifications().map { $0.request.identifier }
    }

    func add(_ notifications: [ReminderNotification]) async {
        var failed = 0
        for notification in notifications {
            let interval = notification.fireAt.timeIntervalSinceNow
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
    private var operation: Task<Void, Never>?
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
        await serialize { await $0.replaceWindow(from: store) }
    }

    private func serialize(_ work: @escaping @MainActor (ReminderScheduler) async -> Void) async {
        let previous = operation
        let next = Task { [weak self] in
            await previous?.value
            if let self { await work(self) }
        }
        operation = next
        await next.value
    }

    private func replaceWindow(from store: TasksStore?) async {
        if self === Self.shared, settingsStore?.isLoaded != true { return }
        let activeTasks = self === Self.shared && !LocalSettings.shared.isOn(.tasks) ? nil : store ?? tasksStore
        let now = activeTasks?.clock() ?? calendarStore?.clock() ?? Date()
        authorization = await center.authorization()
        let preferences = settingsStore?.reminderNotifications
            ?? ReminderNotificationSettings(notificationsEnabled: true, repeatIntervalMinutes: nil)
        guard authorization == .allowed, preferences.notificationsEnabled else {
            await removeManagedNotifications(keepTest: true)
            return
        }
        let pending = Set(await center.pendingIdentifiers())
        let due: [DueReminderItem]
        if let activeTasks {
            guard let result = await activeTasks.read({ try $0.dueReminders(untilMs: nil) }) else { return }
            due = result
        } else {
            due = []
        }
        let minutes = preferences.repeatIntervalMinutes.map(Int.init)
        let lookback = (5 + (minutes ?? 0) * CalendarNotificationIds.maxFollowUps) * 60
        guard let calendarAlerts = await loadCalendarAlerts(now: now, lookback: lookback) else { return }
        let snoozed = Set(calendarAlerts.compactMap { alert -> String? in
            let id = CalendarNotificationIds.identifier(for: alert.alertId) + ".snooze"
            guard Double(alert.endAtMs) / 1_000 > now.timeIntervalSince1970, pending.contains(id) else { return nil }
            return id
        })
        let plan = ReminderSchedulePlan.make(
            due: due,
            calendarAlerts: calendarAlerts,
            now: now,
            repeatIntervalMinutes: minutes,
            pending: pending,
            window: ReminderSchedulePlan.window - snoozed.count
        )
        let keep = Set(plan.notifications.map(\.identifier)).union(snoozed)
        let stale = pending.filter {
            CalendarNotificationIds.isManagedIdentifier($0)
                && $0 != CalendarNotificationIds.testIdentifier
                && !keep.contains($0)
        }
        center.removePending(Array(stale))
        await center.add(plan.notifications)
        scheduled = plan.notifications
        beyondWindow = plan.beyondWindow
        Log.app.info("reminder window refilled", .count(plan.notifications.count))
    }

    private func loadCalendarAlerts(now: Date, lookback: Int) async -> [UpcomingCalendarAlert]? {
        guard let calendarStore, self !== Self.shared || LocalSettings.shared.isOn(.calendar) else { return [] }
        let from = now.addingTimeInterval(-TimeInterval(lookback))
        let nowMs = Int64((from.timeIntervalSince1970 * 1000).rounded(.down))
        let horizonMs = CalendarNotificationIds.horizonMs + Int64(lookback) * 1_000
        let horizonEnd = from.addingTimeInterval(TimeInterval(horizonMs) / 1000)
        let core = calendarStore.core
        let local = TimeZone.current
        let notifyExternal = settingsStore?.calendarNotifications.notifyExternalEvents == true
        let zoneEnd = horizonEnd.addingTimeInterval(TimeInterval(CalendarEventRemindersValue.maxMinutes * 60))
        guard let (upcoming, sources) = await calendarStore.read({
            let names = try core.seriesTimezones()
            let device = CalendarDates.zone(from: from, to: zoneEnd, timeZone: local)
            var named: [String: CalendarZone] = [:]
            if !names.isEmpty {
                for name in Set(names + [local.identifier]) {
                    guard let zone = TimeZone(identifier: name) else { continue }
                    named[name] = CalendarDates.zone(from: Date(timeIntervalSince1970: 0), to: zoneEnd, timeZone: zone)
                }
            }
            let zones = SeriesZoneTables(device: device, named: named)
            return (
                try core.upcomingAlerts(nowMs: nowMs, horizonMs: horizonMs, zones: zones),
                notifyExternal ? try core.sources() : []
            )
        }) else { return nil }
        var alerts = upcoming
        if notifyExternal {
            let eventKit = CalendarEventKitStore.shared
            eventKit.refreshAccess()
            eventKit.reloadCalendars(synced: sources)
            alerts.append(contentsOf: eventKit.upcomingAlerts(now: from, horizonMs: horizonMs))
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

    func requestPermissionIfNeeded(forTest: Bool = false) async {
        guard forTest || settingsStore?.reminderNotifications.notificationsEnabled != false else { return }
        authorization = await center.authorization()
        guard authorization == .notDetermined else { return }
        authorization = await center.requestAuthorization() ? .allowed : .denied
    }

    /// Schedules a one-shot test notification 2 seconds from now.
    func sendTest() async -> Bool {
        await requestPermissionIfNeeded(forTest: true)
        let now = Date()
        guard authorization == .allowed else { return false }
        let test = ReminderNotification(
            reminderId: "test",
            targetType: "reminder",
            targetId: "test",
            title: CalendarAlertCopy.testTitle,
            body: CalendarAlertCopy.testBody,
            fireAt: now.addingTimeInterval(2),
            customIdentifier: CalendarNotificationIds.testIdentifier,
            categoryIdentifier: ""
        )
        await center.add([test])
        return true
    }

    /// Pulls a reminder's primary and follow-up pending requests and delivered banners.
    func forget(reminderId: String) {
        let identifiers = CalendarNotificationIds.allReminderIdentifiers(for: reminderId)
        center.removePending(identifiers)
        center.removeDelivered(identifiers)
    }

    /// Pulls a calendar alert's primary, snoozed, and follow-up requests and banners.
    func forgetCalendarAlert(alertId: String) async {
        await serialize { $0.removeCalendarAlert(alertId: alertId) }
    }

    private func removeCalendarAlert(alertId: String) {
        let snoozeId = CalendarNotificationIds.identifier(for: alertId) + ".snooze"
        let identifiers = CalendarNotificationIds.allIdentifiers(for: alertId) + [snoozeId]
        center.removePending(identifiers)
        center.removeDelivered(identifiers)
    }

    /// Schedules a one-shot snoozed calendar alert notification.
    func snoozeCalendarAlert(_ tap: CalendarAlertTap, minutes: Int = 5, now: Date = Date()) async {
        await serialize { scheduler in
            scheduler.removeCalendarAlert(alertId: tap.alertId)
            guard scheduler.settingsStore?.reminderNotifications.notificationsEnabled != false else { return }
            let fireAt = now.addingTimeInterval(TimeInterval(minutes * 60))
            guard fireAt.timeIntervalSince1970 * 1_000 < Double(tap.endAtMs) else { return }
            let notification = CalendarAlertFormat.snoozedNotification(from: tap, fireAt: fireAt)
            let pending = await scheduler.center.pendingIdentifiers()
                .filter(CalendarNotificationIds.isManagedIdentifier)
            if pending.count >= ReminderSchedulePlan.window {
                guard let last = scheduler.scheduled.last(where: { pending.contains($0.identifier) }) else {
                    Log.app.error("no available calendar snooze notification slot")
                    return
                }
                scheduler.center.removePending([last.identifier])
            }
            await scheduler.center.add([notification])
        }
    }

    func clearAll(vaultId: String? = nil) async {
        if let vaultId, let active = tasksStore?.vaultId ?? calendarStore?.vaultId, vaultId != active { return }
        pendingRefill?.cancel()
        tasksStore = nil
        settingsStore = nil
        calendarStore = nil
        await serialize { await $0.removeManagedNotifications(keepTest: false) }
    }

    private func removeManagedNotifications(keepTest: Bool) async {
        let managed: (String) -> Bool = {
            CalendarNotificationIds.isManagedIdentifier($0) && (!keepTest || $0 != CalendarNotificationIds.testIdentifier)
        }
        center.removePending(await center.pendingIdentifiers().filter(managed))
        center.removeDelivered(await center.deliveredIdentifiers().filter(managed))
        scheduled = []
        beyondWindow = 0
    }
}
