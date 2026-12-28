import Foundation
import MemryCore
import SwiftUI

// TP040 / TP050. What the task list draws and the writes it makes, built on
// the core's page answer (`store.result`): which rows, in which sections,
// under which headers. The core decides membership, order and grouping (D5);
// `TaskListRules.sections` (shared with the Tasks widget) and this file only
// lay its answer out the way desktop's
// `virtualized-all-tasks-view.tsx` and `lib/virtual-list-utils.ts` do:
//
// - top-level rows only, each followed by its subtasks two levels deep
//   (`treeRows`, TasksStore+Tree); on a date window (Today, Tomorrow,
//   Next 7) every task the core places is its own row at any depth, with its
//   path under the title (desktop `date-view-context.tsx`), so the count
//   matches the rows;
// - one section per core group, or one `flat` section when the sort has none;
//   on Today and Next 7 a flat list's leading overdue rows get their own
//   Overdue header;
// - the Done section last, collapsed by default (`collapsedGroups`);
// - desktop's device-local manual order (`task-orders`) over each section.

/// One section of the list.
struct TaskListSection: Identifiable, Equatable {
    enum Kind: Equatable { case flat, group, overdue, done }

    /// The section key desktop uses for its order and collapse state.
    let id: String
    let kind: Kind
    /// `nil` for the flat section, which has no header.
    let title: String?
    let color: String?
    /// Top-level tasks in the section, collapsed or not.
    let count: Int
    let isCollapsed: Bool
    /// The due-date bucket a drop on the header reschedules to.
    let dropBucket: TaskDueBucket?
    /// Empty while collapsed.
    let rows: [TaskListRow]
    /// Offsets of every top-level (`depth == 0`) row in `rows`, in order.
    let topRowIndices: [Int]

    init(
        id: String,
        kind: Kind,
        title: String?,
        color: String?,
        count: Int,
        isCollapsed: Bool,
        dropBucket: TaskDueBucket?,
        rows: [TaskListRow]
    ) {
        self.id = id
        self.kind = kind
        self.title = title
        self.color = color
        self.count = count
        self.isCollapsed = isCollapsed
        self.dropBucket = dropBucket
        self.rows = rows

        var tops: [Int] = []
        tops.reserveCapacity(rows.isEmpty ? 0 : max(0, min(count, rows.count)))
        for (offset, row) in rows.enumerated() where row.depth == 0 {
            tops.append(offset)
        }
        self.topRowIndices = tops
    }

    /// O(1) VoiceOver move targets for the `topPlace`-th top-level row in this section.
    func moveTargets(topPlace: Int) -> TaskRowMoveTargets? {
        guard topRowIndices.indices.contains(topPlace) else { return nil }
        let index = topRowIndices[topPlace]
        let up = topPlace > 0 ? topRowIndices[topPlace - 1] : nil
        let down: Int?
        if topPlace + 1 < topRowIndices.count {
            down = topPlace + 2 < topRowIndices.count ? topRowIndices[topPlace + 2] : rows.count
        } else {
            down = nil
        }
        return TaskRowMoveTargets(index: index, upDestination: up, downDestination: down)
    }
}

/// Which empty state the list shows.
enum TaskListEmptyState: Equatable {
    case filtered
    case all
    case project(String)
    case today
    case tomorrow
    case next7
    case archived
}

/// Memoizes `TasksStore.listSections()` across `TaskListBody.body` redraws
/// (scroll-title collapse, selection toggles, toasts) when neither the vault
/// snapshot, view result, view state, day key, nor manual orders changed.
@MainActor
final class TaskListSectionCache {
    struct Key: Equatable {
        let dataVersion: UInt64
        let resultVersion: UInt64
        let state: TasksViewState
        let today: String
        let orderRevision: String?
        let ordersRawData: Data?
    }

    private var lastKey: Key?
    private var lastSections: [TaskListSection] = []

    func get(for key: Key, build: () -> [TaskListSection]) -> [TaskListSection] {
        if lastKey == key { return lastSections }
        let built = build()
        lastKey = key
        lastSections = built
        return built
    }
}

extension TasksStore {
    // MARK: Layout

    /// This vault's manual orders.
    var listOrders: TaskListOrders { TaskListOrders(defaults: defaults, vaultId: vaultId) }

    /// The list's sections for the current page answer (`TaskListRules.sections`),
    /// with rows: subtasks under their parent off a date window, none while
    /// collapsed.
    func listSections(orders: TaskListOrders? = nil) -> [TaskListSection] {
        guard let result else { return [] }
        let orderRevision = scratch[Self.orderRevisionKey]
        let day = today()
        let activeOrders = orders ?? listOrders
        let build: () -> [TaskListSection] = {
            let layout = TaskListRules.sections(
                result, view: self.state, items: self.items, today: day, orders: activeOrders
            )
            return layout.map { section in
                let collapsed = section.title != nil && self.state.collapsedGroups.contains(section.id)
                return TaskListSection(
                    id: section.id,
                    kind: section.kind,
                    title: section.title,
                    color: section.color,
                    count: section.ids.count,
                    isCollapsed: collapsed,
                    dropBucket: section.dropBucket,
                    rows: collapsed ? [] : section.ids.flatMap { id in
                        self.isDateWindow ? [TaskListRow(id: id, depth: 0)] : self.treeRows(id)
                    }
                )
            }
        }
        guard orders == nil else { return build() }
        let cacheKey = TaskListSectionCache.Key(
            dataVersion: dataVersion,
            resultVersion: resultVersion,
            state: state,
            today: day,
            orderRevision: orderRevision,
            ordersRawData: activeOrders.snapshot().rawData
        )
        return listSectionCache.get(for: cacheKey, build: build)
    }

