import Foundation
import Testing
import WidgetKit

@testable import Memry

// #4923. The Tasks timelines as a pure function of the snapshot, the date and
// the time zone: midnight rolls over to the next day's list, a time zone
// change picks the new local day, and the day after the last one is stale.

private let zone = TimeZone(identifier: "Europe/Istanbul") ?? .gmt

/// 2026-01-14 12:00 in `zone`.
private let noon: Date = {
    var calendar = Calendar(identifier: .gregorian)
    calendar.timeZone = zone
    return calendar.date(from: DateComponents(year: 2026, month: 1, day: 14, hour: 12)) ?? .now
}()

private func list(_ rows: [String], overdue: Int = 0, done: Int = 0) -> TasksSnapshot.List {
    TasksSnapshot.List(
        rows: rows, overdue: overdue, openCount: rows.count, done: [], doneCount: done, total: rows.count + done
    )
}

/// Seven days from Jan 14; each day's Today holds `today-<date>`, its
/// Tomorrow `tomorrow-<date>`.
private func file(vaultId: String = "vault-1") -> TasksSnapshot {
    let dates = (14 ... 20).map { "2026-01-\($0)" }
    let days = dates.map { date in
        TasksSnapshot.Day(date: date, lists: [
            "today": list(["today-\(date)"], overdue: date == "2026-01-14" ? 1 : 0),
            "tomorrow": list(["tomorrow-\(date)"]),
            "next7": list([])
        ])
    }
    var tasks: [String: TasksSnapshot.Row] = [:]
    for date in dates {
        for id in ["today-\(date)", "tomorrow-\(date)"] {
            tasks[id] = TasksSnapshot.Row(
                title: id, priority: 0, dueDate: date, dueTime: nil, isDone: false, isRepeating: false,
                hasOpenSubtasks: false, projectId: "p", projectColor: nil, path: nil
            )
        }
    }
    return TasksSnapshot(
        vaultId: vaultId, writtenAt: noon, days: days, lists: ["all": list(["a"])], tasks: tasks
    )
}

private func meta(tasks: Bool = true, showContent: Bool = true) -> SnapshotRead<WidgetMeta> {
    .found(sampleMeta(
        features: WidgetMeta.Features(inbox: true, journal: true, tasks: tasks, calendar: true),
        showContent: showContent
    ))
}

private func page(_ entry: TasksEntry) -> TasksPage? {
    if case let .content(page) = entry.state { page } else { nil }
}

@Suite("Tasks timeline")
struct TasksTimelineTests {
    @Test("one entry now, one per following midnight, then stale after the last day")
    func rollsOverThenStales() throws {
        let timeline = TasksTimeline.timeline(.tab(.today), file: .found(file()), meta: meta(), now: noon, zone: zone)

        #expect(timeline.entries.count == 8)
        #expect(timeline.entries.first?.date == noon)
        let firstPage = try #require(page(timeline.entries[0]))
        #expect(firstPage.list.rows == ["today-2026-01-14"])
        #expect(firstPage.today == "2026-01-14")
        // Midnight picks the next day's list.
        let second = try #require(page(timeline.entries[1]))
        #expect(second.list.rows == ["today-2026-01-15"])
        #expect(TaskDates.key(timeline.entries[1].date, zone: zone) == "2026-01-15")
        #expect(page(timeline.entries[6])?.list.rows == ["today-2026-01-20"])
        // The day after the last one is stale.
        let last = try #require(timeline.entries.last)
        #expect(TaskDates.key(last.date, zone: zone) == "2026-01-21")
        guard case .stale = last.state else {
            Issue.record("Jan 21 is not stale: \(last.state)")
            return
        }
    }

