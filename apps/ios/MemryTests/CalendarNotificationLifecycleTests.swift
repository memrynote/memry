import Foundation
import MemryCore
import Testing
import UserNotifications

@testable import Memry

@MainActor
struct CalendarNotificationLifecycleTests {
    @MainActor
    private struct Fixture {
        let vault: Vault
        let settings: SettingsStore
        let calendar: CalendarStore

        init(now: Date) throws {
            let dir = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
            try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
            vault = try Vault.open(vaultId: UUID().uuidString, directory: dir.path)
            let keychain = TaskTestKeychain()
            settings = SettingsStore(core: try vault.settings(store: keychain), vaultId: vault.id())
            calendar = CalendarStore(core: try vault.calendar(store: keychain), vaultId: vault.id(), filler: nil, tasks: nil)
            calendar.clock = { now }
        }

        func createEvent(start: Date, title: String = "Original title") throws -> CalendarEventRecord {
            try calendar.core.createEvent(draft: CalendarEventDraft(
                title: title, description: "Private agenda", location: nil,
                startAt: CalendarDates.iso(start), endAt: CalendarDates.iso(start.addingTimeInterval(3600)),
                timezone: "UTC", isAllDay: false, targetCalendarId: nil, color: nil,
                remindersJson: CalendarEventRemindersValue.singlePopup(minutes: 15).encodedJson
            ))
        }

        func attach(to scheduler: ReminderScheduler) async {
            await settings.load()
            scheduler.attach(calendar: calendar, settings: settings)
        }
    }

    private func snooze(_ info: [String: String], scheduler: ReminderScheduler) async {
        await NotificationResponseRouter.handle(actionIdentifier: NotificationCategories.snoozeCalendarAction,
                                                userInfo: info, scheduler: scheduler)
    }

    @Test func delayed_response_after_switch_never_republishes_a_closed_vault_title() async throws {
        let now = Date()
        let first = try Fixture(now: now)
        let second = try Fixture(now: now)
        let center = FakeReminderCenter()
        let scheduler = ReminderScheduler(center: center)
        await first.attach(to: scheduler)
        _ = try first.createEvent(start: now.addingTimeInterval(1800))
        await scheduler.refill()
        let queued = try #require(center.pending.values.first).userInfo

        await scheduler.clearAll(vaultId: first.vault.id())
        await snooze(queued, scheduler: scheduler)
        #expect(center.pending.isEmpty)
        await second.attach(to: scheduler)
        await snooze(queued, scheduler: scheduler)
        #expect(center.pending.isEmpty)

        // A matching current alarm still needs a response bound to this vault.
        second.calendar.clock = { now.addingTimeInterval(-1200) }
        _ = try second.createEvent(start: now.addingTimeInterval(300))
        await scheduler.refill()
        let current = try #require(center.pending.values.first)
        center.removePending([current.identifier])
        second.calendar.clock = { now }
        var mismatched = current.userInfo
        mismatched["vaultId"] = first.vault.id()
        await snooze(mismatched, scheduler: scheduler)
        #expect(center.pending.isEmpty)
    }

    @Test(arguments: [false, true])
    func late_snooze_uses_live_title_survives_refill_and_clears_on_ineligibility(disable: Bool) async throws {
        let now = Date()
        let fixture = try Fixture(now: now.addingTimeInterval(-1200))
        let center = FakeReminderCenter()
        let scheduler = ReminderScheduler(center: center)
        await fixture.attach(to: scheduler)
        let event = try fixture.createEvent(start: now.addingTimeInterval(300))
        await scheduler.refill()
        let original = try #require(center.pending.values.first)
        center.removePending([original.identifier])
        _ = try fixture.calendar.core.updateEvent(id: event.id, changes: CalendarEventChanges(
            title: "Renamed event", description: .keep, location: .keep, startAt: nil, endAt: .keep,
            timezone: nil, isAllDay: nil, targetCalendarId: .keep, color: .keep, remindersJson: .keep
        ))

        fixture.calendar.clock = { now }
        var legacy = original.userInfo
        legacy["vaultId"] = nil
        legacy["alertTitle"] = "Legacy private title"
        await snooze(legacy, scheduler: scheduler)
        #expect(center.pending.isEmpty)
        center.removePending(Array(center.pending.keys))

        await snooze(original.userInfo, scheduler: scheduler)
        let id = original.identifier + ".snooze"
        #expect(center.pending[id]?.title == "Renamed event")
        #expect(center.pending[id]?.userInfo.values.contains("Renamed event") == false)
        fixture.calendar.clock = { now.addingTimeInterval(60) }
        await scheduler.refill()
        #expect(Set(center.pending.keys) == [id])

        if disable {
            await fixture.settings.setReminderNotifications(enabled: false, repeatIntervalMinutes: nil)
        } else {
            try fixture.calendar.core.deleteEvent(id: event.id)
        }
        await scheduler.refill()
        #expect(center.pending.isEmpty)
        await snooze(original.userInfo, scheduler: scheduler)
        #expect(center.pending.isEmpty)
    }

    @Test(arguments: ["provider-row-id", "eventkit:item-id:1789000000"])
    func external_tap_routes_to_the_exact_projection(rawId: String) async {
        let links = CalendarLinks()
        let start = Date()
        let startMs = Int64(start.timeIntervalSince1970 * 1000)
        let alert = UpcomingCalendarAlert(alertId: "external_event:\(rawId):\(startMs):0", sourceType: "external_event",
                                          eventId: rawId, title: "External event", startAt: CalendarDates.iso(start),
                                          startAtMs: startMs, endAtMs: startMs + 3600_000, fireAtMs: startMs,
                                          isAllDay: false, minutesBefore: 0)
        let notification = CalendarAlertFormat.notification(for: alert, fireAt: start)
        await NotificationResponseRouter.handle(actionIdentifier: UNNotificationDefaultActionIdentifier,
                                                userInfo: notification.userInfo,
                                                scheduler: ReminderScheduler(center: FakeReminderCenter()), calendarLinks: links)
        #expect(links.take() == CalendarLink(date: CalendarDates.key(start), event: "external_event:\(rawId)"))
    }

    @Test func test_request_fits_a_full_shared_window_and_survives_refill() async throws {
        let now = Date()
        let fixture = try Fixture(now: now)
        let center = FakeReminderCenter()
        let scheduler = ReminderScheduler(center: center)
        await fixture.attach(to: scheduler)
        for index in 0..<60 {
            _ = try fixture.createEvent(start: now.addingTimeInterval(TimeInterval(1800 + index * 60)))
        }
        let inbox = [InboxNotificationIds.review, InboxNotificationIds.test,
                     InboxNotificationIds.snoozePrefix + "1", InboxNotificationIds.snoozePrefix + "2"]
        await scheduler.refill()
        let sample = try #require(center.pending.values.first)
        for id in inbox { center.preload(id, sample) }
        #expect(center.pending.count == 64)

        #expect(await scheduler.sendTest())
        #expect(center.pending.count == 64)
        await scheduler.refill()
        #expect(center.pending.count == 64)
        #expect(center.pending[CalendarNotificationIds.testIdentifier] != nil)
        #expect(inbox.allSatisfy { center.pending[$0] != nil })
    }
}
