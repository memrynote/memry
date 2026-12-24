import Foundation
import MemryCore
import Observation
import UserNotifications

// Schedules the bounded local notification window, including calendar alerts.

/// Whether this app may alert.
enum ReminderAuthorization: Equatable, Sendable {
    case notDetermined, allowed, denied
}

struct PendingReminderRequest: Sendable {
    let identifier: String
    let vaultId: String?
    let fireAt: Date?
}

@MainActor
final class NotificationOperations {
    private var tail: Task<Void, Never>?

    func run<T: Sendable>(_ work: @escaping @MainActor () async -> T) async -> T {
        let previous = tail
        let next = Task {
            await previous?.value
            return await work()
        }
        tail = Task { _ = await next.value }
        return await next.value
    }
}

/// The seam over `UNUserNotificationCenter`, so the scheduler is testable
/// without a permission prompt.
protocol ReminderNotificationCenter: Sendable {
    func authorization() async -> ReminderAuthorization
    func requestAuthorization() async -> Bool
    func pendingRequests() async -> [PendingReminderRequest]
    func deliveredIdentifiers() async -> [String]
    func add(_ notifications: [ReminderNotification]) async
    func removePending(_ identifiers: [String])
    func removeDelivered(_ identifiers: [String])
}

extension ReminderNotificationCenter {
    func pendingIdentifiers() async -> [String] {
        await pendingRequests().map(\.identifier)
    }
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

    func pendingRequests() async -> [PendingReminderRequest] {
        await UNUserNotificationCenter.current().pendingNotificationRequests().map {
            PendingReminderRequest(
                identifier: $0.identifier,
                vaultId: $0.content.userInfo[CalendarAlertTap.vaultKey] as? String,
                fireAt: ($0.content.userInfo[CalendarNotificationIds.snoozeFireKey] as? String)
                    .flatMap(Double.init).map(Date.init(timeIntervalSince1970:))
                    ?? ($0.trigger as? UNTimeIntervalNotificationTrigger)?.nextTriggerDate()
            )
        }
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
    private let operations = NotificationOperations()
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
        await operations.run { await self.replaceWindow(from: store) }
    }

    private var eligibleCalendar: CalendarStore? {
        guard let calendarStore, let settingsStore, settingsStore.isLoaded,
              settingsStore.vaultId == calendarStore.vaultId,
              settingsStore.reminderNotifications.notificationsEnabled,
              self !== Self.shared || LocalSettings.shared.isOn(.calendar) else { return nil }
        return calendarStore
    }