    @Test("a daylight-saving change that skips midnight moves only that day's rollover")
    func daylightSavingSkipsMidnight() throws {
        // Chile springs forward at 00:00 on Sunday 2026-09-06: that day starts at 01:00.
        let santiago = try #require(TimeZone(identifier: "America/Santiago"))
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = santiago
        let now = try #require(calendar.date(from: DateComponents(year: 2026, month: 9, day: 3, hour: 12)))
        let days = (3 ... 9).map { TasksSnapshot.Day(date: String(format: "2026-09-%02d", $0), lists: [:]) }

        let midnights = TasksTimeline.midnights(after: now, days: days, zone: santiago)

        #expect(midnights.map { TaskDates.key($0, zone: santiago) } == (4 ... 10).map {
            String(format: "2026-09-%02d", $0)
        })
        for midnight in midnights {
            #expect(midnight == calendar.startOfDay(for: midnight), "\(midnight) is not its day's start")
        }
        #expect(midnights.map { calendar.component(.hour, from: $0) } == [0, 0, 1, 0, 0, 0, 0])
    }

    @Test("a Tomorrow widget shows each day's Tomorrow list")
    func tomorrowList() {
        let timeline = TasksTimeline.timeline(
            .tab(.tomorrow), file: .found(file()), meta: meta(), now: noon, zone: zone
        )
        #expect(page(timeline.entries[0])?.list.rows == ["tomorrow-2026-01-14"])
        #expect(page(timeline.entries[1])?.list.rows == ["tomorrow-2026-01-15"])
    }

    @Test("a time zone change picks the list of the new local day")
    func timeZoneChange() throws {
        // 23:00 on Jan 14 in Istanbul is already Jan 15 in Tokyo.
        let late = noon.addingTimeInterval(11 * 3600)
        let tokyo = try #require(TimeZone(identifier: "Asia/Tokyo"))
        let here = TasksTimeline.entry(.tab(.today), file: .found(file()), meta: meta(), at: late, zone: zone)
        let there = TasksTimeline.entry(.tab(.today), file: .found(file()), meta: meta(), at: late, zone: tokyo)
        #expect(page(here)?.list.rows == ["today-2026-01-14"])
        #expect(page(there)?.list.rows == ["today-2026-01-15"])
        // 23:00 in Istanbul is 05:00 in Tokyo: its next midnight is 19 hours on.
        let timeline = TasksTimeline.timeline(.tab(.today), file: .found(file()), meta: meta(), now: late, zone: tokyo)
        #expect(timeline.entries[1].date == late.addingTimeInterval(19 * 3600))
        #expect(page(timeline.entries[1])?.list.rows == ["today-2026-01-16"])
    }

    @Test("All is the same list every day the file covers")
    func allList() {
        let timeline = TasksTimeline.timeline(.tab(.all), file: .found(file()), meta: meta(), now: noon, zone: zone)
        #expect(timeline.entries.count == 8)
        #expect(page(timeline.entries[3])?.list.rows == ["a"])
    }

    @Test("no meta, another vault's file, an unknown schema or no file draw Open Memry; Tasks off draws module off")
    func states() {
        func state(_ file: SnapshotRead<TasksSnapshot>, _ meta: SnapshotRead<WidgetMeta>) -> WidgetState<TasksPage> {
            TasksTimeline.timeline(.tab(.today), file: file, meta: meta, now: noon, zone: zone).entries[0].state
        }
        for (file, meta) in [
            (SnapshotRead.found(file()), SnapshotRead<WidgetMeta>.missing),
            (.found(file(vaultId: "vault-2")), meta()),
            (.incompatible, meta()),
            (.missing, meta()),
            (.unreadable, meta())
        ] {
            guard case .noSnapshot = state(file, meta) else {
                Issue.record("expected no snapshot for \(file) \(meta)")
                continue
            }
        }
        guard case .moduleOff(.tasks) = state(.found(file()), meta(tasks: false)) else {
            Issue.record("Tasks off does not draw module off")
            return
        }
        let missing = TasksTimeline.timeline(.tab(.today), file: .missing, meta: meta(), now: noon, zone: zone)
        #expect(missing.entries.count == 1)
    }

    @Test("the content switch reaches the page")
    func contentHidden() {
        let entry = TasksTimeline.entry(
            .tab(.today), file: .found(file()), meta: meta(showContent: false), at: noon, zone: zone
        )
        #expect(page(entry)?.showContent == false)
    }

    @Test("relevance is highest with overdue tasks, lower with open ones, zero when empty")
    func relevance() {
        let entries = TasksTimeline.timeline(
            .tab(.today), file: .found(file()), meta: meta(), now: noon, zone: zone
        ).entries
        #expect(entries[0].relevance?.score == 1)
        #expect(entries[1].relevance?.score == 0.5)
        let next7 = TasksTimeline.entry(.tab(.next7), file: .found(file()), meta: meta(), at: noon, zone: zone)
        #expect(next7.relevance?.score == 0)
        #expect(page(next7)?.isEmpty == true)
    }

    @Test("an unset or unknown list parameter is Today")
    func listParameter() {
        var intent = TasksConfigurationIntent()
        #expect(intent.selection == .tab(.today))
        intent.list = "someday"
        #expect(intent.selection == .tab(.today))
        intent.list = "next7"
        #expect(intent.selection == .tab(.next7))
        #expect(TaskListKey.allCases.map(\.rawValue) == ["today", "tomorrow", "next7", "all"])
        #expect(WidgetKind.tasks == "memry.tasks")
        #expect(WidgetKind.taskProgress == "memry.task-progress")
    }
}
