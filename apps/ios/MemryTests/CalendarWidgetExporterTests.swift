import Foundation
import MemryCore
import Testing

@testable import Memry

// #4925. The Calendar exporter through a real vault and the real core: each
// day's ids are what the Calendar's day view lists for that day minus tasks,
// a calendar the user hides leaves the file, and with the content switch off
// no byte of the app group holds a title.

/// A scratch vault with native events, a reminder-free day and a subscribed
/// feed, around the real local today.
@MainActor
private struct CalendarTestVault {
    let directory: URL
    let vault: Vault
    let calendar: VaultCalendar
    let vaultId = "calendar-widget-\(UUID().uuidString)"
    let today = CalendarDates.key(Date())
    /// Local noon today: every test reads the file as of then.
    var noon: Date { CalendarDates.start(of: today).addingTimeInterval(12 * 3600) }

    init() throws {
        directory = FileManager.default.temporaryDirectory.appendingPathComponent("memry-cal-\(UUID().uuidString)")
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        vault = try Vault.open(vaultId: vaultId, directory: directory.path)
        calendar = try vault.calendar(store: TaskTestKeychain())
    }

    func cleanUp() {
        UserDefaults.standard.removeObject(forKey: CalendarViewState.key(vaultId: vaultId))
        try? FileManager.default.removeItem(at: directory)
    }

    func event(_ title: String, day offset: Int, hour: Double, minutes: Double = 60, allDay: Bool = false) throws {
        let key = CalendarDates.addDays(today, offset)
        let start = CalendarDates.start(of: key).addingTimeInterval(allDay ? 0 : hour * 3600)
        let end = allDay
            ? CalendarDates.start(of: CalendarDates.addDays(key, 1))
            : start.addingTimeInterval(minutes * 60)
        _ = try calendar.createEvent(draft: CalendarEventDraft(
            title: title, description: "Private notes \(title)", location: nil, startAt: CalendarDates.iso(start),
            endAt: CalendarDates.iso(end), timezone: TimeZone.current.identifier, isAllDay: allDay,
            targetCalendarId: nil, color: nil
        ))
    }

    /// A subscribed calendar with one event tomorrow at 10:00 UTC.
    func feed() throws {
        let day = CalendarDates.addDays(today, 1).replacingOccurrences(of: "-", with: "")
        let ics = [
            "BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//memry//test//EN",
            "BEGIN:VEVENT", "UID:feed-1@test", "DTSTAMP:\(day)T000000Z", "DTSTART:\(day)T100000Z",
            "DTEND:\(day)T110000Z", "SUMMARY:Feed concert", "END:VEVENT", "END:VCALENDAR"
        ].joined(separator: "\r\n")
        _ = try calendar.feedSubscribe(
            url: "https://example.com/feed.ics", title: "Concerts",
            feed: CalendarFetchedFeed(text: ics, etag: nil, lastModified: nil),
            zones: CalendarFeedFetcher.zones(for: ics)
        )
    }

    func seed() throws {
        try event("Widget standup", day: 0, hour: 9, minutes: 30)
        try event("Widget review", day: 0, hour: 15)
        try event("Widget offsite", day: 0, hour: 0, allDay: true)
        try event("Widget dentist", day: 1, hour: 11, minutes: 45)
        try event("Widget trip", day: 3, hour: 0, allDay: true)
        try event("Widget late call", day: 6, hour: 22)
        try feed()
    }

    func export(showContent: Bool = true, calendarOn: Bool = true) throws -> CalendarSnapshot {
        var features = WidgetMeta.Features.allOn
        features.calendar = calendarOn
        return try CalendarWidgetExporter().build(WidgetExportContext(
            vault: vault,
            secureStore: TaskTestKeychain(),
            device: WidgetDeviceSettings(features: features, showContent: showContent),
            now: noon
        ))
    }

