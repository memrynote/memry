import EventKit
import Foundation
import MemryCore
import Observation

// Spec 007 CL064 (goal D4, artboard 31). This iPhone: EventKit read on the
// device only, read-only, never synced — desktop's device-local
// `apple-eventkit` provider. Enablement and the per-calendar switches are
// device-local (UserDefaults); the duplicate guard starts a calendar off when
// the same calendar of the same account is already shown through Google or
// CalDAV.

@MainActor
@Observable
final class CalendarEventKitStore {
    static let shared = CalendarEventKitStore()

    enum Access: Equatable { case notDetermined, denied, restricted, writeOnly, allowed }

    struct LocalCalendar: Identifiable, Equatable {
        let id: String
        let title: String
        let colorHex: String?
        let source: String
        var isOn: Bool
        let isDuplicate: Bool
    }

    private(set) var access: Access = .notDetermined
    private(set) var calendars: [LocalCalendar] = []
    private(set) var events: [String: CalendarExternalEventRecord] = [:]
    @ObservationIgnored private(set) var annotationIds: [String: String] = [:]
    private let store = EKEventStore()
    private let defaults: UserDefaults
    nonisolated private static let enabledKey = "calendar.eventkit.enabled"
    nonisolated private static let calendarsKey = "calendar.eventkit.calendars"

    init(defaults: UserDefaults = .standard) {
        self.defaults = defaults
        isEnabled = defaults.bool(forKey: Self.enabledKey)
        refreshAccess()
    }

    /// Stored so views observe it; the defaults key keeps it across launches.
    var isEnabled: Bool {
        didSet { defaults.set(isEnabled, forKey: Self.enabledKey) }
    }

    var statusText: String {
        switch access {
        case .allowed: isEnabled ? CalendarCopy.eventKitOn : CalendarCopy.eventKitOff
        case .denied, .restricted: CalendarCopy.eventKitDenied
        case .writeOnly: CalendarCopy.eventKitWriteOnly
        case .notDetermined: CalendarCopy.eventKitOff
        }
    }

    func refreshAccess() {
        let before = access
        defer {
            // A store made before access was granted reads nothing until reset.
            if access == .allowed, before != .allowed { store.reset() }
        }
        access = switch EKEventStore.authorizationStatus(for: .event) {
        case .fullAccess: .allowed
        case .writeOnly: .writeOnly
        case .denied: .denied
        case .restricted: .restricted
        default: .notDetermined
        }
    }

    /// `requestFullAccessToEvents` (artboard 31 state A → B or C).
    func requestAccess() async {
        _ = try? await store.requestFullAccessToEvents()
        refreshAccess()
        if access == .allowed { isEnabled = true }
    }

    /// Reloads this iPhone's calendars, marking duplicates of calendars already
    /// connected through a synced provider (they start off).
    func reloadCalendars(synced: [CalendarSourceRecord]) {
        guard access == .allowed else { calendars = []; return }
        let saved = Self.savedSwitches(defaults)
        calendars = store.calendars(for: .event).map { calendar in
            let isDuplicate = Self.mirrorsSynced(calendar, synced: synced)
            return LocalCalendar(
                id: calendar.calendarIdentifier,
                title: calendar.title,
                colorHex: calendar.cgColor.flatMap(Self.hex),
                source: calendar.source.title,
                isOn: saved[calendar.calendarIdentifier] ?? !isDuplicate,
                isDuplicate: isDuplicate
            )
        }
    }

    func set(_ id: String, on: Bool) {
        var saved = defaults.dictionary(forKey: Self.calendarsKey) as? [String: Bool] ?? [:]
        saved[id] = on
        defaults.set(saved, forKey: Self.calendarsKey)
        if let index = calendars.firstIndex(where: { $0.id == id }) { calendars[index].isOn = on }
    }

    /// The window's events from the calendars switched on, as projection
    /// items. `synced` names the duplicates that start off.
    func items(from: Date, to: Date, zone: String, synced: [CalendarSourceRecord]) -> [CalendarItem] {
        guard access == .allowed, isEnabled else { return [] }
        let enabled = Self.shown(store.calendars(for: .event), defaults: defaults, synced: synced)
        guard !enabled.isEmpty else { return [] }
        let predicate = store.predicateForEvents(withStart: from, end: to, calendars: enabled)
        return store.events(matching: predicate).map { event in
            let id = Self.itemId(event)
            annotationIds[id] = Self.annotationId(event)
            events[id] = record(event, id: id)
            return Self.item(event, id: id, zone: zone)
        }
    }

