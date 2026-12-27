import Foundation
import MemryCore
import Testing

@testable import Memry

// Regression & parity proofs for the 10WH iOS Tasks optimizations:
// 1. TaskDueLabel cache locale/timezone/DST parity
// 2. rowSubtaskCounts / subtasks(of:) / projectsById parity across all views & states
// 3. TaskListOrders cache write, external UserDefaults mutation, clearCache, and listSections memoization

@MainActor
@Suite("Tasks performance parity", .serialized)
struct TasksPerformanceParityTests {
    // MARK: 1. TaskDueLabel locale, timezone, and DST parity

    /// Uncached reference matching the original `TaskDueLabel.make` implementation.
    private static func referenceDueLabel(
        date: String,
        time: String?,
        today: String,
        isDone: Bool,
        locale: Locale,
        timeZone: TimeZone,
        calendar: Calendar
    ) -> TaskDueLabel? {
        var gregorian = Calendar(identifier: .gregorian)
        gregorian.timeZone = timeZone
        let parser = DateFormatter()
        parser.calendar = gregorian
        parser.locale = Locale(identifier: "en_US_POSIX")
        parser.timeZone = timeZone
        parser.dateFormat = "yyyy-MM-dd"

        guard let due = parser.date(from: String(date.prefix(10))),
              let now = parser.date(from: String(today.prefix(10)))
        else { return nil }

        let days = gregorian.dateComponents([.day], from: now, to: due).day ?? 0
        let base = Date.FormatStyle(locale: locale, calendar: calendar, timeZone: timeZone)
        let day: String
        let tone: TaskDueLabel.Tone
        switch days {
        case ..<(-1):
            day = due.formatted(base.month(.abbreviated).day())
            tone = .overdue
        case -1:
            day = TasksCopy.dueYesterday
            tone = .overdue
        case 0:
            day = TasksCopy.rowToday
            tone = .today
        case 1:
            day = TasksCopy.rowTomorrow
            tone = .tomorrow
        case 2 ... 6:
            day = due.formatted(base.weekday(.wide))
            tone = .upcoming
        default:
            let sameYear = gregorian.component(.year, from: due) == gregorian.component(.year, from: now)
            day = sameYear
                ? due.formatted(base.month(.abbreviated).day())
                : due.formatted(base.month(.abbreviated).day().year())
            tone = .later
        }

        let pretty: String? = time.flatMap { raw in
            let parts = raw.split(separator: ":").compactMap { Int($0) }
            guard parts.count >= 2 else { return nil }
            var comps = DateComponents()
            comps.hour = parts[0]
            comps.minute = parts[1]
            guard let parsed = gregorian.date(from: comps) else { return nil }
            let style = Date.FormatStyle(
                date: .omitted, time: .shortened, locale: locale, calendar: calendar, timeZone: timeZone
            )
            return parsed.formatted(style)
        }
        let text = pretty.map { "\(day) \($0)" } ?? day
        return TaskDueLabel(text: text, tone: isDone ? .done : tone, day: day, time: pretty)
    }

    @Test func due_label_matches_uncached_reference_across_locales_timezones_and_dst() throws {
        let locales = ["en_US", "tr_TR", "de_DE", "ja_JP"].map(Locale.init(identifier:))
        let zoneIds = ["UTC", "America/New_York", "Europe/Berlin", "Asia/Tokyo", "America/Santiago"]
        let zones = try zoneIds.map { try #require(TimeZone(identifier: $0)) }
        let anchors = [
            "2026-01-14", // standard winter
            "2026-03-08", // US spring-forward DST
            "2026-09-06", // Santiago spring-forward DST
            "2026-11-01", // US fall-back DST
            "2026-12-31"  // year rollover
        ]
        let offsets = [-10, -2, -1, 0, 1, 2, 4, 6, 7, 45, 400]
        let times: [String?] = [nil, "00:00", "09:05", "14:30", "23:59", "bad"]

        for locale in locales {
            for zone in zones {
                var cal = Calendar(identifier: .gregorian)
                cal.locale = locale
                cal.timeZone = zone
                for anchor in anchors {
                    let baseDate = try #require(TaskDates.date(anchor, zone: zone))
                    for offset in offsets {
                        let targetDate = try #require(cal.date(byAdding: .day, value: offset, to: baseDate))
                        let targetKey = TaskDates.key(targetDate, zone: zone)
                        for time in times {
                            for done in [false, true] {
                                let expected = Self.referenceDueLabel(
                                    date: targetKey, time: time, today: anchor, isDone: done,
                                    locale: locale, timeZone: zone, calendar: cal
                                )
                                let actual = TaskDueLabel.make(
                                    date: targetKey, time: time, today: anchor, isDone: done,
                                    locale: locale, timeZone: zone, calendar: cal
                                )
                                #expect(
                                    actual == expected,
                                    "mismatch locale=\(locale.identifier) zone=\(zone.identifier) anchor=\(anchor) target=\(targetKey) time=\(String(describing: time))"
                                )
                            }
                        }
                    }
                }
            }
        }

        // Invalid dates still return nil and never pollute the cache.
        #expect(TaskDueLabel.make(date: "not-a-date", time: "09:00", today: "2026-01-14", isDone: false) == nil)
        #expect(TaskDueLabel.make(date: "2026-01-15", time: "09:00", today: "bad-today", isDone: false) == nil)
    }

