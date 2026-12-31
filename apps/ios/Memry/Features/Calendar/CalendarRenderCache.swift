import Foundation
import MemryCore

/// Non-observable render cache owned by `CalendarStore` so reading from SwiftUI
/// `body` never triggers observation mutations while invalidating immediately on
/// data, filter, or timezone changes.
@MainActor
final class CalendarRenderCache {
    private var windowsVersion: UInt64 = 0
    private var sourcesVersion: UInt64 = 0

    private struct VisibleKey: Hashable {
        let window: CalendarWindow
        let windowsVersion: UInt64
        let sourcesVersion: UInt64
        let filter: CalendarFilterKey
    }

    private struct MonthKey: Hashable {
        let window: CalendarWindow
        let windowsVersion: UInt64
        let sourcesVersion: UInt64
        let filter: CalendarFilterKey
        let gridFirst: String
        let gridLast: String
        let gridCount: Int
        let timeZoneId: String
        let timeZoneOffset: Int
    }

    private struct YearKey: Hashable {
        let window: CalendarWindow
        let windowsVersion: UInt64
        let sourcesVersion: UInt64
        let filter: CalendarFilterKey
        let year: Int
        let timeZoneId: String
        let timeZoneOffset: Int
    }

    private struct TimelineKey: Equatable {
        let range: CalendarWindow
        let anchor: String
        let today: String
        let weekStartsOn: Int
        let settings: TimelineSettings
        let windowsVersion: UInt64
        let sourcesVersion: UInt64
        let filter: CalendarFilterKey
        let timeZoneId: String
        let timeZoneOffset: Int
    }

    private struct CachedTimeline {
        let key: TimelineKey
        // Retains the exact COW array buffers so baseAddress cannot be reused
        // while cached (prevents ABA collisions without O(N) array comparison).
        let tasks: [TaskItem]
        let projects: [ProjectItem]
        let snapshot: CalendarTimelineSnapshot
    }

    private var visibleEntries: [(key: VisibleKey, items: [CalendarItem])] = []
    private var monthEntries: [(key: MonthKey, buckets: CalendarMonthBuckets)] = []
    private var yearEntries: [(key: YearKey, busy: CalendarYearBusyDays)] = []
    private var timelineEntry: CachedTimeline?

    func invalidateWindows() {
        windowsVersion &+= 1
        visibleEntries.removeAll(keepingCapacity: true)
        monthEntries.removeAll(keepingCapacity: true)
        yearEntries.removeAll(keepingCapacity: true)
        timelineEntry = nil
    }

    func invalidateSources() {
        sourcesVersion &+= 1
        visibleEntries.removeAll(keepingCapacity: true)
        monthEntries.removeAll(keepingCapacity: true)
        yearEntries.removeAll(keepingCapacity: true)
        timelineEntry = nil
    }

    func visibleItems(
        window: CalendarWindow,
        raw: [CalendarItem],
        state: CalendarViewState,
        sources: [CalendarSourceRecord]
    ) -> [CalendarItem] {
        let key = VisibleKey(
            window: window,
            windowsVersion: windowsVersion,
            sourcesVersion: sourcesVersion,
            filter: CalendarFilterKey(state)
        )
        if let hit = visibleEntries.first(where: { $0.key == key }) {
            return hit.items
        }
        let filtered = CalendarStore.visible(raw, state: state, sources: sources)
        if visibleEntries.count >= 6 { visibleEntries.removeFirst() }
        visibleEntries.append((key, filtered))
        return filtered
    }

    func monthBuckets(
        window: CalendarWindow,
        grid: [String],
        visibleItems: [CalendarItem],
        state: CalendarViewState,
        timeZone: TimeZone = .current
    ) -> CalendarMonthBuckets {
        let key = MonthKey(
            window: window,
            windowsVersion: windowsVersion,
            sourcesVersion: sourcesVersion,
            filter: CalendarFilterKey(state),
            gridFirst: grid.first ?? "",
            gridLast: grid.last ?? "",
            gridCount: grid.count,
            timeZoneId: timeZone.identifier,
            timeZoneOffset: timeZone.secondsFromGMT()
        )
        if let hit = monthEntries.first(where: { $0.key == key }) {
            return hit.buckets
        }
        let buckets = CalendarMonthBuckets(items: visibleItems, grid: grid, timeZone: timeZone)
        if monthEntries.count >= 2 { monthEntries.removeFirst() }
        monthEntries.append((key, buckets))
        return buckets
    }

