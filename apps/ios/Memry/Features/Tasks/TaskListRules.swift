import Foundation
import MemryCore

// #4923. The rules the task list lays the core's page answer out with, as
// functions of the view state, the answer and the task table, so the Tasks
// page and the Tasks widget's exporter ask the same question and draw the same
// sections, rows, overdue header, progress and path. The core decides
// membership, order and grouping; these read its answer and apply the
// device-local manual order (`TaskListOrders`) over each section.

/// A section of the list before its rows: the key desktop orders and
/// collapses it by, its header, and its top-level ids in the order the page
/// draws them.
struct TaskListLayoutSection: Equatable {
    let id: String
    let kind: TaskListSection.Kind
    /// `nil` for the flat section, which has no header.
    let title: String?
    /// The title is vault text: a group the core names by user data.
    let titleIsContent: Bool
    let color: String?
    let ids: [String]
    /// The due-date bucket a drop on the header reschedules to.
    let dropBucket: TaskDueBucket?
}

enum TaskListRules {
    /// The core question a view state asks.
    static func query(
        _ view: TasksViewState, now: Date, zone: TimeZone = .current, weekStartsOn: UInt32
    ) -> TaskViewQuery {
        TaskViewQuery(
            tab: view.tab.rawValue,
            projectId: view.projectId,
            filtersJson: view.filters.json,
            sortJson: view.sort.json,
            now: TaskDates.localInstant(now, zone: zone),
            today: today(now, zone: zone),
            weekStartsOn: weekStartsOn
        )
    }

    /// #4924. The project hub's question: every task of the project on All,
    /// in the core's default order, with no page filter.
    static func projectQuery(
        _ projectId: String, now: Date, zone: TimeZone = .current, weekStartsOn: UInt32
    ) -> TaskViewQuery {
        TaskViewQuery(
            tab: TasksTab.all.rawValue,
            projectId: projectId,
            filtersJson: nil,
            sortJson: TaskSortSpec().json,
            now: TaskDates.localInstant(now, zone: zone),
            today: today(now, zone: zone),
            weekStartsOn: weekStartsOn
        )
    }

    /// #6189. Today in `zone` as UTC instants, `[start, end)`, the range the
    /// core reads `completedAt` in. A day with a clock change is 23 or 25
    /// hours long, so only the calendar draws it.
    static func today(_ now: Date, zone: TimeZone) -> TaskDayBounds? {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = zone
        guard let day = calendar.dateInterval(of: .day, for: now) else { return nil }
        let epochMs = { (date: Date) in Int64((date.timeIntervalSince1970 * 1000).rounded()) }
        return TaskDayBounds(startMs: epochMs(day.start), endMs: epochMs(day.end))
    }

    /// #4924. The project hub's top-level rows of `ids`, in order: each task
    /// whose parent is not among them. Their subtasks ride under them.
    static func projectRowIds(_ ids: [String], items: [String: TaskItem]) -> [String] {
        let present = Set(ids.filter { items[$0] != nil })
        return ids.filter { id in
            guard let task = items[id] else { return false }
            return !(task.parentId.map(present.contains) ?? false)
        }
    }

    /// The list's sections for an answer to `query(view…)`: one per core
    /// group, or one flat section when the sort has none, whose leading
    /// overdue rows on Today and Next 7 get their own Overdue section; the
    /// Done section last. Each section's ids follow the manual order.
    static func sections(
        _ result: TaskViewResult,
        view: TasksViewState,
        items: [String: TaskItem],
        today: String,
        orders: TaskListOrders
    ) -> [TaskListLayoutSection] {
        func section(
            _ id: String, _ kind: TaskListSection.Kind, _ title: String?, ids: [String],
            isContent: Bool = false, color: String? = nil, bucket: TaskDueBucket? = nil
        ) -> TaskListLayoutSection {
            TaskListLayoutSection(
                id: id, kind: kind, title: title, titleIsContent: isContent, color: color,
                ids: orders.ordered(ids, section: id), dropBucket: bucket
            )
        }
        let topLevel = rowIds(result.taskIds, tab: view.tab, items: items)
        var sections: [TaskListLayoutSection] = []
        if result.groups.isEmpty {
            let overdue = Array(topLevel.prefix(leadingOverdue(topLevel, tab: view.tab, items: items, today: today)))
            let rest = Array(topLevel.dropFirst(overdue.count))
            if !overdue.isEmpty {
                sections.append(section("overdue", .overdue, TasksCopy.overdueGroup, ids: overdue))
            }
            if !rest.isEmpty {
                // Under an Overdue header the rest of the view gets its own
                // name ("Today 4", artboard 01); alone it needs none.
                sections.append(section("flat", .flat, overdue.isEmpty ? nil : TasksCopy.tabTitle(view.tab), ids: rest))
            }
        } else {
            let visible = Set(topLevel)
            let filled = result.groups.filter { $0.taskIds.contains(where: visible.contains) }
            for group in result.groups {
                // A lone group that is the view itself (Tomorrow's "Tomorrow")
                // gets no header: the title already says it (goal rule 4).
                let restatesView = filled.count == 1 && filled.first?.key == group.key
                    && group.key == view.tab.rawValue
                let title = restatesView ? nil : group.labelKey.map(TasksCopy.groupLabel) ?? group.name ?? group.key
                sections.append(section(
                    group.key, .group, title, ids: group.taskIds.filter(visible.contains),
                    isContent: group.labelKey == nil, color: group.color,
                    bucket: TaskDueBucket(groupKey: group.key, sortField: view.sort.field)
                ))
            }
        }
        let done = rowIds(result.doneIds, tab: view.tab, items: items)
        if !done.isEmpty {
            sections.append(section("done", .done, TasksCopy.completedGroup, ids: done))
        }
        return sections
    }

