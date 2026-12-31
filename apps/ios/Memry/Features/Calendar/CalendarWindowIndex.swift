import Foundation
import MemryCore

// Pre-bucketed view indices for Month, Year, and Timeline so SwiftUI body
// re-evaluations (day taps, selection changes, header summary + body) hit O(1)
// lookups instead of re-filtering and re-scanning all window items.

struct CalendarFilterKey: Codable, Equatable, Hashable, Sendable {
    let projects: [String]
    let tags: [String]
    let showMemryItems: Bool
    let showImportedCalendars: Bool
    let importedSourceIds: [String]?
    let visualTypes: [CalendarVisualType]

    init(_ state: CalendarViewState) {
        projects = state.projects.sorted()
        tags = state.tags.sorted()
        showMemryItems = state.showMemryItems
        showImportedCalendars = state.showImportedCalendars
        importedSourceIds = state.importedSourceIds?.sorted()
        visualTypes = state.visualTypes.sorted { $0.rawValue < $1.rawValue }
    }
}

/// Pre-bucketed month view index over one visible month grid.
struct CalendarMonthBuckets {
    let items: [CalendarItem]
    let multiDaySpans: [CalendarItem]
    let weekBars: [[CalendarLayout.SpanBar<CalendarItem>]]
    private let byDay: [Int: [CalendarItem]]
    private let multiDayIds: Set<String>
    private let spansById: [String: CalendarDaySpan]

    init(items: [CalendarItem], grid: [String], timeZone: TimeZone = .current) {
        self.items = items
        guard let gridFirst = grid.first, let gridLast = grid.last else {
            self.multiDaySpans = []
            self.weekBars = []
            self.byDay = [:]
            self.multiDayIds = []
            self.spansById = [:]
            return
        }
        let gridStart = CalendarDates.dayIndex(gridFirst)
        let gridEnd = CalendarDates.dayIndex(gridLast)

        var byDay: [Int: [CalendarItem]] = [:]
        byDay.reserveCapacity(grid.count)
        var multiDaySpans: [CalendarItem] = []
        var multiDayIds = Set<String>()
        var spansById: [String: CalendarDaySpan] = [:]
        spansById.reserveCapacity(items.count)

        for item in items {
            let span = CalendarDates.daySpan(item, timeZone: timeZone)
            if span.endIndex < gridStart || span.startIndex > gridEnd { continue }
            spansById[item.projectionId] = span
            if span.isMultiDay {
                multiDaySpans.append(item)
                multiDayIds.insert(item.projectionId)
            }
            let lo = max(span.startIndex, gridStart)
            let hi = min(span.endIndex, gridEnd)
            for idx in lo ... hi {
                byDay[idx, default: []].append(item)
            }
        }

        let weekCount = grid.count / 7
        var weekBars: [[CalendarLayout.SpanBar<CalendarItem>]] = []
        weekBars.reserveCapacity(weekCount)
        for row in 0 ..< weekCount {
            let week = Array(grid[row * 7 ..< row * 7 + 7])
            let bars = CalendarLayout.spanRows(
                multiDaySpans,
                week: week,
                key: \.projectionId,
                first: { spansById[$0.projectionId]?.start ?? CalendarDates.spanStart($0) },
                last: { spansById[$0.projectionId]?.end ?? CalendarDates.spanEnd($0) }
            )
            weekBars.append(bars)
        }

        self.multiDaySpans = multiDaySpans
        self.weekBars = weekBars
        self.byDay = byDay
        self.multiDayIds = multiDayIds
        self.spansById = spansById
    }

    func items(on day: String) -> [CalendarItem] {
        byDay[CalendarDates.dayIndex(day)] ?? []
    }

    func isMultiDay(_ item: CalendarItem) -> Bool {
        multiDayIds.contains(item.projectionId)
    }

    /// Items for one regular-width cell excluding multi-day spans (which draw
    /// across the week in span lanes), sorted all-day first then by `startAt`.
    func ownItems(on day: String) -> [CalendarItem] {
        items(on: day)
            .filter { !multiDayIds.contains($0.projectionId) }
            .sorted { ($0.isAllDay ? 0 : 1, $0.startAt) < ($1.isAllDay ? 0 : 1, $1.startAt) }
    }
}

/// Compact O(1) busy-day lookup over a single calendar year.
struct CalendarYearBusyDays: Equatable {
    let yearStartIndex: Int
    private let flags: [Bool]

    init(items: [CalendarItem], year: Int, timeZone: TimeZone = .current) {
        let start = CalendarDates.dayIndex(year: year, month: 1, day: 1)
        let count = CalendarDates.isLeapYear(year) ? 366 : 365
        let end = start + count - 1
        var flags = [Bool](repeating: false, count: count)

        for item in items {
            let span = CalendarDates.daySpan(item, timeZone: timeZone)
            let spanEnd = span.startIndex + span.days - 1
            if spanEnd < start || span.startIndex > end { continue }
            let lo = max(span.startIndex, start)
            let hi = min(spanEnd, end)
            for idx in lo ... hi {
                flags[idx - start] = true
            }
        }

        self.yearStartIndex = start
        self.flags = flags
    }

    @inline(__always)
    func contains(dayIndex: Int) -> Bool {
        let offset = dayIndex - yearStartIndex
        guard offset >= 0, offset < flags.count else { return false }
        return flags[offset]
    }

    @inline(__always)
    func contains(_ day: String) -> Bool {
        contains(dayIndex: CalendarDates.dayIndex(day))
    }
}

enum CalendarTimelineDisplayRow: Identifiable {
    case header(TimelineModel.Group)
    case item(TimelineModel.Row)

    var id: String {
        switch self {
        case let .header(group): "header:\(group.id)"
        case let .item(row): row.id
        }
    }
}

struct CalendarTimelineSnapshot {
    let window: TimelineModel.Window
    let groups: [TimelineModel.Group]
    let displayRows: [CalendarTimelineDisplayRow]
    let taskCount: Int
    let eventCount: Int

    init(window: TimelineModel.Window, groups: [TimelineModel.Group]) {
        self.window = window
        self.groups = groups
        var displayRows: [CalendarTimelineDisplayRow] = []
        let totalItems = groups.reduce(0) { $0 + $1.rows.count }
        displayRows.reserveCapacity(groups.count + totalItems)
        var tasks = 0
        var events = 0
        for group in groups {
            displayRows.append(.header(group))
            for row in group.rows {
                displayRows.append(.item(row))
                if case .task = row { tasks += 1 } else { events += 1 }
            }
        }
        self.displayRows = displayRows
        self.taskCount = tasks
        self.eventCount = events
    }
}