    func yearBusyDays(
        window: CalendarWindow,
        year: Int,
        visibleItems: [CalendarItem],
        state: CalendarViewState,
        timeZone: TimeZone = .current
    ) -> CalendarYearBusyDays {
        let key = YearKey(
            window: window,
            windowsVersion: windowsVersion,
            sourcesVersion: sourcesVersion,
            filter: CalendarFilterKey(state),
            year: year,
            timeZoneId: timeZone.identifier,
            timeZoneOffset: timeZone.secondsFromGMT()
        )
        if let hit = yearEntries.first(where: { $0.key == key }) {
            return hit.busy
        }
        let busy = CalendarYearBusyDays(items: visibleItems, year: year, timeZone: timeZone)
        if yearEntries.count >= 2 { yearEntries.removeFirst() }
        yearEntries.append((key, busy))
        return busy
    }

    func timelineSnapshot(
        anchor: String,
        today: String,
        weekStartsOn: Int,
        state: CalendarViewState,
        range: CalendarWindow,
        events: [CalendarItem],
        tasks: [TaskItem],
        projects: [ProjectItem],
        timeZone: TimeZone = .current
    ) -> CalendarTimelineSnapshot {
        let key = TimelineKey(
            range: range,
            anchor: anchor,
            today: today,
            weekStartsOn: weekStartsOn,
            settings: state.timeline,
            windowsVersion: windowsVersion,
            sourcesVersion: sourcesVersion,
            filter: CalendarFilterKey(state),
            timeZoneId: timeZone.identifier,
            timeZoneOffset: timeZone.secondsFromGMT()
        )
        if let cached = timelineEntry,
           cached.key == key,
           Self.sameStorage(cached.tasks, tasks),
           Self.sameStorage(cached.projects, projects)
        {
            return cached.snapshot
        }
        let window = TimelineModel.window(anchor: anchor, zoom: state.timeline.zoom, weekStartsOn: weekStartsOn)
        let groups = TimelineModel.groups(
            tasks: state.showMemryItems && state.visualTypes.contains(.task)
                ? tasks.filter { state.matches(projects: [$0.projectId], tags: $0.tags) } : [],
            projects: projects,
            events: events,
            window: window,
            today: today,
            settings: state.timeline
        )
        let snapshot = CalendarTimelineSnapshot(window: window, groups: groups)
        timelineEntry = CachedTimeline(key: key, tasks: tasks, projects: projects, snapshot: snapshot)
        return snapshot
    }

    private static func sameStorage<T>(_ lhs: [T], _ rhs: [T]) -> Bool {
        guard lhs.count == rhs.count else { return false }
        if lhs.isEmpty { return true }
        return lhs.withUnsafeBufferPointer(\.baseAddress) == rhs.withUnsafeBufferPointer(\.baseAddress)
    }
}

extension CalendarStore {
    func monthBuckets(in window: CalendarWindow, grid: [String]) -> CalendarMonthBuckets {
        let visibleItems = items(in: window)
        return renderCache.monthBuckets(window: window, grid: grid, visibleItems: visibleItems, state: state)
    }

    func yearBusyDays(in window: CalendarWindow, year: Int) -> CalendarYearBusyDays {
        let visibleItems = items(in: window)
        return renderCache.yearBusyDays(window: window, year: year, visibleItems: visibleItems, state: state)
    }

    func timelineSnapshot() -> CalendarTimelineSnapshot {
        let settings = state.timeline
        let currentAnchor = anchor
        let currentToday = today
        let currentWeekStartsOn = weekStartsOn
        let range = CalendarPeriods.window(.timeline, anchor: currentAnchor, weekStartsOn: currentWeekStartsOn, zoom: settings.zoom)
        let events = items(in: range)
        let taskList = tasks?.ordered ?? []
        let projectList = tasks?.projects ?? []
        return renderCache.timelineSnapshot(
            anchor: currentAnchor,
            today: currentToday,
            weekStartsOn: currentWeekStartsOn,
            state: state,
            range: range,
            events: events,
            tasks: taskList,
            projects: projectList
        )
    }
}
