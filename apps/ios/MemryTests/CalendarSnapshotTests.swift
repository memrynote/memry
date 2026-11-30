import Foundation
import Testing

@testable import Memry

// #4925. `calendar.json` schema 1 as a shipped format.

private let schemaOneSnapshot = CalendarSnapshot(
    vaultId: "vault-1",
    writtenAt: Date(timeIntervalSince1970: 1_800_000_000),
    days: [
        CalendarSnapshot.Day(
            date: "2027-01-15", items: ["all", "e1"], startAt: Date(timeIntervalSince1970: 1_800_000_000), count: 3,
            coveredUntil: Date(timeIntervalSince1970: 1_800_007_200)
        ),
        CalendarSnapshot.Day(
            date: "2027-01-16", items: [], startAt: Date(timeIntervalSince1970: 1_800_086_400), count: 0
        )
    ],
    items: [
        "all": CalendarSnapshot.Item(
            title: "Offsite", startAt: Date(timeIntervalSince1970: 1_800_000_000),
            endAt: Date(timeIntervalSince1970: 1_800_086_400), isAllDay: true, color: "#ff0000", kind: "event"
        ),
        "e1": CalendarSnapshot.Item(
            title: nil, startAt: Date(timeIntervalSince1970: 1_800_003_600), endAt: nil, isAllDay: false,
            color: nil, kind: "reminder"
        )
    ],
    marks: ["2027-01-15": 3, "2027-02-01": 1]
)

@Suite("Calendar snapshot")
struct CalendarSnapshotTests {
    /// Widgets of an older or newer build read this file: its key names are
    /// the contract.
    @Test("calendar.json schema 1 keeps its key names, and a newer file with extra fields still reads")
    func schemaOne() throws {
        let group = try TemporaryGroup()
        let schemaOne = ##"{"days":[{"count":3,"coveredUntil":"2027-01-15T10:00:00Z","date":"2027-01-15","##
            + ##""items":["all","e1"],"##
            + ##""startAt":"2027-01-15T08:00:00Z"},{"count":0,"date":"2027-01-16","items":[],"##
            + ##""startAt":"2027-01-16T08:00:00Z"}],"##
            + ##""items":{"all":{"color":"#ff0000","endAt":"2027-01-16T08:00:00Z","isAllDay":true,"kind":"event","##
            + ##""startAt":"2027-01-15T08:00:00Z","title":"Offsite"},"e1":{"isAllDay":false,"kind":"reminder","##
            + ##""startAt":"2027-01-15T09:00:00Z"}},"marks":{"2027-01-15":3,"2027-02-01":1},"##
            + ##""schema":1,"vaultId":"vault-1","writtenAt":"2027-01-15T08:00:00Z"}"##

        try group.store.write(schemaOneSnapshot)

        let written = try Data(contentsOf: group.folder.appendingPathComponent(CalendarSnapshot.fileName))
        #expect(String(bytes: written, encoding: .utf8) == schemaOne)
        let decoded: SnapshotRead<CalendarSnapshot> = WidgetSnapshotStore.decode(Data(schemaOne.utf8))
        #expect(decoded.value == schemaOneSnapshot)

        let newer = schemaOne
            .replacingOccurrences(of: #""schema":1,"#, with: #""schema":1,"weeks":[],"#)
            .replacingOccurrences(of: #""kind":"event","#, with: #""kind":"event","location":"Room 2","#)
        let read: SnapshotRead<CalendarSnapshot> = WidgetSnapshotStore.decode(Data(newer.utf8))
        #expect(read.value == schemaOneSnapshot)
    }

    /// Builds before each day carried its start, count and coveredUntil,
    /// and before `marks`, wrote none: their files still read, the widget then cutting days in
    /// its own time zone and counting the items listed.
    @Test("a schema 1 file without day starts, counts, coveredUntil or marks still reads")
    func withoutDayStarts() throws {
        let old = ##"{"days":[{"date":"2027-01-15","items":["e1"]}],"items":{"e1":{"isAllDay":false,"##
            + ##""kind":"reminder","startAt":"2027-01-15T09:00:00Z"}},"schema":1,"vaultId":"vault-1","##
            + ##""writtenAt":"2027-01-15T08:00:00Z"}"##
        let read: SnapshotRead<CalendarSnapshot> = WidgetSnapshotStore.decode(Data(old.utf8))
        let file = try #require(read.value)
        #expect(file.days == [CalendarSnapshot.Day(date: "2027-01-15", items: ["e1"])])
        let day = try #require(file.days.first)
        #expect(day.startAt == nil && day.count == nil && day.coveredUntil == nil)
        #expect(file.marks == nil)
        let page = UpNextPage(file: file, at: Date(timeIntervalSince1970: 1_800_000_000), today: "2027-01-15",
                              showContent: true, zone: .gmt)
        #expect(page.next?.id == "e1" && page.days.first?.count == 1)
    }

    @Test("a file of an unknown schema reads as incompatible, a half-written one as unreadable")
    func unknownAndTorn() throws {
        let group = try TemporaryGroup()
        try group.store.write(schemaOneSnapshot)
        let url = group.folder.appendingPathComponent(CalendarSnapshot.fileName)
        let written = try Data(contentsOf: url)

        let two = try #require(String(bytes: written, encoding: .utf8))
            .replacingOccurrences(of: #""schema":1"#, with: #""schema":2"#)
        guard case .incompatible = WidgetSnapshotStore.decode(Data(two.utf8)) as SnapshotRead<CalendarSnapshot> else {
            Issue.record("schema 2 did not read as incompatible")
            return
        }
        try written.prefix(written.count / 2).write(to: url)
        guard case .unreadable = group.store.read(CalendarSnapshot.self) else {
            Issue.record("a half-written file did not read as unreadable")
            return
        }
        try FileManager.default.removeItem(at: url)
        guard case .missing = group.store.read(CalendarSnapshot.self) else {
            Issue.record("a missing file did not read as missing")
            return
        }
    }
}
