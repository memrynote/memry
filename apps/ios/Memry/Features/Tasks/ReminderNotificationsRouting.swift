import MemryCore
import Observation
import SwiftUI
import UserNotifications

// TP053, FR-061/062. The two ends of a reminder or calendar alert notification:
//
// * **Refill** — ``SwiftUI/View/reminderScheduling(store:)`` keeps the
//   pending window current on appear, foreground, task writes, and sync.
// * **Tap & actions** — ``ReminderNotificationDelegate`` handles default taps,
//   Dismiss, and Snooze for both reminder notifications and calendar event alerts.

/// What a tapped reminder notification points at.
struct ReminderTap: Equatable, Sendable {
    let reminderId: String
    let targetType: String
    let targetId: String

    /// Reads a notification's `userInfo`; `nil` for calendar alerts or foreign notifications.
    init?(userInfo: [AnyHashable: Any]) {
        guard userInfo[CalendarAlertTap.kindKey] as? String != CalendarAlertTap.kindValue else { return nil }
        guard let targetType = userInfo["targetType"] as? String,
              let targetId = userInfo["targetId"] as? String,
              !targetId.isEmpty else { return nil }
        self.init(reminderId: userInfo["reminderId"] as? String ?? "", targetType: targetType, targetId: targetId)
    }

    init(reminderId: String, targetType: String, targetId: String) {
        self.reminderId = reminderId
        self.targetType = targetType
        self.targetId = targetId
    }

    /// Where a tap goes: a task opens in the Tasks tab; any other target
    /// (note, journal, highlight) selects Notes.
    @MainActor
    func open(in router: TasksRouter) {
        if targetType == "task" {
            router.openTask(targetId)
        } else {
            router.selectedTab = .notes
        }
    }
}

/// The hand-off from the notification delegate to the vault shell.
@MainActor
@Observable
final class ReminderTaps {
    static let shared = ReminderTaps()

    private(set) var pending: ReminderTap?

    func receive(_ tap: ReminderTap) {
        pending = tap
    }

    /// The waiting tap, once.
    func take() -> ReminderTap? {
        defer { pending = nil }
        return pending
    }
}

/// Pure action router extracted for unit testability alongside `ReminderNotificationDelegate`.
@MainActor
enum NotificationResponseRouter {
    static func handle(
        actionIdentifier: String,
        userInfo: [AnyHashable: Any],
        scheduler: ReminderScheduler = .shared,
        reminderTaps: ReminderTaps = .shared,
        calendarLinks: CalendarLinks = .shared,
        inboxLinks: InboxLinks = .shared
    ) async {
        if let calTap = CalendarAlertTap(userInfo: userInfo) {
            await handleCalendarAlert(actionIdentifier: actionIdentifier, tap: calTap, scheduler: scheduler, calendarLinks: calendarLinks)
            return
        }
        if let tap = ReminderTap(userInfo: userInfo) {
            await handleReminder(actionIdentifier: actionIdentifier, tap: tap, scheduler: scheduler, reminderTaps: reminderTaps)
            return
        }
        if userInfo[InboxNotificationIds.routeKey] != nil,
           actionIdentifier == UNNotificationDefaultActionIdentifier {
            inboxLinks.request()
        }
    }

    private static func handleCalendarAlert(
        actionIdentifier: String,
        tap: CalendarAlertTap,
        scheduler: ReminderScheduler,
        calendarLinks: CalendarLinks
    ) async {
        switch actionIdentifier {
        case NotificationCategories.dismissAction:
            await scheduler.forgetCalendarAlert(alertId: tap.alertId)
        case NotificationCategories.snoozeCalendarAction:
            await scheduler.snoozeCalendarAlert(tap, minutes: 5)
        case UNNotificationDefaultActionIdentifier:
            await scheduler.forgetCalendarAlert(alertId: tap.alertId)
            let day = tap.dayKey.isEmpty ? nil : tap.dayKey
            calendarLinks.request(CalendarLink(date: day, event: tap.routeEventId))
        default:
            break
        }
    }

