import Foundation
import Testing
import WidgetKit

@testable import Memry

// #4931. The Today timeline as a pure function of the four snapshot files, the
// date and the time zone: each part is its module widget's entry at the same
// date, a part's file going stale or its module off touches that part alone,
// and the entries fall at every part's boundaries.

private let zone = TimeZone(identifier: "America/New_York") ?? .gmt

private func at(_ day: Int, _ hour: Int, _ minute: Int = 0, in zone: TimeZone = zone) -> Date {
    var calendar = Calendar(identifier: .gregorian)
    calendar.timeZone = zone
    return calendar.date(from: DateComponents(year: 2026, month: 1, day: day, hour: hour, minute: minute))
        ?? .distantPast
}

private func key(_ day: Int) -> String { String(format: "2026-01-%02d", day) }

private func meta(_ features: WidgetMeta.Features = .allOn) -> SnapshotRead<WidgetMeta> {
    .found(WidgetMeta(
        vaultId: "vault-1", writtenAt: at(14, 8), features: features, calendarWeekStartsOn: 1,
        accentHex: "#000000", showContent: true
    ))
}

private func timed(_ start: Date, _ end: Date) -> CalendarSnapshot.Item {
    CalendarSnapshot.Item(title: "T", startAt: start, endAt: end, isAllDay: false, color: nil, kind: "event")
}

/// Days 14 to 20 in New York, each cut at its midnight there.
private func calendar(_ items: [String: CalendarSnapshot.Item], days: [Int: [String]]) -> CalendarSnapshot {
    CalendarSnapshot(
        vaultId: "vault-1", writtenAt: at(14, 8),
        days: (14 ... 20).map { CalendarSnapshot.Day(date: key($0), items: days[$0] ?? [], startAt: at($0, 0)) },
        items: items
    )
}

/// The Today list of each covered day: `open[day]` tasks named `<day>-<n>`.
private func tasks(_ open: [Int: Int], vaultId: String = "vault-1") -> TasksSnapshot {
    var rows: [String: TasksSnapshot.Row] = [:]
    let days = open.keys.sorted().map { day in
        let ids = (0 ..< (open[day] ?? 0)).map { "\(day)-\($0)" }
        for id in ids {
            rows[id] = TasksSnapshot.Row(
                title: id, priority: 0, dueDate: key(day), dueTime: nil, isDone: false, isRepeating: false,
                hasOpenSubtasks: false, projectId: "p", projectColor: nil, path: nil
            )
        }
        let list = TasksSnapshot.List(
            rows: ids, overdue: 0, openCount: ids.count, done: [], doneCount: 0, total: ids.count
        )
        return TasksSnapshot.Day(date: key(day), lists: ["today": list])
    }
    return TasksSnapshot(vaultId: vaultId, writtenAt: at(14, 8), days: days, lists: [:], tasks: rows)
}

private let inbox = InboxSnapshot(
    vaultId: "vault-1", writtenAt: at(14, 8), count: 5, typeCounts: ["link": 5], rows: [], byType: [:], items: [:]
)

private let journal = JournalSnapshot(
    vaultId: "vault-1", writtenAt: at(14, 8),
    days: (14 ... 20).map { JournalSnapshot.Day(date: key($0), startAt: at($0, 0), streak: $0 - 10, longest: 12) },
    entries: [:]
)

private func files(
    tasks taskFile: TasksSnapshot = tasks([14: 3, 15: 1]),
    calendar calendarFile: SnapshotRead<CalendarSnapshot>? = nil,
    inbox inboxFile: SnapshotRead<InboxSnapshot> = .found(inbox)
) -> TodayFiles {
    let events = calendar(
        ["a": timed(at(14, 9), at(14, 10)), "b": timed(at(14, 11), at(14, 12)), "c": timed(at(15, 9), at(15, 10))],
        days: [14: ["a", "b"], 15: ["c"]]
    )
    return TodayFiles(
        tasks: .found(taskFile), calendar: calendarFile ?? .found(events), inbox: inboxFile, journal: .found(journal)
    )
}

