import Foundation
import Testing
import WidgetKit

@testable import Memry

// #4927. The Journal widget's timeline as a pure function of `journal.json`,
// the date and the time zone: midnight moves to the next day's streak and
// makes today's entry yesterday's, 18:00 of a day without an entry raises
// relevance, the file's end draws stale, and a zone change moves no day.

private let zone = TimeZone(identifier: "America/New_York") ?? .current

private func at(_ day: String, hour: Int, minute: Int = 0, in zone: TimeZone = zone) -> Date {
    var calendar = Calendar(identifier: .gregorian)
    calendar.timeZone = zone
    let parts = day.split(separator: "-").compactMap { Int($0) }
    return calendar.date(from: DateComponents(
        year: parts[0], month: parts[1], day: parts[2], hour: hour, minute: minute
    )) ?? Date()
}

/// Seven days from `first`, cut in `zone`, today and yesterday written.
private func file(first: String = "2026-11-10", vaultId: String = "vault-1") -> JournalSnapshot {
    let days = (0 ..< 7).map { offset in
        let date = CalendarDates.addDays(first, offset)
        return JournalSnapshot.Day(
            date: date, startAt: at(date, hour: 0), streak: offset == 0 || offset == 1 ? 4 : 0, longest: 9
        )
    }
    return JournalSnapshot(
        vaultId: vaultId, writtenAt: at(first, hour: 9), days: days,
        entries: [
            CalendarDates.addDays(first, -1): JournalSnapshot.Entry(level: 2, preview: "Yesterday.", body: .present),
            first: JournalSnapshot.Entry(level: 4, preview: "Today, at length.", body: .present)
        ]
    )
}

private func meta(showContent: Bool = true, journal: Bool = true) -> SnapshotRead<WidgetMeta> {
    .found(sampleMeta(
        features: WidgetMeta.Features(inbox: true, journal: journal, tasks: true, calendar: true),
        showContent: showContent
    ))
}

private func page(_ entry: JournalWidgetEntry) -> JournalWidgetPage? {
    if case let .content(page) = entry.state { page } else { nil }
}

/// Widgets of an older or newer build read this file: its key names are the
/// contract.
private let schemaOne = ##"{"days":[{"date":"2027-01-15","longest":9,"startAt":"2027-01-15T05:00:00Z","streak":4}],"##
    + ##""entries":{"2027-01-14":{"body":"notPulled","level":1},"2027-01-15":{"body":"present","level":3,"##
    + ##""preview":"Snow."}},"schema":1,"vaultId":"vault-1","writtenAt":"2027-01-15T08:00:00Z"}"##