    private static func handleReminder(
        actionIdentifier: String,
        tap: ReminderTap,
        scheduler: ReminderScheduler,
        reminderTaps: ReminderTaps
    ) async {
        guard tap.reminderId != "test" else { return }
        if !tap.reminderId.isEmpty {
            scheduler.forget(reminderId: tap.reminderId)
        }
        switch actionIdentifier {
        case NotificationCategories.dismissAction:
            if !tap.reminderId.isEmpty, let tasksStore = scheduler.tasksStore {
                _ = await tasksStore.dismissReminder(tap.reminderId, scheduler: scheduler)
            }
        case NotificationCategories.snoozeReminderAction:
            if !tap.reminderId.isEmpty, let tasksStore = scheduler.tasksStore {
                let until = tasksStore.clock().addingTimeInterval(15 * 60)
                _ = await tasksStore.snoozeReminder(tap.reminderId, until: until, scheduler: scheduler)
            }
        case UNNotificationDefaultActionIdentifier:
            reminderTaps.receive(tap)
        default:
            break
        }
    }
}

/// The app's notification delegate: shows a reminder that fires while Memry is
/// open, and forwards taps and actions to ``NotificationResponseRouter``.
final class ReminderNotificationDelegate: NSObject, UNUserNotificationCenterDelegate, Sendable {
    static let shared = ReminderNotificationDelegate()

    // The completion-handler forms, finished on the main actor. The `async`
    // forms let the system complete the response off the main thread, and
    // UIKit's snapshot update after a notification tap then asserts "Call must
    // be made on main thread" and terminates the app (seen on iOS 26).
    func userNotificationCenter(
        _ center: UNUserNotificationCenter,
        willPresent notification: UNNotification,
        withCompletionHandler completionHandler: @escaping (UNNotificationPresentationOptions) -> Void
    ) {
        completionHandler([.banner, .list, .sound])
    }

    func userNotificationCenter(
        _ center: UNUserNotificationCenter,
        didReceive response: UNNotificationResponse,
        withCompletionHandler completionHandler: @escaping () -> Void
    ) {
        let actionIdentifier = response.actionIdentifier
        let userInfo = ReminderUserInfoBox(response.notification.request.content.userInfo)
        let done = ReminderCompletion(completionHandler)
        Task { @MainActor in
            await NotificationResponseRouter.handle(actionIdentifier: actionIdentifier, userInfo: userInfo.value)
            done.call()
        }
    }
}

private struct ReminderUserInfoBox: @unchecked Sendable {
    let value: [AnyHashable: Any]
    init(_ value: [AnyHashable: Any]) { self.value = value }
}

private struct ReminderCompletion: @unchecked Sendable {
    let call: () -> Void

    init(_ call: @escaping () -> Void) {
        self.call = call
    }
}

extension View {
    /// Keeps the phone's reminder notifications equal to the nearest window of
    /// this store's vault (FR-062).
    func reminderScheduling(store: TasksStore, scheduler: ReminderScheduler = .shared) -> some View {
        modifier(ReminderScheduling(store: store, scheduler: scheduler))
    }
}

private struct ReminderScheduling: ViewModifier {
    let store: TasksStore
    let scheduler: ReminderScheduler
    @Environment(\.scenePhase) private var scenePhase

    func body(content: Content) -> some View {
        content
            .task {
                scheduler.attach(tasks: store)
                scheduler.scheduleRefill(from: store)
            }
            .onChange(of: scenePhase) { _, phase in
                if phase == .active { scheduler.scheduleRefill(from: store) }
            }
            .onChange(of: store.ordered) { scheduler.scheduleRefill(from: store) }
            .onChange(of: store.isSyncing) { _, syncing in
                if !syncing { scheduler.scheduleRefill(from: store) }
            }
    }
}
