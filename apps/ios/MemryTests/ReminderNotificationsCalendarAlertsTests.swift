import Foundation
import MemryCore
import Testing
import UserNotifications

@testable import Memry

@MainActor
@Suite("Reminder notifications & calendar alerts", .serialized)
struct ReminderNotificationsCalendarAlertsTests {
    private static func makeDueReminder(
        id: String,
        targetId: String = "task-1",
        title: String = "Call dentist",
        fireAt: Date
    ) -> DueReminderItem {
        let ms = Int64((fireAt.timeIntervalSince1970 * 1000).rounded(.down))
        let iso = CalendarDates.iso(fireAt)
        return DueReminderItem(
            reminder: ReminderItem(
                id: id,
                targetType: "task",
                targetId: targetId,
                remindAt: iso,
                title: title,
                note: "SECRET PRIVATE REMINDER NOTE",
                status: "pending",
                snoozedUntil: nil
            ),
            fireAt: iso,
            fireAtMs: ms,
            targetTitle: title,
            targetExists: true,
            targetCompleted: false,
            targetDueDate: nil, targetDueTime: nil, targetProject: nil
        )
    }

    private static func makeAlert(
        id: String,
        title: String = "Design review",
        startAt: Date,
        durationMinutes: Int = 30,
        minutesBefore: UInt32 = 15,
        isAllDay: Bool = false
    ) -> UpcomingCalendarAlert {
        let startMs = Int64((startAt.timeIntervalSince1970 * 1000).rounded(.down))
        let endMs = startMs + Int64(durationMinutes) * 60_000
        let fireMs = startMs - Int64(minutesBefore) * 60_000
        return UpcomingCalendarAlert(
            alertId: "event:\(id):\(startMs):\(minutesBefore)",
            sourceType: "event",
            eventId: id,
            title: title,
            startAt: CalendarDates.iso(startAt),
            startAtMs: startMs,
            endAtMs: endMs,
            fireAtMs: fireMs,
            isAllDay: isAllDay,
            minutesBefore: minutesBefore
        )
    }

    private static func openTestVault() throws -> (Vault, any SettingsProtocol, any VaultCalendarProtocol) {
        let dir = FileManager.default.temporaryDirectory
            .appendingPathComponent("memry-notif-cal-\(UUID().uuidString)")
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        let vault = try Vault.open(vaultId: "vault-notif-cal", directory: dir.path)
        let keychain = TaskTestKeychain()
        return (vault, try vault.settings(store: keychain), try vault.calendar(store: keychain))
    }

    @Test func disabled_notifications_schedule_zero_items_and_clear_pending() async throws {
        let now = Date(timeIntervalSince1970: 1_790_000_000)
        let (_, settingsCore, _) = try Self.openTestVault()
        let settingsStore = SettingsStore(core: settingsCore)
        await settingsStore.load()
        await settingsStore.setReminderNotifications(enabled: false, repeatIntervalMinutes: 10)

        let center = FakeReminderCenter(authorization: .allowed)
        center.preload("memry.reminder.old", ReminderNotification(
            reminderId: "old", targetType: "task", targetId: "t1", title: "Old", body: "Task", fireAt: now.addingTimeInterval(300)
        ))
        center.preload("memry.cal.old", ReminderNotification(
            reminderId: "old-cal", targetType: "event", targetId: "e1", title: "Old Cal", body: "Starts in 5 min",
            fireAt: now.addingTimeInterval(300), customIdentifier: "memry.cal.old"
        ))

        let scheduler = ReminderScheduler(center: center)
        scheduler.attach(settings: settingsStore)
        await scheduler.refill()

        #expect(scheduler.scheduled.isEmpty)
        #expect(center.pending.isEmpty)
    }

