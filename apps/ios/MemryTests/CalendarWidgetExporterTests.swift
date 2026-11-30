import EventKit
import Foundation
import MemryCore
import Testing
import WidgetKit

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
        try event("Widget standup", day: 0, hour: 13, minutes: 30)
        try event("Widget review", day: 0, hour: 15)
        try event("Widget offsite", day: 0, hour: 0, allDay: true)
        try event("Widget dentist", day: 1, hour: 11, minutes: 45)
        try event("Widget trip", day: 3, hour: 0, allDay: true)
        try event("Widget late call", day: 6, hour: 22)
        try feed()
    }

    /// A subscribed calendar with `count` short events on each of the seven
    /// days, three minutes apart from local midnight.
    func crowdedFeed(count: Int) throws {
        let format = DateFormatter()
        format.locale = Locale(identifier: "en_US_POSIX")
        format.timeZone = .gmt
        format.dateFormat = "yyyyMMdd'T'HHmmss'Z'"
        var lines = ["BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//memry//test//EN"]
        for offset in 0 ..< CalendarSnapshot.dayCount {
            let midnight = CalendarDates.start(of: CalendarDates.addDays(today, offset))
            for index in 0 ..< count {
                let start = midnight.addingTimeInterval(Double(index) * 180)
                lines += [
                    "BEGIN:VEVENT", "UID:crowd-\(offset)-\(index)@test", "DTSTAMP:\(format.string(from: start))",
                    "DTSTART:\(format.string(from: start))", "DTEND:\(format.string(from: start + 120))",
                    "SUMMARY:Crowd \(index)", "END:VEVENT"
                ]
            }
        }
        let ics = (lines + ["END:VCALENDAR"]).joined(separator: "\r\n")
        _ = try calendar.feedSubscribe(
            url: "https://example.com/crowd.ics", title: "Crowd",
            feed: CalendarFetchedFeed(text: ics, etag: nil, lastModified: nil),
            zones: CalendarFeedFetcher.zones(for: ics)
        )
    }

    /// A note titled "Secret plan" whose `name` property falls on `day`,
    /// shown on the Calendar.
    func noteProperty(_ name: String, on day: String) throws {
        let writer = try vault.notesWriter(store: TaskTestKeychain())
        let id = try writer.create(title: "Secret plan", folderPath: nil)
        try writer.setProperty(id: id, name: name, valueJson: "\"\(day)\"")
        setState { $0.calendarProperties = [name] }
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
        var result: [String: [String]] = [:]
        for offset in 0 ..< CalendarSnapshot.dayCount {
            let day = CalendarDates.addDays(today, offset)
            let window = CalendarPeriods.window(.day, anchor: day, weekStartsOn: 1, zoom: .months)
            await store.fetch(window)
            result[day] = JournalDayScheduleItems.on(day, in: store.items(in: window)).map(\.projectionId)
        }
        return result
    }

    /// What the widget draws from `file` at `hour` hours into today.
    func state(_ file: CalendarSnapshot, hour: Double) -> WidgetState<UpNextPage> {
        let meta = WidgetMeta(vaultId: vaultId, writtenAt: noon, features: .allOn, calendarWeekStartsOn: 1,
                              accentHex: "#000000", showContent: true)
        let date = CalendarDates.start(of: today).addingTimeInterval(hour * 3600)
        return UpNextTimeline.entry(file: .found(file), meta: .found(meta), at: date).state
    }

    func page(_ file: CalendarSnapshot, hour: Double) -> UpNextPage? {
        if case let .content(page) = state(file, hour: hour) { page } else { nil }
    }

    func isStale(_ file: CalendarSnapshot, hour: Double) -> Bool {
        if case .stale = state(file, hour: hour) { true } else { false }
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
        #expect(file.days.map(\.startAt) == file.days.map { CalendarDates.start(of: $0.date) })
        #expect(file.days.allSatisfy { $0.coveredUntil == nil })
    }

    /// The day view lists an event running past midnight first.
    @Test("Up Next names today's earliest timed event next, in the order the exporter writes")
    func overnightIsNotNext() throws {
        let vault = try CalendarTestVault()
        defer { vault.cleanUp() }
        try vault.event("Widget standup", day: 0, hour: 13)
        try vault.event("Widget flight", day: 0, hour: 22, minutes: 480)

        let file = try vault.export()
        let page = UpNextPage(file: file, at: vault.noon, today: vault.today, showContent: true)

        #expect(titles(file, vault.today) == ["Widget flight", "Widget standup"])
        #expect(page.next?.item.title == "Widget standup")
    }

    @Test("a crowded calendar keeps a hundred items a day and calendar.json stays small")
    func crowdedDays() throws {
        let vault = try CalendarTestVault()
        defer { vault.cleanUp() }
        try vault.crowdedFeed(count: 400)
        let group = try TemporaryGroup()

        let file = try vault.export()
        try group.store.write(file)

        #expect(file.days.allSatisfy { $0.items.count == CalendarWidgetExporter.idLimit })
        let tomorrow = CalendarDates.start(of: CalendarDates.addDays(vault.today, 1))
        #expect(file.days.dropFirst().first?.coveredUntil == tomorrow.addingTimeInterval(100 * 180))
        #expect(titles(file, CalendarDates.addDays(vault.today, 1)).first == "Crowd 0")
        #expect(file.days.map(\.count) == [160] + Array(repeating: 400, count: 6))
        let bytes = try Data(contentsOf: group.folder.appendingPathComponent(CalendarSnapshot.fileName)).count
        #expect(bytes < 256 * 1024, "calendar.json is \(bytes) bytes")
    }

    /// At noon 240 of today's 400 items, three minutes apart, are over: the
    /// file keeps the first hundred of those left and counts all of them.
    @Test("on a crowded day the widget names today's next item and counts all that are left")
    func crowdedDayAtNoon() throws {
        let vault = try CalendarTestVault()
        defer { vault.cleanUp() }
        try vault.crowdedFeed(count: 400)

        let file = try vault.export()
        let page = UpNextPage(file: file, at: vault.noon, today: vault.today, showContent: true)

        #expect(page.next?.day == vault.today)
        #expect(page.next?.item.title == "Crowd 240")
        #expect(page.restOfTodayCount == 159)
    }

    /// Written at noon, today lists Crowd 240 to 339, the last over at
    /// 16:59, and leaves out 60 more from 17:00. Until 16:59 the widget
    /// names the next item and counts all that are left; from then the next
    /// is one the file left out, so it draws stale, never "No events" or
    /// tomorrow's first item.
    @Test("later on a crowded day the widget turns stale where the file stops listing the day")
    func crowdedDayLater() throws {
        let vault = try CalendarTestVault()
        defer { vault.cleanUp() }
        try vault.crowdedFeed(count: 400)
        let start = CalendarDates.start(of: vault.today)

        let file = try vault.export()

        #expect(file.day(vault.today)?.coveredUntil == start.addingTimeInterval(340 * 180))
        let afternoon = try #require(vault.page(file, hour: 15))
        #expect(afternoon.next?.item.title == "Crowd 300" && afternoon.restOfTodayCount == 99)
        let lastListed = try #require(vault.page(file, hour: 16.95))
        #expect(lastListed.next?.item.title == "Crowd 339" && lastListed.next?.day == vault.today)
        #expect(lastListed.restOfTodayCount == 60)
        for hour in [16 + 59.5 / 60, 17, 20, 23 + 50.0 / 60] {
            #expect(vault.isStale(file, hour: hour), "\(hour) h")
        }
        let meta = WidgetMeta(vaultId: vault.vaultId, writtenAt: vault.noon, features: .allOn,
                              calendarWeekStartsOn: 1, accentHex: "#000000", showContent: true)
        let timeline = UpNextTimeline.timeline(file: .found(file), meta: .found(meta), now: vault.noon)
        #expect(timeline.entries.last?.date == start.addingTimeInterval(339 * 180 + 120))
    }

    /// Late events after a crowded afternoon are left out with it: the
    /// widget counts them until it draws stale, and never calls the evening
    /// empty.
    @Test("late events after a crowded afternoon are counted, and the evening draws stale")
    func crowdedDayLateEvents() throws {
        let vault = try CalendarTestVault()
        defer { vault.cleanUp() }
        try vault.crowdedFeed(count: 400)
        try vault.event("Late dinner", day: 0, hour: 20.5)
        try vault.event("Last call", day: 0, hour: 23.75, minutes: 10)

        let file = try vault.export()

        #expect(!titles(file, vault.today).contains("Late dinner") && file.day(vault.today)?.count == 162)
        #expect(vault.page(file, hour: 16.95)?.restOfTodayCount == 62)
        #expect(vault.isStale(file, hour: 20) && vault.isStale(file, hour: 23.77))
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

    /// A note property's projection id holds the property's name, which the
    /// user typed: with content off the file and the link leave it out.
    @Test("with the content switch off no note property name reaches the app group or a link")
    func notePropertyNameStaysOut() throws {
        let vault = try CalendarTestVault()
        defer { vault.cleanUp() }
        let day = CalendarDates.addDays(vault.today, 2)
        try vault.noteProperty("Launch deadline", on: day)
        let group = try TemporaryGroup()
        let shown = try vault.export()
        #expect(shown.day(day)?.items.contains { $0.contains("Launch deadline") } == true)

        let file = try vault.export(showContent: false)
        try group.store.write(file)

        let bytes = try String(
            contentsOf: group.folder.appendingPathComponent(CalendarSnapshot.fileName), encoding: .utf8
        )
        for secret in ["Launch deadline", "Secret plan"] {
            #expect(!bytes.contains(secret), "\(secret) reached the app group")
        }
        let page = UpNextPage(file: file, at: vault.noon, today: vault.today, showContent: false)
        let row = try #require(page.days.first { $0.date == day }?.rows.first)
        #expect(row.item.kind == "note")
        #expect(page.url(row) == AppLink(destination: .calendar(date: day, event: nil), vaultId: file.vaultId).url)
    }

    /// The Calendar page reads this iPhone's calendars before the provider
    /// screen ever loads them; it leaves out what the widget leaves out.
    /// Needs calendar access on the simulator:
    /// `xcrun simctl privacy <udid> grant calendar com.memrynote.app`.
    @Test(
        "the widget and the Calendar page leave out the same iPhone calendars",
        .enabled(if: EKEventStore.authorizationStatus(for: .event) == .fullAccess)
    )
    func eventKitParity() async throws {
        let kit = EKEventStore()
        let source = try #require(kit.defaultCalendarForNewEvents?.source ?? kit.sources.first)
        let start = CalendarDates.start(of: CalendarDates.key(Date()))
        var made: [EKCalendar] = []
        defer { for calendar in made { try? kit.removeCalendar(calendar, commit: true) } }
        for name in ["Shown", "Off"] {
            let calendar = EKCalendar(for: .event, eventStore: kit)
            calendar.title = "Widget \(name) \(UUID().uuidString.prefix(4))"
            calendar.source = source
            try kit.saveCalendar(calendar, commit: true)
            made.append(calendar)
            let event = EKEvent(eventStore: kit)
            (event.calendar, event.title) = (calendar, "iPhone \(name)")
            (event.startDate, event.endDate) = (start + 13 * 3600, start + 14 * 3600)
            try kit.save(event, span: .thisEvent, commit: true)
        }
        let defaults = UserDefaults.standard
        let saved = (defaults.object(forKey: "calendar.eventkit.enabled"),
                     defaults.object(forKey: "calendar.eventkit.calendars"))
        defer {
            defaults.set(saved.0, forKey: "calendar.eventkit.enabled")
            defaults.set(saved.1, forKey: "calendar.eventkit.calendars")
            CalendarEventKitStore.shared.isEnabled = defaults.bool(forKey: "calendar.eventkit.enabled")
        }
        CalendarEventKitStore.shared.refreshAccess()
        CalendarEventKitStore.shared.isEnabled = true
        CalendarEventKitStore.shared.set(made[1].calendarIdentifier, on: false)
        let vault = try CalendarTestVault()
        defer { vault.cleanUp() }

        let file = try vault.export()
        let page = await vault.dayViews()[vault.today]

        #expect(titles(file, vault.today) == ["iPhone Shown"])
        #expect(file.day(vault.today)?.items == page)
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