    /// Today, Tomorrow and Next 7: the core lists each dated task on its own.
    static func isDateWindow(_ tab: TasksTab) -> Bool {
        [.today, .tomorrow, .next7].contains(tab)
    }

    /// The core's ids that get a row of their own: all of them on a date
    /// window, else the top-level ones (their subtasks ride under them).
    static func rowIds(_ ids: [String], tab: TasksTab, items: [String: TaskItem]) -> [String] {
        isDateWindow(tab) ? ids : ids.filter { items[$0]?.parentId == nil }
    }

    /// How many leading rows sit under the Overdue header: on Today and
    /// Next 7 only, the rows whose due label is overdue on `today`.
    static func leadingOverdue(_ ids: [String], tab: TasksTab, items: [String: TaskItem], today: String) -> Int {
        guard tab == .today || tab == .next7 else { return 0 }
        return ids.prefix { id in
            guard let task = items[id], let due = task.dueDate else { return false }
            return TaskDueLabel.make(date: due, time: task.dueTime, today: today, isDone: task.isDone)?.tone == .overdue
        }.count
    }

    /// Open and done rows of an answer, as the list counts them.
    static func rowCounts(
        _ result: TaskViewResult, tab: TasksTab, items: [String: TaskItem]
    ) -> (open: Int, done: Int) {
        (rowIds(result.taskIds, tab: tab, items: items).count, rowIds(result.doneIds, tab: tab, items: items).count)
    }

    /// Today's progress: completed today against everything on Today; nil on
    /// another tab or an empty Today.
    static func todayProgress(
        _ result: TaskViewResult, tab: TasksTab, items: [String: TaskItem]
    ) -> (done: Int, total: Int)? {
        guard tab == .today else { return nil }
        let counts = rowCounts(result, tab: tab, items: items)
        let total = counts.open + counts.done
        return total > 0 ? (counts.done, total) : nil
    }

    /// A subtask's path on a date window, top-down: the project, then its
    /// ancestors, folded to project, "…", direct parent past two ancestors
    /// (desktop `foldTaskPath`). `nil` for a top-level task.
    static func path(_ task: TaskItem, items: [String: TaskItem], projectName: String?) -> [String]? {
        var titles: [String] = []
        var seen: Set<String> = [task.id]
        var parentId = task.parentId
        while let id = parentId, seen.insert(id).inserted {
            titles.insert(items[id]?.title ?? "", at: 0)
            parentId = items[id]?.parentId
        }
        guard !titles.isEmpty else { return nil }
        let project = projectName ?? ""
        return titles.count > 2 ? [project, "…", titles[titles.count - 1]] : [project] + titles
    }

    /// The live subtasks of `parentId`, in the table's order.
    static func subtasks(of parentId: String, in tasks: [TaskItem]) -> [TaskItem] {
        tasks.filter { $0.parentId == parentId && $0.archivedAt == nil }
    }
}

extension TasksViewState {
    /// #4924. Applies a saved filter as the page does: its `config` filters
    /// with the rules beside it (`expressionJson`, docs/protocol §13.7.14),
    /// and its sort when it has one. The page and the Tasks widget's exporter
    /// both apply filters through this.
    mutating func apply(savedFilter filter: SavedFilterItem) {
        let config = SavedFilterConfig.decode(filter.configJson)
        filters = config.filters
        filters.expression = FilterJSON.decode(filter.expressionJson).flatMap {
            $0.object == nil ? nil : TaskFilterNode(json: $0)
        }
        if let sort = config.sort { self.sort = sort }
    }
}