    @Test func repeat_followups_fill_remaining_slots_without_starving_primaries() {
        let now = Date(timeIntervalSince1970: 1_790_000_000)

        // 55 primary reminders + 10m repeat -> 55 primaries + 5 follow-ups = 60 total
        let fiftyFive = (0 ..< 55).map { idx in
            Self.makeDueReminder(id: "rem-\(idx)", fireAt: now.addingTimeInterval(TimeInterval((idx + 1) * 300)))
        }
        let partial = ReminderSchedulePlan.make(
            due: fiftyFive,
            now: now,
            repeatIntervalMinutes: 10
        )
        #expect(partial.notifications.count == 60)
        #expect(partial.beyondWindow == 0)
        let isFollowUp: (ReminderNotification) -> Bool = { notif in
            notif.identifier.hasSuffix(".r1") || notif.identifier.hasSuffix(".r2") || notif.identifier.hasSuffix(".r3")
        }
        let primaryCount = partial.notifications.count { !isFollowUp($0) }
        let repeatCount = partial.notifications.count(where: isFollowUp)
        #expect(primaryCount == 55)
        #expect(repeatCount == 5)

        // 65 primaries + repeat -> 60 primaries, 0 repeats, 5 beyondWindow
        let sixtyFive = (0 ..< 65).map { idx in
            Self.makeDueReminder(id: "rem-\(idx)", fireAt: now.addingTimeInterval(TimeInterval((idx + 1) * 300)))
        }
        let saturated = ReminderSchedulePlan.make(
            due: sixtyFive,
            now: now,
            repeatIntervalMinutes: 10
        )
        #expect(saturated.notifications.count == 60)
        #expect(saturated.beyondWindow == 5)
        #expect(saturated.notifications.allSatisfy { !isFollowUp($0) })
    }

    @Test func calendar_event_followups_stop_at_event_end() {
        let now = Date(timeIntervalSince1970: 1_790_000_000)
        // Event starts in 20m, lasts 10m (ends at +30m). Reminder 5m before -> fires at +15m.
        // Repeat interval = 10m -> r1 at +25m (< +30m, kept), r2 at +35m (>= +30m, dropped).
        let alert = Self.makeAlert(
            id: "short-ev",
            title: "Quick check-in",
            startAt: now.addingTimeInterval(20 * 60),
            durationMinutes: 10,
            minutesBefore: 5
        )
        let plan = ReminderSchedulePlan.make(
            due: [],
            calendarAlerts: [alert],
            now: now,
            repeatIntervalMinutes: 10
        )
        let ids = plan.notifications.map(\.identifier)
        let base = CalendarNotificationIds.identifier(for: alert.alertId)
        #expect(ids == [base, "\(base).r1"])
    }