    /// Upcoming popup alerts from EventKit events whose alarms fire inside `(now, now + horizonMs]`.
    func activeAlerts(now: Date, horizonMs: Int64, synced: [CalendarSourceRecord]) -> [UpcomingCalendarAlert] {
        guard access == .allowed, isEnabled, horizonMs > 0 else { return [] }
        let enabled = Self.shown(store.calendars(for: .event), defaults: defaults, synced: synced)
        guard !enabled.isEmpty else { return [] }
        let nowMs = Int64((now.timeIntervalSince1970 * 1000).rounded(.down))
        let horizonEndMs = nowMs &+ horizonMs
        let maxLeadSec = TimeInterval(CalendarEventRemindersValue.maxMinutes * 60)
        let fetchEnd = now.addingTimeInterval(TimeInterval(horizonMs) / 1000 + maxLeadSec)
        let predicate = store.predicateForEvents(withStart: now, end: fetchEnd, calendars: enabled)
        var seen = Set<String>()
        var alerts: [UpcomingCalendarAlert] = []
        for event in store.events(matching: predicate) where event.status != .canceled {
            let startMs = Int64((event.startDate.timeIntervalSince1970 * 1000).rounded(.down))
            let eventEnd = Int64((event.endDate.timeIntervalSince1970 * 1000).rounded(.down))
            let endMs = eventEnd > startMs ? eventEnd : startMs + 15 * 60_000
            guard endMs > nowMs else { continue }
            let id = Self.itemId(event)
            let minutesSet = Set((event.alarms ?? []).compactMap { alarm -> UInt32? in
                guard alarm.absoluteDate == nil else { return nil }
                let mins = (-alarm.relativeOffset / 60).rounded()
                guard (0 ... Double(CalendarEventRemindersValue.maxMinutes)).contains(mins) else { return nil }
                return UInt32(mins)
            })
            for minutes in minutesSet.sorted() {
                let fireAtMs = startMs - Int64(minutes) * 60_000
                guard fireAtMs <= horizonEndMs else { continue }
                let alertId = "external_event:\(id):\(startMs):\(minutes)"
                guard seen.insert(alertId).inserted else { continue }
                alerts.append(UpcomingCalendarAlert(
                    alertId: alertId, sourceType: "external_event", eventId: id,
                    title: event.title ?? "", startAt: CalendarDates.iso(event.startDate),
                    startAtMs: startMs, endAtMs: endMs, fireAtMs: fireAtMs,
                    isAllDay: event.isAllDay, minutesBefore: minutes
                ))
            }
        }
        return alerts
    }

    /// The window's events for the widget snapshot, read off the main actor
    /// with the same switches as the Calendar page.
    nonisolated static func savedItems(
        from: Date, to: Date, zone: String, synced: [CalendarSourceRecord],
        core: any VaultCalendarProtocol, defaults: UserDefaults = .standard
    ) throws -> [CalendarItem] {
        guard EKEventStore.authorizationStatus(for: .event) == .fullAccess, defaults.bool(forKey: enabledKey)
        else { return [] }
        let store = EKEventStore()
        let enabled = shown(store.calendars(for: .event), defaults: defaults, synced: synced)
        guard !enabled.isEmpty else { return [] }
        let predicate = store.predicateForEvents(withStart: from, end: to, calendars: enabled)
        var ids: [String: String] = [:]
        let items = store.events(matching: predicate).map { event in
            let id = itemId(event)
            ids[id] = annotationId(event)
            return item(event, id: id, zone: zone)
        }
        return try annotated(items, ids: ids, core: core)
    }

    // Keep the shipped alert and deep-link ids. A move changes startDate but not
    // the identity of the event or the original occurrence of a series.
    nonisolated private static func annotationId(_ event: EKEvent) -> String {
        let base = "eventkit:\(event.calendarItemIdentifier)"
        guard event.hasRecurrenceRules || event.isDetached else { return base }
        guard let original = event.occurrenceDate ?? event.startDate else { return base }
        return "\(base):\(Int(original.timeIntervalSince1970))"
    }

    nonisolated static func annotated(
        _ items: [CalendarItem], ids: [String: String], core: any VaultCalendarProtocol
    ) throws -> [CalendarItem] {
        guard !items.isEmpty else { return [] }
        let keys = items.map { ids[$0.sourceId] ?? $0.sourceId }
        let tags = try core.deviceEventTags(ids: keys)
        var result = items
        for i in result.indices { result[i].tags = tags[keys[i]] ?? [] }
        return result
    }

    /// The one rule for which of this iPhone's calendars show, on the page
    /// and in the widget: the switch this device saved, else on unless it
    /// duplicates a synced calendar. It reads the saved switches, never
    /// `calendars`, which only the provider screen loads.
    nonisolated private static func shown(
        _ calendars: [EKCalendar], defaults: UserDefaults, synced: [CalendarSourceRecord]
    ) -> [EKCalendar] {
        let saved = savedSwitches(defaults)
        return calendars.filter { saved[$0.calendarIdentifier] ?? !mirrorsSynced($0, synced: synced) }
    }

    nonisolated private static func savedSwitches(_ defaults: UserDefaults) -> [String: Bool] {
        defaults.dictionary(forKey: calendarsKey) as? [String: Bool] ?? [:]
    }

