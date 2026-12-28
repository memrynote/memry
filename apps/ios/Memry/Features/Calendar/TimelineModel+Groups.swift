import Foundation
import MemryCore

// Spec 007 CL014. `buildTimelineGroups` / `buildEventRows` of
// `timeline-model.ts`.

extension TimelineModel {
    /// `STATUS_ORDER`, `PRIORITY_ORDER` (urgent 4 .. none 0).
    static let statusOrder = ["todo", "in_progress", "done"]
    static let priorityOrder: [Int64] = [4, 3, 2, 1, 0]

    static func statusType(_ task: TaskItem, project: ProjectItem) -> String {
        if let status = project.statuses.first(where: { $0.id == task.statusId }) { return status.statusType }
        return task.completedAt != nil ? "done" : "todo"
    }

    /// `toTaskRow`.
    static func row(_ task: TaskItem, project: ProjectItem, window: Window, today: String) -> TaskRow? {
        let windowStartIndex = CalendarDates.dayIndex(window.start)
        let windowDayCount = CalendarDates.dayIndex(window.end) - windowStartIndex + 1
        let todayInWindow = today >= window.start && today <= window.end
        return makeRow(
            task,
            project: project,
            statusTypes: nil,
            window: window,
            windowStartIndex: windowStartIndex,
            windowDayCount: windowDayCount,
            today: today,
            todayInWindow: todayInWindow
        )
    }

    private static func makeRow(
        _ task: TaskItem,
        project: ProjectItem,
        statusTypes: [String: String]?,
        window: Window,
        windowStartIndex: Int,
        windowDayCount: Int,
        today: String,
        todayInWindow: Bool
    ) -> TaskRow? {
        let shape = shape(start: task.startDate, due: task.dueDate)
        let completed = task.completedAt != nil
        let bounds = bounds(shape)
        let lastDay: String? = switch shape {
        case let .span(_, end): end
        case let .due(date): date
        default: nil
        }
        let overdue = !completed && lastDay.map { $0 < today } == true
        let placement: Placement? = bounds.flatMap { range in
            place(
                first: range.first,
                last: range.last,
                window: window,
                windowStartIndex: windowStartIndex,
                windowDayCount: windowDayCount
            )
        }
        if bounds != nil, placement == nil, !(overdue && todayInWindow) { return nil }
        let resolvedStatus: String
        if completed {
            resolvedStatus = "done"
        } else if let statusId = task.statusId, let map = statusTypes, let mapped = map[statusId] {
            resolvedStatus = mapped
        } else {
            resolvedStatus = statusType(task, project: project)
        }
        return TaskRow(
            task: task, depth: 0, shape: shape, placement: placement, isOverdue: overdue,
            isCompleted: completed, statusType: resolvedStatus,
            projectName: project.name, color: project.color
        )
    }

    private static func place(
        first: String,
        last: String,
        window: Window,
        windowStartIndex: Int,
        windowDayCount: Int
    ) -> Placement? {
        if last < window.start || first > window.end { return nil }
        let clippedStart = first < window.start
        let clippedEnd = last > window.end
        return Placement(
            from: clippedStart ? 0 : CalendarDates.dayIndex(first) - windowStartIndex,
            to: clippedEnd ? windowDayCount - 1 : CalendarDates.dayIndex(last) - windowStartIndex,
            clippedStart: clippedStart,
            clippedEnd: clippedEnd
        )
    }

    static func sortKey(_ row: TaskRow, _ order: TimelineOrderBy) -> String? {
        switch row.shape {
        case .none: nil
        case let .span(start, end): order == .due ? end : start
        case let .due(date), let .start(date): date
        }
    }