    @Test func forget_removes_primary_and_repeat_notifications() {
        let now = Date(timeIntervalSince1970: 1_790_000_000)
        let center = FakeReminderCenter(authorization: .allowed)
        let scheduler = ReminderScheduler(center: center)

        for suffix in ["", ".r1", ".r2", ".r3"] {
            let id = "memry.reminder.rem-42\(suffix)"
            center.preload(id, ReminderNotification(
                reminderId: "rem-42", targetType: "task", targetId: "t1", title: "Task", body: "Task reminder",
                fireAt: now.addingTimeInterval(300), customIdentifier: id
            ))
        }
        center.preload("memry.reminder.other", ReminderNotification(
            reminderId: "other", targetType: "task", targetId: "t2", title: "Other", body: "Task reminder",
            fireAt: now.addingTimeInterval(300)
        ))

        scheduler.forget(reminderId: "rem-42")

        #expect(Array(center.pending.keys) == ["memry.reminder.other"])
        #expect(Set(center.removedDelivered) == Set([
            "memry.reminder.rem-42",
            "memry.reminder.rem-42.r1",
            "memry.reminder.rem-42.r2",
            "memry.reminder.rem-42.r3"
        ]))
    }

    @Test func calendar_alert_formatting_is_privacy_safe() {
        let startMs: Int64 = 1_790_000_000_000
        #expect(CalendarAlertFormat.body(isAllDay: false, startAtMs: startMs, fireAtMs: startMs) == CalendarAlertCopy.startingNow)
        #expect(CalendarAlertFormat.body(isAllDay: false, startAtMs: startMs, fireAtMs: startMs - 15 * 60_000) == CalendarAlertCopy.startsInMinutes(15))
        #expect(CalendarAlertFormat.body(isAllDay: false, startAtMs: startMs, fireAtMs: startMs - 60 * 60_000) == CalendarAlertCopy.startsInHours(1))
        #expect(CalendarAlertFormat.body(isAllDay: false, startAtMs: startMs, fireAtMs: startMs - 1440 * 60_000) == CalendarAlertCopy.startsInDays(1))
        #expect(CalendarAlertFormat.body(isAllDay: true, startAtMs: startMs, fireAtMs: startMs) == CalendarAlertCopy.allDayToday)

        let alert = Self.makeAlert(
            id: "ev-priv",
            title: "Board meeting",
            startAt: Date(timeIntervalSince1970: TimeInterval(startMs) / 1000),
            minutesBefore: 15
        )
        let notification = CalendarAlertFormat.notification(
            for: alert,
            fireAt: Date(timeIntervalSince1970: TimeInterval(alert.fireAtMs) / 1000)
        )
        #expect(notification.title == "Board meeting")
        #expect(notification.body == CalendarAlertCopy.startsInMinutes(15))
        #expect(notification.categoryIdentifier == NotificationCategories.calendarAlert)
    }

    @Test func calendar_event_reminders_value_round_trip_preserves_email_dedups_and_caps_at_5() throws {
        let raw = """
        {"useDefault":false,"overrides":[
            {"method":"email","minutes":60},
            {"method":"popup","minutes":30},
            {"method":"popup","minutes":5},
            {"method":"popup","minutes":30}
        ]}
        """
        let parsed = try #require(CalendarEventRemindersValue(json: raw))
        #expect(parsed.popupMinutes == [5, 30])
        #expect(parsed.overrides.filter { $0.method == "email" } == [CalendarEventReminderOverride(method: "email", minutes: 60)])

        // Adding up to max 5 total overrides (1 email + 4 popup)
        let added = parsed.addingPopup(10).addingPopup(15).addingPopup(1440)
        #expect(added.overrides.count == 5)
        #expect(added.popupMinutes == [5, 10, 15, 30]) // 1440 capped out because count reached 5
        #expect(added.overrides.filter { $0.method == "email" }.count == 1)

        // Round-trip encode/decode
        let encoded = try #require(added.encodedJson)
        let decoded = try #require(CalendarEventRemindersValue(json: encoded))
        #expect(decoded == added)

        // Clearing single popup returns nil
        let single = CalendarEventRemindersValue.singlePopup(minutes: 15)
        #expect(single.removingPopup(15) == nil)
    }

    @Test func notification_preferences_persist_and_refresh_after_another_write() async throws {
        let (vault, core, _) = try Self.openTestVault()
        let store = SettingsStore(core: core)
        var callbackCount = 0
        store.notificationSettingsChanged = { callbackCount += 1 }
        await store.load()

        #expect(store.reminderNotifications == ReminderNotificationSettings(notificationsEnabled: true, repeatIntervalMinutes: nil))
        #expect(store.calendarNotifications == CalendarNotificationSettings(defaultEventReminderMinutes: nil, notifyExternalEvents: false))
        #expect(callbackCount == 1)

        await store.setReminderNotifications(enabled: true, repeatIntervalMinutes: 15)
        #expect(store.reminderNotifications == ReminderNotificationSettings(notificationsEnabled: true, repeatIntervalMinutes: 15))
        #expect(callbackCount == 2)

        await store.setReminderNotifications(enabled: false, repeatIntervalMinutes: nil)
        #expect(try core.get(path: "reminders.repeatIntervalMinutes") == "null")

        await store.setCalendarNotifications(defaultEventReminderMinutes: 30, notifyExternalEvents: true)
        #expect(store.calendarNotifications == CalendarNotificationSettings(defaultEventReminderMinutes: 30, notifyExternalEvents: true))
        #expect(try core.get(path: "calendar.defaultEventReminderMinutes") == "30")
        #expect(try core.get(path: "calendar.notifyExternalEvents") == "true")

        // A second writer to the same vault is visible after refreshIfChanged().
        let peer = try vault.settings(store: TaskTestKeychain())
        _ = try peer.setCalendarNotifications(defaultEventReminderMinutes: nil, notifyExternalEvents: false)
        await store.refreshIfChanged()
        #expect(store.calendarNotifications == CalendarNotificationSettings(defaultEventReminderMinutes: nil, notifyExternalEvents: false))
    }

    @Test func notification_response_router_handles_calendar_tap_and_dismiss() async {
        let now = Date()
        let alert = Self.makeAlert(id: "ev-tap", title: "Sync call", startAt: now.addingTimeInterval(900), minutesBefore: 15)
        let notif = CalendarAlertFormat.notification(for: alert, fireAt: now)

        let center = FakeReminderCenter(authorization: .allowed)
        let scheduler = ReminderScheduler(center: center)
        let calendarLinks = CalendarLinks()

        // Default tap opens Calendar on the event's day & eventId and clears follow-ups
        let r1Id = "\(notif.identifier).r1"
        center.preload(r1Id, notif)
        await NotificationResponseRouter.handle(
            actionIdentifier: UNNotificationDefaultActionIdentifier,
            userInfo: notif.userInfo,
            scheduler: scheduler,
            calendarLinks: calendarLinks
        )
        let link = calendarLinks.take()
        #expect(link?.event == "ev-tap")
        #expect(link?.date == CalendarDates.key(Date(timeIntervalSince1970: TimeInterval(alert.startAtMs) / 1000)))
        #expect(center.pending[r1Id] == nil)

        // Dismiss removes snoozed & follow-ups
        center.preload("\(notif.identifier).snooze", notif)
        center.preload(r1Id, notif)
        await NotificationResponseRouter.handle(
            actionIdentifier: NotificationCategories.dismissAction,
            userInfo: notif.userInfo,
            scheduler: scheduler,
            calendarLinks: calendarLinks
        )
        #expect(center.pending.isEmpty)
    }

    @Test func event_alarm_refill_retains_pending_repeat_and_clears_it_after_removal() async throws {
        let (vault, core, calendar) = try Self.openTestVault()
        let settings = SettingsStore(core: core, vaultId: vault.id())
        await settings.load()
        await settings.setReminderNotifications(enabled: true, repeatIntervalMinutes: 10)
        let now = Date(timeIntervalSince1970: 1_790_000_000)
        let nowMs = Int64((now.timeIntervalSince1970 * 1000).rounded(.down))
        let start = now.addingTimeInterval(3600)
        let end = start.addingTimeInterval(1800)
        let reminders = CalendarEventRemindersValue.singlePopup(minutes: 15)
        let duplicateOverrides = #"{"useDefault":false,"overrides":[{"method":"popup","minutes":15},{"method":"popup","minutes":15}]}"#

        let created = try calendar.createEvent(draft: CalendarEventDraft(
            title: "Architecture sync",
            description: "PRIVATE AGENDA TEXT",
            location: nil,
            startAt: CalendarDates.iso(start),
            endAt: CalendarDates.iso(end),
            timezone: "UTC",
            isAllDay: false,
            targetCalendarId: nil,
            color: nil,
            remindersJson: duplicateOverrides
        ))
        #expect(CalendarEventRemindersValue(json: created.remindersJson) == reminders)

        let zones = SeriesZoneTables(device: CalendarZone(identifier: "UTC", baseOffsetMs: 0, transitions: []), named: [:])
        let alerts = try calendar.upcomingAlerts(nowMs: nowMs, horizonMs: 86_400_000, zones: zones)
        #expect(alerts.count == 1)
        let alert = try #require(alerts.first)
        #expect(alert.eventId == created.id)
        #expect(alert.minutesBefore == 15)

        let center = FakeReminderCenter(authorization: .allowed)
        let scheduler = ReminderScheduler(center: center)
        let calendarStore = CalendarStore(core: calendar, vaultId: vault.id(), filler: nil, tasks: nil)
        calendarStore.clock = { now }
        scheduler.attach(calendar: calendarStore, settings: settings)
        await scheduler.refill()
        await scheduler.refill()
        let prefix = "memry.cal.\(alert.alertId)"
        #expect(Set(center.pending.keys) == Set([prefix, prefix + ".r1", prefix + ".r2", prefix + ".r3"]))
        for notification in center.pending.values {
            #expect(!notification.body.contains("PRIVATE AGENDA TEXT"))
            #expect(!notification.userInfo.values.contains("PRIVATE AGENDA TEXT"))
        }

        // Simulate delivery of the primary, then a refill after foregrounding.
        center.removePending([prefix])
        calendarStore.clock = { now.addingTimeInterval(46 * 60) }
        await scheduler.refill()
        #expect(Set(center.pending.keys) == Set([prefix + ".r1", prefix + ".r2", prefix + ".r3"]))

        // Clear reminders via updateEvent
        let updated = try calendar.updateEvent(id: created.id, changes: CalendarEventChanges(
            title: nil, description: .keep, location: .keep, startAt: nil, endAt: .keep,
            timezone: nil, isAllDay: nil, targetCalendarId: .keep, color: .keep,
            remindersJson: .clear
        ))
        #expect(updated.remindersJson == nil)
        #expect(try calendar.upcomingAlerts(nowMs: nowMs, horizonMs: 86_400_000, zones: zones).isEmpty)
        await scheduler.refill()
        #expect(center.pending.isEmpty)
    }

    @Test func vault_calendar_event_reminders_and_upcoming_alerts_round_trip() throws {
        let (_, _, calendar) = try Self.openTestVault()
        let now = Date(timeIntervalSince1970: 1_790_000_000)
        let nowMs = Int64((now.timeIntervalSince1970 * 1000).rounded(.down))
        let start = now.addingTimeInterval(3600)
        let end = start.addingTimeInterval(1800)
        let reminders = CalendarEventRemindersValue.singlePopup(minutes: 15)

        let created = try calendar.createEvent(draft: CalendarEventDraft(
            title: "Architecture sync",
            description: "PRIVATE AGENDA TEXT",
            location: nil,
            startAt: CalendarDates.iso(start),
            endAt: CalendarDates.iso(end),
            timezone: "UTC",
            isAllDay: false,
            targetCalendarId: nil,
            color: nil,
            remindersJson: reminders.encodedJson
        ))
        #expect(CalendarEventRemindersValue(json: created.remindersJson) == reminders)

        let zone = CalendarZone(identifier: "UTC", baseOffsetMs: 0, transitions: [])
        let alerts = try calendar.upcomingAlerts(nowMs: nowMs, horizonMs: 86_400_000, zones: SeriesZoneTables(device: zone, named: [:]))
        #expect(alerts.count == 1)
        #expect(alerts[0].eventId == created.id)
        #expect(alerts[0].minutesBefore == 15)

        // Clear reminders via updateEvent
        let updated = try calendar.updateEvent(id: created.id, changes: CalendarEventChanges(
            title: nil, description: .keep, location: .keep, startAt: nil, endAt: .keep,
            timezone: nil, isAllDay: nil, targetCalendarId: .keep, color: .keep,
            remindersJson: .clear
        ))
        #expect(updated.remindersJson == nil)
        #expect(try calendar.upcomingAlerts(nowMs: nowMs, horizonMs: 86_400_000, zones: SeriesZoneTables(device: zone, named: [:])).isEmpty)
    }
}