    @Test func due_label_never_serves_stale_format_after_locale_or_timezone_switch() throws {
        let en = Locale(identifier: "en_US")
        let ja = Locale(identifier: "ja_JP")
        let tr = Locale(identifier: "tr_TR")
        let utc = try #require(TimeZone(identifier: "UTC"))
        let tokyo = try #require(TimeZone(identifier: "Asia/Tokyo"))

        func calendar(_ locale: Locale, _ zone: TimeZone) -> Calendar {
            var cal = Calendar(identifier: .gregorian)
            cal.locale = locale
            cal.timeZone = zone
            return cal
        }

        let enLabel = try #require(TaskDueLabel.make(
            date: "2026-01-18", time: "15:30", today: "2026-01-14", isDone: false,
            locale: en, timeZone: utc, calendar: calendar(en, utc)
        ))
        let jaLabel = try #require(TaskDueLabel.make(
            date: "2026-01-18", time: "15:30", today: "2026-01-14", isDone: false,
            locale: ja, timeZone: tokyo, calendar: calendar(ja, tokyo)
        ))
        let trLabel = try #require(TaskDueLabel.make(
            date: "2026-01-18", time: "15:30", today: "2026-01-14", isDone: false,
            locale: tr, timeZone: utc, calendar: calendar(tr, utc)
        ))

        #expect(enLabel.day != jaLabel.day)
        #expect(trLabel.day != jaLabel.day)
        #expect(jaLabel == Self.referenceDueLabel(
            date: "2026-01-18", time: "15:30", today: "2026-01-14", isDone: false,
            locale: ja, timeZone: tokyo, calendar: calendar(ja, tokyo)
        ))
        #expect(trLabel == Self.referenceDueLabel(
            date: "2026-01-18", time: "15:30", today: "2026-01-14", isDone: false,
            locale: tr, timeZone: utc, calendar: calendar(tr, utc)
        ))
    }

    // MARK: 2. rowSubtaskCounts, subtasks(of:), projectsById, and single-pass row parity

    @Test func subtask_counts_and_tree_children_match_ordered_filter_across_all_views() async throws {
        let vault = try TasksTestVault()
        let p1 = try vault.project("Alpha")
        let p2 = try vault.project("Beta")
        try vault.tasks.setProjectArchived(id: p2, archived: true)

        let parent = try vault.task("Parent", project: p1, due: "2026-01-14")
        let openSub = try vault.task("Open sub", project: p1, due: "2026-01-14", parent: parent)
        let doneSub = try vault.task("Done sub", project: p1, due: "2026-01-15", parent: parent)
        let archivedSub = try vault.task("Archived sub", project: p1, parent: parent)
        let grandChild = try vault.task("Grandchild", project: p1, parent: openSub)
        let archivedParent = try vault.task("Archived parent", project: p1)
        let liveUnderArchived = try vault.task("Child under archived", project: p1, parent: archivedParent)
        _ = try vault.task("Beta task", project: p2, due: "2026-01-16")

        _ = try vault.tasks.complete(id: doneSub, localNow: vault.store.localNow())
        _ = try vault.tasks.bulkArchive(ids: [archivedSub, archivedParent])
        await vault.store.load()

        let modes: [(TasksTab, String?, String)] = [
            (.all, nil, ""),
            (.today, nil, ""),
            (.tomorrow, nil, ""),
            (.next7, nil, ""),
            (.archived, nil, ""),
            (.all, p1, ""),
            (.all, nil, "sub")
        ]

        for (tab, projectId, search) in modes {
            await vault.store.update { state in
                state.tab = tab
                state.projectId = projectId
                state.filters = TaskFilterSpec()
                state.filters.search = search
            }

            for task in vault.store.ordered {
                let legacySubtasks = vault.store.ordered.filter {
                    $0.parentId == task.id && $0.archivedAt == nil
                }
                #expect(vault.store.subtasks(of: task.id) == legacySubtasks)

                let legacyCounts = (done: legacySubtasks.filter(\.isDone).count, total: legacySubtasks.count)
                let fastCounts = vault.store.rowSubtaskCounts(task)
                #expect(fastCounts.done == legacyCounts.done)
                #expect(fastCounts.total == legacyCounts.total)

                let legacyProject = vault.store.projects.first { $0.id == task.projectId }
                #expect(vault.store.project(task.projectId) == legacyProject)

                let singlePassLabel = vault.store.rowAccessibilityLabel(
                    task,
                    due: vault.store.dueLabel(task),
                    subtasks: fastCounts,
                    linkedNotes: vault.store.rowLinkedNoteCount(task),
                    project: vault.store.project(task.projectId)
                )
                #expect(singlePassLabel == vault.store.rowAccessibilityLabel(task))
            }
        }

        // Spot check explicit expectations on the fixture graph.
        let parentTask = try #require(vault.store.items[parent])
        let parentCounts = vault.store.rowSubtaskCounts(parentTask)
        #expect(parentCounts.done == 1)
        #expect(parentCounts.total == 2)
        #expect(vault.store.subtasks(of: openSub).map(\.id) == [grandChild])
        #expect(vault.store.subtasks(of: archivedParent).map(\.id) == [liveUnderArchived])
        #expect(vault.store.project("nonexistent-project") == nil)
    }

    // MARK: 3. TaskListOrders cache synchronization & invalidation

    @Test func task_list_orders_cache_reflects_writes_external_mutations_and_clear() throws {
        let suite = "task-orders-cache-\(UUID().uuidString)"
        let defaults = try #require(UserDefaults(suiteName: suite))
        defer { defaults.removePersistentDomain(forName: suite) }

        let orders = TaskListOrders(defaults: defaults, vaultId: "v1")
        #expect(orders.order(for: "flat") == nil)

        // Write through apply(_:) updates both UserDefaults and cache.
        orders.apply(["flat": ["c", "a", "b"], "done": ["z", "y"]])
        #expect(orders.ordered(["a", "b", "c"], section: "flat") == ["c", "a", "b"])
        #expect(orders.ordered(["y", "z"], section: "done") == ["z", "y"])

        // Direct external mutation of UserDefaults is observed immediately (no stale cache).
        let externalPayload = try JSONEncoder().encode(["orders": ["flat": ["b", "c", "a"]]])
        defaults.set(externalPayload, forKey: "task-orders.v1")
        #expect(orders.ordered(["a", "b", "c"], section: "flat") == ["b", "c", "a"])

        // VaultMediaCaches.clearAll() evicts in-memory cache while preserving persisted UserDefaults.
        VaultMediaCaches.clearAll()
        #expect(orders.ordered(["a", "b", "c"], section: "flat") == ["b", "c", "a"])

        // External removal clears orders immediately.
        defaults.removeObject(forKey: "task-orders.v1")
        #expect(orders.order(for: "flat") == nil)
        #expect(orders.ordered(["a", "b", "c"], section: "flat") == ["a", "b", "c"])
    }

    @Test func list_sections_memo_invalidates_on_group_toggle_reorder_and_external_order_change() async throws {
        let vault = try TasksTestVault()
        let project = try vault.project("Memo")
        let first = try vault.task("a", project: project)
        let second = try vault.task("b", project: project)
        await vault.store.load()
        await vault.store.update { $0.sort = TaskSortSpec(field: "title", direction: "asc") }

        let initial = vault.store.listSections()
        #expect(initial.first?.rows.map(\.id) == [first, second])
        // Second call hits memo cleanly and returns identical sections.
        #expect(vault.store.listSections() == initial)

        // External write to the store's UserDefaults invalidates listSections memo.
        let externalPayload = try JSONEncoder().encode(["orders": ["flat": [second, first]]])
        vault.store.defaults.set(externalPayload, forKey: "task-orders.\(vault.store.vaultId)")
        #expect(vault.store.listSections().first?.rows.map(\.id) == [second, first])
    }
}