private func page(_ timeline: Timeline<TodayEntry>, at date: Date) throws -> TodayPage {
    try #require(timeline.entries.last { $0.date <= date }?.page)
}

private func eventIds(_ page: TodayPage) -> [String]? {
    page.events.value?.todayRows.map(\.id)
}

private func taskIds(_ page: TodayPage) -> [String]? {
    page.tasks.value?.openRows.map(\.id)
}

private func isUpdate<Value>(_ part: TodayPart<Value>) -> Bool {
    if case .update = part { true } else { false }
}

@Suite("Today timeline")
struct TodayTimelineTests {
    @Test("an event ending moves the events section and the summary on")
    func eventEnds() throws {
        let timeline = TodayTimeline.timeline(files(), meta: meta(), now: at(14, 9, 30), zone: zone)
        let before = try page(timeline, at: at(14, 9, 59))
        #expect(eventIds(before) == ["a", "b"])
        #expect(WidgetCopy.todaySummary(tasks: before.openTasks, events: before.eventsToday)
            == "3 tasks due today · 2 events")
        let after = try page(timeline, at: at(14, 10))
        #expect(eventIds(after) == ["b"])
        #expect(after.eventsToday == 1)
        #expect(taskIds(after) == ["14-0", "14-1", "14-2"])
    }

    @Test("midnight moves both sections, the streak and the header to the next day")
    func midnight() throws {
        let timeline = TodayTimeline.timeline(files(), meta: meta(), now: at(14, 13), zone: zone)
        #expect(timeline.entries.contains { $0.date == at(15, 0) })
        let next = try page(timeline, at: at(15, 0))
        #expect(next.today == key(15))
        #expect(eventIds(next) == ["c"])
        #expect(taskIds(next) == ["15-0"])
        #expect(next.journal.value?.streak == 5)
        #expect(next.inbox.value?.waiting == 5)
    }

    @Test("a stale tasks file turns the tasks section alone to Open Memry to update")
    func staleTasks() throws {
        let timeline = TodayTimeline.timeline(files(tasks: tasks([14: 3])), meta: meta(), now: at(14, 13), zone: zone)
        let next = try page(timeline, at: at(15, 0))
        #expect(isUpdate(next.tasks))
        #expect(next.openTasks == nil)
        #expect(eventIds(next) == ["c"])
        #expect(WidgetCopy.todaySummary(tasks: next.openTasks, events: next.eventsToday) == "1 event")
        #expect(next.journal.value != nil && next.inbox.value != nil)
    }

    @Test("a missing, unknown-schema or other vault's file turns its part alone to update")
    func missingParts() throws {
        let read = files(
            tasks: tasks([14: 3], vaultId: "vault-2"), calendar: .incompatible, inbox: .missing
        )
        let today = try #require(TodayTimeline.entry(read, meta: meta(), at: at(14, 9), zone: zone).page)
        #expect(isUpdate(today.tasks) && isUpdate(today.events) && isUpdate(today.inbox))
        #expect(today.journal.value?.streak == 4)
        #expect(today.modulesOff(.systemMedium) == nil)
    }

    @Test("a module off drops its part and its summary; all off draws the module-off state")
    func modulesOff() throws {
        let calendarOff = WidgetMeta.Features(inbox: true, journal: true, tasks: true, calendar: false)
        let page = try #require(TodayTimeline.entry(files(), meta: meta(calendarOff), at: at(14, 9), zone: zone).page)
        #expect(!page.events.isOn && page.tasks.isOn)
        #expect(WidgetCopy.todaySummary(tasks: page.openTasks, events: page.eventsToday) == "3 tasks due today")
        #expect(page.modulesOff(.systemMedium) == nil)

        let sectionsOff = WidgetMeta.Features(inbox: true, journal: false, tasks: false, calendar: false)
        let footer = try #require(TodayTimeline.entry(files(), meta: meta(sectionsOff), at: at(14, 9)).page)
        #expect(footer.modulesOff(.systemMedium) == [.calendar, .tasks])
        #expect(footer.modulesOff(.systemLarge) == nil)

        let none = WidgetMeta.Features(inbox: false, journal: false, tasks: false, calendar: false)
        let off = try #require(TodayTimeline.entry(files(), meta: meta(none), at: at(14, 9)).page)
        #expect(off.modulesOff(.systemLarge) == [.calendar, .tasks, .inbox, .journal])
        #expect(WidgetCopy.modulesOff([.calendar, .tasks]) == "Calendar and Tasks are turned off")
    }

    @Test("without meta.json the widget draws Open Memry and waits for the app")
    func noMeta() {
        let timeline = TodayTimeline.timeline(files(), meta: .missing, now: at(14, 9), zone: zone)
        #expect(timeline.entries.count == 1)
        #expect(timeline.entries[0].page == nil)
    }

    @Test("event boundaries are held five minutes apart; midnights never move")
    func spacing() throws {
        let read = files(calendar: .found(calendar(
            ["a": timed(at(14, 10), at(14, 10, 2)), "b": timed(at(14, 10, 4), at(14, 11)),
             "late": timed(at(14, 23, 57), at(15, 1))],
            days: [14: ["a", "b", "late"], 15: ["late"]]
        )))
        let dates = TodayTimeline.timeline(read, meta: meta(), now: at(14, 9, 58), zone: zone).entries.map(\.date)
        for (earlier, later) in zip(dates, dates.dropFirst()) where later != at(15, 0) {
            #expect(later.timeIntervalSince(earlier) >= 5 * 60, "\(earlier) → \(later)")
        }
        #expect(dates.contains(at(15, 0)))
    }

    @Test("days follow the files' own day starts after a change of zone")
    func zoneChange() throws {
        let losAngeles = TimeZone(identifier: "America/Los_Angeles") ?? .gmt
        let timeline = TodayTimeline.timeline(files(), meta: meta(), now: at(14, 13), zone: losAngeles)
        let dates = timeline.entries.map(\.date)
        // New York's midnight, where calendar.json and journal.json cut the day.
        #expect(dates.contains(at(15, 0)))
        let atNewYorkMidnight = try page(timeline, at: at(15, 0))
        #expect(eventIds(atNewYorkMidnight) == ["c"])
        #expect(atNewYorkMidnight.journal.value?.streak == 5)
    }

    @Test("past the end of every file each part waits for the app")
    func endOfHorizon() throws {
        let timeline = TodayTimeline.timeline(files(), meta: meta(), now: at(14, 13), zone: zone)
        #expect(timeline.policy == .never)
        let last = try page(timeline, at: at(21, 9))
        #expect(isUpdate(last.tasks) && isUpdate(last.events) && isUpdate(last.journal) && isUpdate(last.inbox))
        #expect(try #require(timeline.entries.last).date == at(21, 8))
    }

    @Test("a timeline past the entry limit ends early and asks again")
    func entryLimit() {
        var items: [String: CalendarSnapshot.Item] = [:]
        for index in 0 ..< 60 {
            let start = at(14, 9).addingTimeInterval(Double(index) * 7200)
            items["e\(index)"] = timed(start, start.addingTimeInterval(1800))
        }
        let busy = files(calendar: .found(calendar(items, days: [14: Array(items.keys)])))
        let timeline = TodayTimeline.timeline(busy, meta: meta(), now: at(14, 8), zone: zone)

        #expect(timeline.entries.count == TodayTimeline.entryLimit)
        #expect(timeline.policy == .atEnd)
    }

    @Test("relevance is the higher of the Tasks and Up Next scores")
    func relevance() {
        let soon = TodayTimeline.entry(files(), meta: meta(), at: at(14, 8, 45), zone: zone)
        #expect(soon.relevance?.score == 1)
        // No open task scores 0; Up Next's next item is tomorrow's, 0.4.
        let later = TodayTimeline.entry(files(tasks: tasks([14: 0])), meta: meta(), at: at(14, 12, 30), zone: zone)
        #expect(later.relevance?.score == 0.4)
    }
}
