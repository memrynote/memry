import Foundation
import SwiftUI
import UIKit
import WidgetKit
import XCTest

@testable import Memry

// #4931. The Today widget's render budget. The extension computes a timeline
// and renders every entry inside one chronod `getTimeline` call; past the
// watchdog the placed tile draws blank. Each family renders the crowded worst
// case below, every entry of its timeline, in at most `budget`, and within
// 1.5 times Up Next's extra large render of its own crowded timeline, which
// draws on a placed iPad tile (the margin absorbs host load): 7 days of 100 events five minutes apart (the
// exporter's cap), 12 tasks a day, the journal and the inbox. With two
// flexible columns side by side extra large cost ~1.9 s an entry, 93 s for
// the timeline (REVIEW-6195); with fixed columns ~0.2 s, ~10 s.

private let newYork = TimeZone(identifier: "America/New_York") ?? .gmt

private func at(_ day: Int, _ hour: Int, _ minute: Int = 0) -> Date {
    var calendar = Calendar(identifier: .gregorian)
    calendar.timeZone = newYork
    return calendar.date(from: DateComponents(year: 2026, month: 1, day: day, hour: hour, minute: minute))
        ?? .distantPast
}

private func key(_ day: Int) -> String { String(format: "2026-01-%02d", day) }

private let crowdedDays = 14 ... 20

private func crowdedFiles() -> TodayFiles {
    var tasks: [String: TasksSnapshot.Row] = [:]
    var items: [String: CalendarSnapshot.Item] = [:]
    var taskDays: [TasksSnapshot.Day] = []
    var eventDays: [CalendarSnapshot.Day] = []
    for day in crowdedDays {
        let taskIds = (0 ..< 12).map { "t\(day)-\($0)" }
        for id in taskIds {
            tasks[id] = TasksSnapshot.Row(
                title: "A task with a fairly long title \(id)", priority: 2, dueDate: key(day), dueTime: "09:30",
                isDone: false, isRepeating: false, hasOpenSubtasks: false, projectId: "p", projectColor: nil, path: nil
            )
        }
        let list = TasksSnapshot.List(rows: taskIds, overdue: 3, openCount: 40, done: [], doneCount: 2, total: 42)
        taskDays.append(TasksSnapshot.Day(date: key(day), lists: ["today": list]))
        let eventIds = (0 ..< 100).map { "e\(day)-\($0)" }
        for (index, id) in eventIds.enumerated() {
            let start = at(day, 8).addingTimeInterval(Double(index) * 300)
            items[id] = CalendarSnapshot.Item(
                title: "Meeting with a long descriptive title \(id)", startAt: start,
                endAt: start.addingTimeInterval(1800), isAllDay: false, color: nil, kind: "event"
            )
        }
        eventDays.append(CalendarSnapshot.Day(date: key(day), items: eventIds, startAt: at(day, 0), count: 160))
    }
    return TodayFiles(
        tasks: .found(TasksSnapshot(
            vaultId: "vault-1", writtenAt: at(14, 8), days: taskDays, lists: [:], tasks: tasks
        )),
        calendar: .found(CalendarSnapshot(vaultId: "vault-1", writtenAt: at(14, 8), days: eventDays, items: items)),
        inbox: .found(InboxSnapshot(
            vaultId: "vault-1", writtenAt: at(14, 8), count: 7, typeCounts: ["link": 7], rows: [], byType: [:],
            items: [:]
        )),
        journal: .found(JournalSnapshot(
            vaultId: "vault-1", writtenAt: at(14, 8),
            days: crowdedDays.map {
                JournalSnapshot.Day(date: key($0), startAt: at($0, 0), streak: $0 - 10, longest: 12)
            },
            entries: [:]
        ))
    )
}

@MainActor
final class TodayRenderBudgetTests: XCTestCase {
    /// A sixth of the old extra large's 93 s, with room for a loaded host.
    private static let budget: Duration = .seconds(15)

    /// iPhone 17's medium and large at 3x, iPad Air 13-inch's extra large at
    /// 2x (`WidgetCanvas`).
    private struct Canvas {
        let family: WidgetFamily
        let size: CGSize
        let scale: CGFloat
    }

    private static let extraLarge = Canvas(family: .systemExtraLarge, size: CGSize(width: 795, height: 378.5), scale: 2)
    private static let canvases = [
        Canvas(family: .systemMedium, size: CGSize(width: 1049.0 / 3, height: 493.0 / 3), scale: 3),
        Canvas(family: .systemLarge, size: CGSize(width: 1049.0 / 3, height: 365), scale: 3),
        extraLarge
    ]

    func testCrowdedTimelineRendersInBudget() throws {
        let meta = SnapshotRead<WidgetMeta>.found(WidgetMeta(
            vaultId: "vault-1", writtenAt: at(14, 8), features: .allOn, calendarWeekStartsOn: 1,
            accentHex: "#000000", showContent: true
        ))
        let clock = ContinuousClock()
        let files = crowdedFiles()
        var entries: [TodayEntry] = []
        let compute = clock.measure {
            entries = TodayTimeline.timeline(files, meta: meta, now: at(14, 7, 30), zone: newYork).entries
        }
        XCTAssertEqual(entries.count, TodayTimeline.entryLimit)
        let upNext = UpNextTimeline.timeline(file: files.calendar, meta: meta, now: at(14, 7, 30), zone: newYork)
        let reference = clock.measure {
            for entry in upNext.entries {
                render(UpNextWidgetView(family: .systemExtraLarge, entry: entry), Self.extraLarge)
            }
        }
        var report = ["Up Next systemExtraLarge \(upNext.entries.count) entries: \(reference)"]
        for canvas in Self.canvases {
            let elapsed = clock.measure {
                for entry in entries {
                    render(TodayWidgetView(family: canvas.family, entry: entry), canvas)
                }
            }
            let line = "Today \(canvas.family) \(entries.count) entries: \(compute + elapsed)"
            report.append("\(line), per entry \(elapsed / entries.count)")
            XCTAssertLessThan(compute + elapsed, Self.budget, line)
            XCTAssertLessThan(compute + elapsed, reference * 1.5, line)
        }
        let attachment = XCTAttachment(string: report.joined(separator: "\n"))
        attachment.name = "render-budget"
        attachment.lifetime = .keepAlways
        add(attachment)
    }

    private func render(_ view: some View, _ canvas: Canvas) {
        let renderer = ImageRenderer(
            content: view.padding(16).frame(width: canvas.size.width, height: canvas.size.height)
        )
        renderer.scale = canvas.scale
        XCTAssertNotNil(renderer.uiImage)
    }
}