    /// What the Calendar shows for each of the seven days, minus tasks, the
    /// way the screens read it.
    func dayViews() async -> [String: [String]] {
        let store = CalendarStore(core: calendar, vaultId: vaultId, filler: nil, tasks: nil)
        await store.refreshSources()
        CalendarEventKitStore.shared.reloadCalendars(synced: store.sources)
        var result: [String: [String]] = [:]
        for offset in 0 ..< CalendarSnapshot.dayCount {
            let day = CalendarDates.addDays(today, offset)
            let window = CalendarPeriods.window(.day, anchor: day, weekStartsOn: 1, zoom: .months)
            await store.fetch(window)
            result[day] = JournalDayScheduleItems.on(day, in: store.items(in: window)).map(\.projectionId)
        }
        return result
    }

    func setState(_ change: (inout CalendarViewState) -> Void) {
        var state = CalendarViewState.load(vaultId: vaultId)
        change(&state)
        state.save(vaultId: vaultId)
    }
}

private func titles(_ file: CalendarSnapshot, _ day: String) -> [String] {
    file.day(day)?.items.compactMap { file.items[$0]?.title } ?? []
}

@MainActor
@Suite("Calendar widget exporter", .serialized)
struct CalendarWidgetExporterTests {
    @Test("each day lists what the Calendar's day view shows for it, in its order")
    func daysMatchTheDayView() async throws {
        let vault = try CalendarTestVault()
        defer { vault.cleanUp() }
        try vault.seed()

        let file = try vault.export()
        let views = await vault.dayViews()

        #expect(file.days.map(\.date) == (0 ..< 7).map { CalendarDates.addDays(vault.today, $0) })
        for day in file.days {
            #expect(day.items == views[day.date], "day \(day.date)")
        }
        #expect(titles(file, vault.today) == ["Widget offsite", "Widget standup", "Widget review"])
        #expect(titles(file, CalendarDates.addDays(vault.today, 1)).contains("Feed concert"))
        #expect(titles(file, CalendarDates.addDays(vault.today, 6)) == ["Widget late call"])
        let offsite = try #require(file.items.values.first { $0.title == "Widget offsite" })
        #expect(offsite.isAllDay && offsite.kind == "event")
    }

    @Test("a calendar the user hides in the Calendar leaves the file; the view state is never written")
    func hiddenSourceLeaves() async throws {
        let vault = try CalendarTestVault()
        defer { vault.cleanUp() }
        try vault.seed()
        let tomorrow = CalendarDates.addDays(vault.today, 1)
        #expect(titles(try vault.export(), tomorrow).contains("Feed concert"))

        vault.setState { $0.importedSourceIds = [] }
        let saved = UserDefaults.standard.data(forKey: CalendarViewState.key(vaultId: vault.vaultId))
        let file = try vault.export()

        #expect(titles(file, tomorrow) == ["Widget dentist"])
        let views = await vault.dayViews()
        #expect(file.day(tomorrow)?.items == views[tomorrow])
        #expect(UserDefaults.standard.data(forKey: CalendarViewState.key(vaultId: vault.vaultId)) == saved)

        vault.setState { $0.importedSourceIds = nil; $0.showMemryItems = false }
        #expect(titles(try vault.export(), tomorrow) == ["Feed concert"])
    }

    @Test("with the content switch off calendar.json holds no title and no description")
    func contentOff() async throws {
        let vault = try CalendarTestVault()
        defer { vault.cleanUp() }
        try vault.seed()
        let group = try TemporaryGroup()

        let file = try vault.export(showContent: false)
        try group.store.write(file)

        #expect(file.items.values.allSatisfy { $0.title == nil })
        #expect(file.days.first?.items.count == 3)
        let bytes = try String(
            contentsOf: group.folder.appendingPathComponent(CalendarSnapshot.fileName), encoding: .utf8
        )
        for secret in ["Widget", "Feed concert", "Private notes", "title"] {
            #expect(!bytes.contains(secret), "\(secret) reached the app group")
        }
    }

    @Test("with Calendar off the file holds no day")
    func moduleOff() throws {
        let vault = try CalendarTestVault()
        defer { vault.cleanUp() }
        try vault.seed()

        let file = try vault.export(calendarOn: false)

        #expect(file.days.isEmpty && file.items.isEmpty)
        #expect(file.vaultId == vault.vaultId)
    }
}