    /// Today, Tomorrow and Next 7: the core lists each dated task on its own.
    var isDateWindow: Bool { TaskListRules.isDateWindow(state.tab) }

    /// The core's ids that get a row of their own (`TaskListRules.rowIds`).
    func listRowIds(_ ids: [String]) -> [String] {
        TaskListRules.rowIds(ids, tab: state.tab, items: items)
    }

    /// A subtask's path on a date window (`TaskListRules.path`).
    func listPath(_ task: TaskItem) -> [String]? {
        TaskListRules.path(task, items: items, projectName: project(task.projectId)?.name)
    }

    /// Bumped when the device-local order changes, so the list redraws.
    static let orderRevisionKey = "list.orderRevision"

    /// The ids selection and the keyboard act on: the core's list.
    var listVisibleIds: [String] { result?.taskIds ?? [] }

    /// Today's progress: completed today against everything on Today.
    var todayProgress: (done: Int, total: Int)? {
        result.flatMap { TaskListRules.todayProgress($0, tab: state.tab, items: items) }
    }

    /// The empty state to show, or `nil` when the list has open rows. A view
    /// whose tasks are all done is empty too (artboard 20); its Completed
    /// section stays under the empty state.
    var listEmptyState: TaskListEmptyState? {
        guard let result, result.taskIds.isEmpty else { return nil }
        if state.filters.isActive, result.totalCount > 0 { return .filtered }
        switch state.tab {
        case .today: return .today
        case .tomorrow: return .tomorrow
        case .next7: return .next7
        case .archived: return .archived
        case .all:
            if let project = project(state.projectId) { return .project(project.name) }
            return .all
        }
    }

    /// Desktop shows kanban on the All tab only; the windows and the archived
    /// scope stay list-only.
    var showsKanban: Bool {
        state.viewMode == .kanban && state.tab == .all
    }

    // MARK: Page state

    /// `handleTabChange`: leaving a tab drops a saved filter it was showing.
    func selectTab(_ tab: TasksTab) async {
        let clearsFilter = activeSavedFilterId != nil
        forgetSavedFilter()
        await update { state in
            state.tab = tab
            if clearsFilter { state.filters = TaskFilterSpec() }
        }
    }

    /// `memry://tasks?tab=`: switches to `tab` and clears any active project
    /// scope or filters (including a saved filter persisted across launches) so
    /// a widget link never stays scoped to a project or stale filter.
    func openTabLink(_ tab: TasksTab) async {
        forgetSavedFilter()
        await update { state in
            state.tab = tab
            state.projectId = nil
            state.filters = TaskFilterSpec()
        }
    }

    func selectProject(_ projectId: String?) async {
        await update { $0.projectId = projectId }
    }

    func applyStarredFilter(_ filter: SavedFilterItem) async {
        await applySavedFilter(filter)
    }

    func clearListFilters() async {
        await updateFilters { $0 = TaskFilterSpec() }
    }

    func setViewMode(_ mode: TasksViewMode) {
        state.viewMode = mode
    }

    /// Opens or closes a group; remembered with the view state.
    func toggleGroup(_ key: String) {
        if state.collapsedGroups.contains(key) {
            state.collapsedGroups.remove(key)
        } else {
            state.collapsedGroups.insert(key)
        }
    }

    // MARK: Drag writes

    /// A List move inside one section: the new order is kept device-locally
    /// and written as positions (no toast, as on desktop).
    func moveRows(
        in section: TaskListSection,
        from source: IndexSet,
        to destination: Int,
        selection: Set<String> = [],
        orders: TaskListOrders? = nil
    ) async {
        let order = TaskReorder.topLevelOrder(
            rows: section.rows, moving: source, destination: destination, selection: selection
        )
        let current = section.rows.filter { $0.depth == 0 }.map(\.id)
        guard order != current else { return }
        (orders ?? listOrders).apply([section.id: order])
        // Redraw from the new order now, not after the write's refresh.
        scratch[Self.orderRevisionKey] = UUID().uuidString
        requestWidgetWrite()
        let positions = TaskReorder.positions(for: order)
        await perform(nil) { try $0.reorder(ids: order, positions: positions) }
    }

    /// `handleSectionDrop`: dropping tasks on a due-date group moves their
    /// date there and keeps each task's time.
    func reschedule(_ ids: [String], to bucket: TaskDueBucket) async {
        let tasks = ids.compactMap { items[$0] }
        guard !tasks.isEmpty else { return }
        var resolved: String?
        if let phrase = bucket.phrase {
            guard let parsed = parseTaskDate(input: phrase, now: localNow()) else {
                Log.core.error("a due bucket did not resolve to a date")
                return
            }
            resolved = parsed.date
        }
        let date = resolved
        let batches = Dictionary(grouping: tasks) { date == nil ? nil : $0.dueTime }
            .map { time, tasks in (time, tasks.map(\.id)) }
        let message = TasksCopy.rescheduled(count: tasks.count, target: bucket.label)
        await perform(message) { core in
            var merged: TaskChange?
            for (time, batch) in batches {
                merged = TasksStore.merge(merged, try core.bulkSetDue(ids: batch, date: date, time: time))
            }
            return TasksStore.merge(merged, nil)
        }
    }

    /// The ids a drag from this row carries: the selected set when the row is
    /// in it, else the row alone.
    func dragIds(for id: String, selection: Set<String>) -> [String] {
        guard selection.contains(id) else { return [id] }
        return listVisibleIds.filter(selection.contains)
    }
}