    nonisolated private static func mirrorsSynced(_ calendar: EKCalendar, synced: [CalendarSourceRecord]) -> Bool {
        mirrorsSynced(title: calendar.title, account: calendar.source.title, synced: synced)
    }

    /// Whether a calendar of this iPhone, by its title and its account's
    /// name, is a Google or CalDAV calendar the user shows: it then starts
    /// off. EventKit names the account only by `EKSource.title`, the name
    /// iOS Settings shows; it must be the Google account's email, or the
    /// CalDAV account's name or user name. A calendar whose account reads
    /// otherwise, or has no name, stays on: a copy shown twice beats one
    /// hidden.
    nonisolated static func mirrorsSynced(title: String, account: String, synced: [CalendarSourceRecord]) -> Bool {
        let title = title.lowercased(), account = account.lowercased()
        guard !account.isEmpty else { return false }
        return synced.contains { source in
            ["google", "caldav"].contains(source.provider) && source.kind == "calendar" && source.isSelected
                && source.title.lowercased() == title
                && accountNames(source, synced: synced).contains(account)
        }
    }

    /// The names a synced calendar's account goes by, lowercased: its id
    /// (a Google account's email), and its account row's title and user name.
    nonisolated private static func accountNames(
        _ calendar: CalendarSourceRecord, synced: [CalendarSourceRecord]
    ) -> Set<String> {
        guard let accountId = calendar.accountId else { return [] }
        var names: Set = [accountId.lowercased()]
        for account in synced where account.kind == "account" && account.provider == calendar.provider
            && account.accountId == accountId {
            names.insert(account.title.lowercased())
            let metadata = account.metadataJson
                .flatMap { try? JSONSerialization.jsonObject(with: Data($0.utf8)) as? [String: Any] }
            if let username = metadata?["username"] as? String { names.insert(username.lowercased()) }
        }
        return names.subtracting([""])
    }

    nonisolated private static func itemId(_ event: EKEvent) -> String {
        "eventkit:\(event.calendarItemIdentifier):\(Int(event.startDate.timeIntervalSince1970))"
    }

    nonisolated private static func item(_ event: EKEvent, id: String, zone: String) -> CalendarItem {
        let color = event.calendar.cgColor.flatMap(hex)
        return CalendarItem(
            projectionId: "external_event:\(id)",
            sourceType: "external_event",
            sourceId: id,
            title: event.title ?? "",
            descriptionPreview: event.notes.map { String($0.prefix(280)) },
            startAt: CalendarDates.iso(event.startDate),
            endAt: CalendarDates.iso(event.endDate),
            isAllDay: event.isAllDay,
            timezone: event.timeZone?.identifier ?? zone,
            visualType: "external_event",
            editability: CalendarEditability(canMove: false, canResize: false, canEditText: false, canDelete: false),
            source: CalendarItemSource(
                provider: "apple-eventkit", calendarSourceId: "eventkit:\(event.calendar.calendarIdentifier)",
                title: event.calendar.title, color: color, kind: "calendar", isMemryManaged: false
            ),
            binding: nil, snoozeOffsetMinutes: nil, color: nil, displayColor: color,
            noteId: nil, anchorId: nil, isTriggered: nil
        )
    }

    func record(_ id: String) -> CalendarExternalEventRecord? { events[id] }

    private func record(_ event: EKEvent, id: String) -> CalendarExternalEventRecord {
        CalendarExternalEventRecord(
            id: id, title: event.title ?? "", description: event.notes, location: event.location,
            startAt: CalendarDates.iso(event.startDate), endAt: CalendarDates.iso(event.endDate),
            timezone: event.timeZone?.identifier, isAllDay: event.isAllDay, status: "confirmed",
            recurrenceRuleJson: CalendarEventKitDetails.recurrence(event),
            attendeesJson: CalendarEventKitDetails.attendees(event),
            remindersJson: CalendarEventKitDetails.reminders(event),
            conferenceDataJson: CalendarEventKitDetails.conference(event),
            sourceId: nil, sourceProvider: "apple-eventkit", sourceTitle: event.calendar.title,
            sourceColor: event.calendar.cgColor.flatMap(Self.hex), accountTitle: event.calendar.source.title,
            isPromotable: false
        )
    }

    nonisolated private static func hex(_ color: CGColor) -> String? {
        guard let rgb = color.converted(to: CGColorSpace(name: CGColorSpace.sRGB) ?? CGColorSpaceCreateDeviceRGB(), intent: .defaultIntent, options: nil),
              let parts = rgb.components, parts.count >= 3 else { return nil }
        return String(format: "#%02x%02x%02x", Int(parts[0] * 255), Int(parts[1] * 255), Int(parts[2] * 255))
    }
}

extension CalendarCopy {
    static let eventKitOn = String(localized: "On", comment: "Status: this device's calendars are shown")
    static let eventKitOff = String(localized: "Off", comment: "Status: this device's calendars are not shown")
    static let eventKitDenied = String(localized: "No access")
    static let eventKitWriteOnly = String(localized: "Add-only access")
}