    private func replaceWindow(from store: TasksStore?) async {
        let settings = settingsStore
        if self === Self.shared, settings?.isLoaded != true { return }
        let calendar = eligibleCalendar
        let calendarPreferences = settings?.calendarNotifications
        let activeTasks = self === Self.shared && !LocalSettings.shared.isOn(.tasks) ? nil : store ?? tasksStore
        let now = activeTasks?.clock() ?? calendar?.clock() ?? Date()
        let preferences = settings?.reminderNotifications
            ?? ReminderNotificationSettings(notificationsEnabled: true, repeatIntervalMinutes: nil)
        authorization = await center.authorization()
        guard settingsStore === settings else { return }
        guard authorization == .allowed, preferences.notificationsEnabled else {
            await removeManagedNotifications(keepTest: true)
            return
        }
        let requests = await center.pendingRequests()
        let pending = Set(requests.map(\.identifier))
        let due: [DueReminderItem]
        if let activeTasks {
            guard let result = await activeTasks.read({ try $0.dueReminders(untilMs: nil) }) else { return }
            due = result
        } else {
            due = []
        }
        let calendarAlerts: [UpcomingCalendarAlert]
        if let calendar {
            guard let alerts = await loadCalendarAlerts(from: calendar, now: now, notifyExternal: calendarPreferences?.notifyExternalEvents == true)
            else { return }
            calendarAlerts = alerts
        } else {
            calendarAlerts = []
        }
        guard settingsStore === settings, (settings == nil || settings?.reminderNotifications == preferences),
              calendar === eligibleCalendar, calendarPreferences == settingsStore?.calendarNotifications,
              settingsStore?.reminderNotifications.notificationsEnabled != false else { return }

        let alertEnds = Dictionary(calendarAlerts.map {
            (CalendarNotificationIds.snoozeIdentifier(for: $0.alertId), $0.endAtMs)
        }, uniquingKeysWith: max)
        let testSlots = pending.contains(CalendarNotificationIds.testIdentifier) ? 1 : 0
        let limit = NotificationRequestBudget.limit(
            reserving: ReminderSchedulePlan.window,
            otherRequests: pending.count(where: { !CalendarNotificationIds.isManagedIdentifier($0) })
        )
        let validSnoozes = requests.compactMap { request -> (id: String, fire: Date)? in
            guard let calendar, request.vaultId == calendar.vaultId, let end = alertEnds[request.identifier],
                  let fire = request.fireAt, fire > now, fire.timeIntervalSince1970 * 1000 < Double(end)
            else { return nil }
            return (request.identifier, fire)
        }
        let snoozed = Set(validSnoozes.sorted { ($0.fire, $0.id) < ($1.fire, $1.id) }
            .prefix(max(0, limit - testSlots)).map(\.id))
        let plan = ReminderSchedulePlan.make(
            due: due,
            calendarAlerts: calendarAlerts,
            calendarVaultId: calendar?.vaultId,
            now: now,
            repeatIntervalMinutes: preferences.repeatIntervalMinutes.map(Int.init),
            pending: pending,
            window: limit - snoozed.count - testSlots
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

    private func loadCalendarAlerts(from calendarStore: CalendarStore, now: Date, notifyExternal: Bool) async -> [UpcomingCalendarAlert]? {
        let nowMs = Int64((now.timeIntervalSince1970 * 1000).rounded(.down))
        let horizonMs = CalendarNotificationIds.horizonMs
        let horizonEnd = now.addingTimeInterval(TimeInterval(horizonMs) / 1000)
        let core = calendarStore.core
        let local = TimeZone.current
        let zoneStart = Date(timeIntervalSince1970: 0)
        let zoneEnd = horizonEnd.addingTimeInterval(TimeInterval(CalendarEventRemindersValue.maxMinutes * 60))
        guard let (upcoming, sources) = await calendarStore.read({
            let names = try core.seriesTimezones()
            let device = CalendarDates.zone(from: zoneStart, to: zoneEnd, timeZone: local)
            var named: [String: CalendarZone] = [:]
            if !names.isEmpty {
                for name in Set(names + [local.identifier]) {
                    guard let zone = TimeZone(identifier: name) else { continue }
                    named[name] = name == local.identifier ? device : CalendarDates.zone(from: zoneStart, to: zoneEnd, timeZone: zone)
                }
            }
            let zones = SeriesZoneTables(device: device, named: named)
            let window = try core.activeAlerts(nowMs: nowMs, horizonMs: horizonMs, zones: zones)
            let includeExternal = notifyExternal && window.notifyExternalEvents
            let sources: [CalendarSourceRecord]? = includeExternal ? try core.sources() : nil
            return (
                includeExternal ? window.alerts : window.alerts.filter { $0.sourceType != "external_event" },
                sources
            )
        }) else { return nil }
        var alerts = upcoming
        if let sources {
            let eventKit = CalendarEventKitStore.shared
            eventKit.refreshAccess()
            eventKit.reloadCalendars(synced: sources)
            alerts.append(contentsOf: eventKit.activeAlerts(now: now, horizonMs: horizonMs, synced: sources))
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
        guard authorization == .allowed else { return false }
        return await operations.run {
            let test = ReminderNotification(
                reminderId: "test",
                targetType: "reminder",
                targetId: "test",
                title: CalendarAlertCopy.testTitle,
                body: CalendarAlertCopy.testBody,
                fireAt: Date().addingTimeInterval(2),
                customIdentifier: CalendarNotificationIds.testIdentifier,
                categoryIdentifier: ""
            )
            let pending = await self.center.pendingRequests()
            guard self.reserveSlot(for: test.identifier, among: pending) else { return false }
            await self.center.add([test])
            return true
        }
    }

    private func reserveSlot(for identifier: String, among requests: [PendingReminderRequest]) -> Bool {
        let pending = requests.filter { CalendarNotificationIds.isManagedIdentifier($0.identifier) }
        let limit = NotificationRequestBudget.limit(reserving: ReminderSchedulePlan.window, otherRequests: requests.count - pending.count)
        let removable = pending.filter {
            $0.identifier != identifier && $0.identifier != CalendarNotificationIds.testIdentifier
                && !$0.identifier.hasSuffix(".snooze")
        }.sorted { ($0.fireAt ?? .distantFuture, $0.identifier) > ($1.fireAt ?? .distantFuture, $1.identifier) }
        guard let evictions = NotificationRequestBudget.evictions(
            for: identifier, pending: pending.map(\.identifier), limit: limit,
            candidates: removable.map(\.identifier)
        ) else {
            Log.app.error("no available reminder notification slot")
            return false
        }
        center.removePending(evictions)
        scheduled.removeAll { evictions.contains($0.identifier) }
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
        await operations.run { self.removeCalendarAlert(alertId: alertId) }
    }

    private func removeCalendarAlert(alertId: String) {
        let identifiers = CalendarNotificationIds.allIdentifiers(for: alertId)
        center.removePending(identifiers)
        center.removeDelivered(identifiers)
    }

    /// A delayed response is actionable only for the current vault and a live alarm.
    func snoozeCalendarAlert(_ tap: CalendarAlertTap, minutes: Int = 5) async {
        await operations.run {
            guard let calendar = self.eligibleCalendar, tap.vaultId == calendar.vaultId,
                  let settings = self.settingsStore else { return }
            let preferences = settings.calendarNotifications
            let now = calendar.clock()
            guard await self.center.authorization() == .allowed,
                  let alerts = await self.loadCalendarAlerts(from: calendar, now: now, notifyExternal: preferences.notifyExternalEvents),
                  let alert = alerts.first(where: { $0.alertId == tap.alertId && $0.eventId == tap.eventId })
            else { return }
            let fireAt = now.addingTimeInterval(TimeInterval(minutes * 60))
            guard Double(alert.fireAtMs) <= now.timeIntervalSince1970 * 1000,
                  fireAt.timeIntervalSince1970 * 1000 < Double(alert.endAtMs) else { return }
            let pending = await self.center.pendingRequests()
            guard self.eligibleCalendar === calendar, self.settingsStore === settings,
                  settings.calendarNotifications == preferences else { return }
            self.removeCalendarAlert(alertId: alert.alertId)
            let removed = Set(CalendarNotificationIds.allIdentifiers(for: alert.alertId))
            let notification = CalendarAlertFormat.notification(for: alert, fireAt: fireAt, vaultId: calendar.vaultId, snoozed: true)
            guard self.reserveSlot(for: notification.identifier, among: pending.filter({ !removed.contains($0.identifier) }))
            else { return }
            await self.center.add([notification])
            if self.eligibleCalendar !== calendar || self.settingsStore !== settings || settings.calendarNotifications != preferences {
                self.removeCalendarAlert(alertId: alert.alertId)
            }
        }
    }

    func clearAll(vaultId: String? = nil) async {
        if let vaultId, let active = tasksStore?.vaultId ?? calendarStore?.vaultId, vaultId != active { return }
        pendingRefill?.cancel()
        tasksStore = nil
        settingsStore = nil
        calendarStore = nil
        await operations.run { await self.removeManagedNotifications(keepTest: false) }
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