    /// `compareRows`. Calls `localizedStandardCompare` only when needed (title
    /// ordering or tie-breaking equal date bounds).
    static func precedes(_ a: TaskRow, _ b: TaskRow, _ order: TimelineOrderBy) -> Bool {
        if order == .title {
            return a.task.title.localizedStandardCompare(b.task.title) == .orderedAscending
        }
        let ka = sortKey(a, order), kb = sortKey(b, order)
        guard let ka, let kb else {
            if (ka == nil) != (kb == nil) { return kb == nil }
            return a.task.title.localizedStandardCompare(b.task.title) == .orderedAscending
        }
        if ka != kb { return ka < kb }
        let ea = bounds(a.shape)?.last ?? "", eb = bounds(b.shape)?.last ?? ""
        if ea != eb { return ea < eb }
        return a.task.title.localizedStandardCompare(b.task.title) == .orderedAscending
    }

    private struct SortableRow {
        let row: TaskRow
        let key: String?
        let lastBound: String
    }

    private static func sortRows(_ rows: inout [TaskRow], _ order: TimelineOrderBy) {
        guard rows.count > 1 else { return }
        if order == .title {
            rows.sort { $0.task.title.localizedStandardCompare($1.task.title) == .orderedAscending }
            return
        }
        var decorated = rows.map { row in
            SortableRow(
                row: row,
                key: sortKey(row, order),
                lastBound: bounds(row.shape)?.last ?? ""
            )
        }
        decorated.sort { a, b in
            guard let ka = a.key, let kb = b.key else {
                if (a.key == nil) != (b.key == nil) { return b.key == nil }
                return a.row.task.title.localizedStandardCompare(b.row.task.title) == .orderedAscending
            }
            if ka != kb { return ka < kb }
            if a.lastBound != b.lastBound { return a.lastBound < b.lastBound }
            return a.row.task.title.localizedStandardCompare(b.row.task.title) == .orderedAscending
        }
        rows = decorated.map(\.row)
    }

    /// `nestRows`: order, then tuck each visible subtask under its parent.
    static func nest(_ rows: [TaskRow], _ order: TimelineOrderBy) -> [TaskRow] {
        guard !rows.isEmpty else { return [] }
        var ids = Set<String>(minimumCapacity: rows.count)
        for row in rows { ids.insert(row.task.id) }
        var children: [String: [TaskRow]] = [:]
        var roots: [TaskRow] = []
        roots.reserveCapacity(rows.count)
        for row in rows {
            if let parent = row.task.parentId, ids.contains(parent) {
                var child = row
                child.depth = 1
                children[parent, default: []].append(child)
            } else {
                roots.append(row)
            }
        }
        sortRows(&roots, order)
        if children.isEmpty { return roots }
        var ordered: [TaskRow] = []
        ordered.reserveCapacity(rows.count)
        for root in roots {
            ordered.append(root)
            if var kids = children[root.task.id] {
                sortRows(&kids, order)
                ordered.append(contentsOf: kids)
            }
        }
        return ordered
    }

    /// `summarize`: the extent of every scheduled row, when over a day.
    static func summary(_ rows: [Row]) -> Placement? {
        var minFrom = Int.max
        var maxTo = Int.min
        var clippedStart = false
        var clippedEnd = false
        var hasPlaced = false
        for row in rows {
            if case let .task(task) = row, case .none = task.shape { continue }
            guard let placement = row.placement else { continue }
            hasPlaced = true
            if placement.from < minFrom { minFrom = placement.from }
            if placement.to > maxTo { maxTo = placement.to }
            if placement.clippedStart { clippedStart = true }
            if placement.clippedEnd { clippedEnd = true }
        }
        guard hasPlaced, maxTo > minFrom else { return nil }
        return Placement(
            from: minFrom,
            to: maxTo,
            clippedStart: clippedStart,
            clippedEnd: clippedEnd
        )
    }