@Suite("Journal widget timeline")
struct JournalTimelineTests {
    @Test("journal.json's key names are schema 1; extra keys read, another schema does not")
    func schemaOneFile() throws {
        let written = try #require(ISO8601DateFormatter().date(from: "2027-01-15T08:00:00Z"))
        let value = JournalSnapshot(
            vaultId: "vault-1", writtenAt: written,
            days: [JournalSnapshot.Day(
                date: "2027-01-15", startAt: written.addingTimeInterval(-3 * 3600), streak: 4, longest: 9
            )],
            entries: [
                "2027-01-14": JournalSnapshot.Entry(level: 1, preview: nil, body: .notPulled),
                "2027-01-15": JournalSnapshot.Entry(level: 3, preview: "Snow.", body: .present)
            ]
        )
        let group = try TemporaryGroup()
        try group.store.write(value)
        let bytes = try Data(contentsOf: group.folder.appendingPathComponent(JournalSnapshot.fileName))
        #expect(String(bytes: bytes, encoding: .utf8) == schemaOne)
        let decoded: SnapshotRead<JournalSnapshot> = WidgetSnapshotStore.decode(Data(schemaOne.utf8))
        #expect(decoded.value == value)
        let newer = schemaOne.replacingOccurrences(of: #""schema":1,"#, with: #""schema":1,"mood":"calm","#)
        #expect((WidgetSnapshotStore.decode(Data(newer.utf8)) as SnapshotRead<JournalSnapshot>).value == value)
        let unknown: SnapshotRead<JournalSnapshot> = WidgetSnapshotStore.decode(
            Data(schemaOne.replacingOccurrences(of: #""schema":1"#, with: #""schema":2"#).utf8)
        )
        guard case .incompatible = unknown else {
            Issue.record("schema 2 read as \(unknown)")
            return
        }
    }

    @Test("an entry now, at each midnight and at 18:00 of each day without an entry, then stale at the end")
    func entries() throws {
        let timeline = JournalTimeline.timeline(
            file: .found(file()), meta: meta(), now: at("2026-11-10", hour: 9), zone: zone
        )
        let dates = timeline.entries.map(\.date)
        var expected = [at("2026-11-10", hour: 9)]
        for offset in 1 ..< 7 {
            let day = CalendarDates.addDays("2026-11-10", offset)
            expected += [at(day, hour: 0), at(day, hour: 18)]
        }
        expected.append(at("2026-11-17", hour: 0))
        #expect(dates == expected)
        #expect(timeline.policy == .never)
        let last = try #require(timeline.entries.last)
        guard case .stale = last.state else {
            Issue.record("the end of the file drew \(last.state)")
            return
        }
    }

    @Test("at midnight the next day's streak shows and today's entry becomes yesterday's")
    func midnight() throws {
        let before = try #require(page(JournalTimeline.entry(
            file: .found(file()), meta: meta(), at: at("2026-11-10", hour: 23, minute: 59), zone: zone
        )))
        let after = try #require(page(JournalTimeline.entry(
            file: .found(file()), meta: meta(), at: at("2026-11-11", hour: 0), zone: zone
        )))
        #expect(before.today == "2026-11-10" && before.streak == 4)
        #expect(before.todayState == .written(preview: "Today, at length."))
        #expect(after.today == "2026-11-11" && after.streak == 4 && after.longest == 9)
        #expect(after.todayState == .unwritten)
        #expect(after.week.suffix(2) == ["2026-11-10", "2026-11-11"])
        #expect(after.week.map(after.level) == [0, 0, 0, 0, 2, 4, 0])
        let third = try #require(page(JournalTimeline.entry(
            file: .found(file()), meta: meta(), at: at("2026-11-12", hour: 0), zone: zone
        )))
        #expect(third.streak == 0)
    }

    @Test("relevance rises at 18:00 on a day without an entry and not on a written day")
    func evening() {
        func score(_ day: String, _ hour: Int) -> Float? {
            JournalTimeline.entry(file: .found(file()), meta: meta(), at: at(day, hour: hour), zone: zone)
                .relevance?.score
        }
        #expect(score("2026-11-10", 20) == 0)
        #expect(score("2026-11-11", 17) == 0)
        #expect(score("2026-11-11", 18) == 1)
    }

    @Test("a zone change before the app writes again moves no day")
    func zoneChange() throws {
        // 2026-11-11 01:00 in Tokyo is still the 10th in New York, where the
        // app cut the days.
        let tokyo = try #require(TimeZone(identifier: "Asia/Tokyo"))
        let instant = at("2026-11-11", hour: 1, in: tokyo)
        let shown = try #require(page(JournalTimeline.entry(
            file: .found(file()), meta: meta(), at: instant, zone: tokyo
        )))
        #expect(shown.today == "2026-11-10")
    }

    @Test("before the file's first day and from its end on the widget draws stale")
    func outsideTheFile() {
        for date in [at("2026-11-09", hour: 23), at("2026-11-17", hour: 0), at("2026-12-01", hour: 9)] {
            let entry = JournalTimeline.entry(file: .found(file()), meta: meta(), at: date, zone: zone)
            guard case .stale = entry.state else {
                Issue.record("\(date) drew \(entry.state)")
                continue
            }
        }
    }

    @Test("content hidden keeps streak and dots and says Written today, even from a file that holds a preview")
    func contentHidden() throws {
        let shown = try #require(page(JournalTimeline.entry(
            file: .found(file()), meta: meta(showContent: false), at: at("2026-11-10", hour: 9), zone: zone
        )))
        #expect(shown.todayState == .written(preview: nil))
        #expect(shown.todayState.text == JournalWidgetCopy.writtenToday)
        #expect(shown.streak == 4 && shown.level("2026-11-10") == 4)
        #expect(JournalWidgetCopy.todayLabel(.written(preview: "Secret"), redacted: true) == "Today, Written today")
    }

    @Test("module off, another vault's file and no file draw their states")
    func states() {
        let now = at("2026-11-10", hour: 9)
        let off = JournalTimeline.entry(file: .found(file()), meta: meta(journal: false), at: now, zone: zone)
        let other = JournalTimeline.entry(file: .found(file(vaultId: "other")), meta: meta(), at: now, zone: zone)
        let missing = JournalTimeline.entry(file: .missing, meta: meta(), at: now, zone: zone)
        guard case .moduleOff(.journal) = off.state, case .noSnapshot = other.state, case .noSnapshot = missing.state
        else {
            Issue.record("states: \(off.state), \(other.state), \(missing.state)")
            return
        }
    }

    @Test("a day dot links to that day's page, today's line to today")
    func links() {
        let page = JournalWidgetPage.sample(now: at("2026-11-10", hour: 9))
        #expect(page.url("2026-11-08") == AppLink(destination: .journalDay(date: "2026-11-08"), vaultId: "sample").url)
        #expect(page.url(nil) == AppLink(destination: .journalToday, vaultId: "sample").url)
    }
}