    /// `buildEventRows`: all-day and multi-day events.
    static func eventRows(_ items: [CalendarItem], window: Window, timeZone: TimeZone = .current) -> [EventRow] {
        let windowStartIndex = CalendarDates.dayIndex(window.start)
        let windowDayCount = CalendarDates.dayIndex(window.end) - windowStartIndex + 1
        var rows: [EventRow] = []
        for item in items where item.visualType == "event" || item.visualType == "external_event" {
            let span = CalendarDates.daySpan(item, timeZone: timeZone)
            guard item.isAllDay || span.isMultiDay else { continue }
            guard let placement = place(
                first: span.start,
                last: span.end,
                window: window,
                windowStartIndex: windowStartIndex,
                windowDayCount: windowDayCount
            ) else { continue }
            rows.append(EventRow(item: item, start: span.start, end: span.end, placement: placement))
        }
        rows.sort {
            $0.start != $1.start
                ? $0.start < $1.start
                : $0.item.title.localizedStandardCompare($1.item.title) == .orderedAscending
        }
        return rows
    }

    /// `buildTimelineGroups`.
    static func groups(
        tasks: [TaskItem],
        projects: [ProjectItem],
        events: [CalendarItem],
        window: Window,
        today: String,
        settings: TimelineSettings
    ) -> [Group] {
        var projectById: [String: ProjectItem] = [:]
        projectById.reserveCapacity(projects.count)
        var statusesByProject: [String: [String: String]] = [:]
        statusesByProject.reserveCapacity(projects.count)
        for project in projects where projectById[project.id] == nil {
            projectById[project.id] = project
            if !project.statuses.isEmpty {
                var statusMap: [String: String] = [:]
                statusMap.reserveCapacity(project.statuses.count)
                for status in project.statuses where statusMap[status.id] == nil {
                    statusMap[status.id] = status.statusType
                }
                statusesByProject[project.id] = statusMap
            }
        }

        let windowStartIndex = CalendarDates.dayIndex(window.start)
        let windowDayCount = CalendarDates.dayIndex(window.end) - windowStartIndex + 1
        let todayInWindow = today >= window.start && today <= window.end

        var rows: [TaskRow] = []
        rows.reserveCapacity(tasks.count)
        for task in tasks {
            if task.archivedAt != nil { continue }
            if task.completedAt != nil, !settings.showCompleted { continue }
            if task.parentId != nil, !settings.showSubtasks { continue }
            guard let project = projectById[task.projectId], project.archivedAt == nil else { continue }
            guard let row = makeRow(
                task,
                project: project,
                statusTypes: statusesByProject[project.id],
                window: window,
                windowStartIndex: windowStartIndex,
                windowDayCount: windowDayCount,
                today: today,
                todayInWindow: todayInWindow
            ) else { continue }
            if case .none = row.shape, !settings.showUndated || row.isCompleted { continue }
            rows.append(row)
        }

        var groups: [Group] = []
        if settings.showEvents {
            let eventRows = eventRows(events, window: window)
            if !eventRows.isEmpty {
                groups.append(Group(id: "events", heading: .events, color: nil, rows: eventRows.map(Row.event), summary: nil))
            }
        }
        func push(_ id: String, _ heading: Heading, _ color: String?, _ members: [TaskRow]) {
            guard !members.isEmpty else { return }
            let ordered = nest(members, settings.orderBy).map(Row.task)
            groups.append(Group(id: id, heading: heading, color: color, rows: ordered, summary: summary(ordered)))
        }
        switch settings.groupBy {
        case .project:
            let byProject = Dictionary(grouping: rows, by: \.task.projectId)
            for project in projects where project.archivedAt == nil {
                guard let members = byProject[project.id] else { continue }
                push("project:\(project.id)", .project(id: project.id, name: project.name), project.color, members)
            }
        case .status:
            let byStatus = Dictionary(grouping: rows, by: \.statusType)
            for status in statusOrder {
                guard let members = byStatus[status] else { continue }
                push("status:\(status)", .status(status), nil, members)
            }
        case .priority:
            let byPriority = Dictionary(grouping: rows, by: \.task.priority)
            for priority in priorityOrder {
                guard let members = byPriority[priority] else { continue }
                push("priority:\(priority)", .priority(priority), nil, members)
            }
        case .none:
            push("all", .all, nil, rows)
        }
        return groups
    }
}
