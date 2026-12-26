import AppIntents
import Foundation
import WidgetKit

// #4923. The Tasks and Task Progress widgets' timelines: one entry now, one at
// each following local midnight the snapshot covers, then a stale entry at the
// first midnight it does not. A pure function of the snapshot, the date and
// the time zone, so a test pins all three. The kinds, the intent's type name,
// its `list` parameter and the list keys are stored by iOS for every placed
// widget and never change.

extension WidgetKind {
    static let tasks = "memry.tasks"
    static let taskProgress = "memry.task-progress"
}

/// The Tasks widget's configuration. `list` is a `TaskListSelection` id; an
/// unset or unknown value is Today (see `QuickActionIntents.swift` for why
/// parameters are strings). `showCompleted` (#4924) adds the done rows.
struct TasksConfigurationIntent: WidgetConfigurationIntent {
    static let title: LocalizedStringResource = "Tasks"
    static let description = IntentDescription("Choose the list.")

    @Parameter(title: "List", optionsProvider: TaskListOptions())
    var list: String?

    @Parameter(title: "Show Completed", default: false)
    var showCompleted: Bool

    @Parameter(title: "Checkboxes", default: true)
    var checkboxes: Bool

    var selection: TaskListSelection { TaskListSelection(list) }
}

/// What one entry draws: one list on one local day.
struct TasksPage: Equatable {
    /// The tab whose rules apply: All for a project or a filter.
    let key: TaskListKey
    /// The entry's local day, `YYYY-MM-DD`, which due labels are relative to.
    let today: String
    let list: TasksSnapshot.List
    let tasks: [String: TasksSnapshot.Row]
    let vaultId: String
    /// "Show Content in Widgets": off draws counts only.
    let showContent: Bool
    /// #4924. The project or saved filter listed, nil for a tab.
    var scope: TaskListScope?
    /// #4924. The done rows follow the open ones under "Completed".
    var showCompleted = false
    var checkboxes = false

    /// The header's title: the tab's, or the project's or filter's name.
    var title: String { scope?.title ?? key.title }

    /// No task in the list, open or done.
    var isEmpty: Bool { list.openCount == 0 && list.doneCount == 0 }

    /// What the list says with no open task left but some done.
    var noOpenTitle: String { key == .today ? TasksCopy.allCaughtUp : key.emptyTitle }

    /// The open rows the file holds, in order.
    var openRows: [(id: String, row: TasksSnapshot.Row)] {
        list.rows.compactMap { id in tasks[id].map { (id, $0) } }
    }

    /// The rows the list draws: the open ones, then with `showCompleted` the
    /// done ones.
    var rows: [(id: String, row: TasksSnapshot.Row)] {
        guard showCompleted else { return openRows }
        return openRows + list.done.compactMap { id in tasks[id].map { (id, $0) } }
    }

    /// The section header over row `index` of `rows`, if any: the page's
    /// headers over the open rows, then the page's Completed header over the
    /// first done row.
    func header(before index: Int) -> TasksSnapshot.Header? {
        let open = openRows.count
        if index < open { return list.headers.first { $0.row == index } }
        guard index == open, showCompleted, !list.done.isEmpty else { return nil }
        return TasksSnapshot.Header(row: index, title: TasksCopy.completedGroup, isOverdue: false, isContent: false)
    }
}

/// #4924. The project or saved filter a Tasks widget lists.
struct TaskListScope: Equatable {
    let selection: TaskListSelection
    /// Nil with the content switch off, or once it is gone.
    let name: String?
    let color: String?
    /// No longer in the snapshot: archived, deleted, or never synced here.
    /// The widget keeps its configuration and draws the "no longer
    /// available" state.
    let isGone: Bool
    /// The capped snapshot has no answer; the stored link still names this list.
    var isOmitted = false

    var title: String {
        if let name { return name }
        if case .filter = selection { return TasksWidgetCopy.filterFallback }
        return TasksWidgetCopy.projectFallback
    }

    var goneMessage: String {
        if case .filter = selection { return TasksWidgetCopy.filterGone }
        return TasksWidgetCopy.projectGone
    }
}

struct TasksEntry: TimelineEntry {
    let date: Date
    let list: TaskListSelection
    let state: WidgetState<TasksPage>

    /// Highest with overdue tasks, lower with open ones, zero otherwise.
    var relevance: TimelineEntryRelevance? {
        guard case let .content(page) = state else { return TimelineEntryRelevance(score: 0) }
        if page.list.overdue > 0 { return TimelineEntryRelevance(score: 1) }
        return TimelineEntryRelevance(score: page.list.openCount > 0 ? 0.5 : 0)
    }
}

private extension WidgetState {
    var rollsOver: Bool {
        switch self {
        case .content: true
        case .empty, .noSnapshot, .stale, .moduleOff: false
        }
    }
}

enum TasksTimeline {
    static func timeline(
        _ list: TaskListSelection,
        showCompleted: Bool = false,
        checkboxes: Bool = false,
        file: SnapshotRead<TasksSnapshot>,
        meta: SnapshotRead<WidgetMeta>,
        now: Date,
        zone: TimeZone = .current
    ) -> Timeline<TasksEntry> {
        let first = entry(list, showCompleted: showCompleted, checkboxes: checkboxes, file: file, meta: meta, at: now, zone: zone)
        // Only a list for today rolls over; the other states wait for the app.
        guard first.state.rollsOver, let days = file.value?.days else {
            return Timeline(entries: [first], policy: .never)
        }
        let later = midnights(after: now, days: days, zone: zone).map {
            entry(list, showCompleted: showCompleted, checkboxes: checkboxes, file: file, meta: meta, at: $0, zone: zone)
        }
        return Timeline(entries: [first] + later, policy: .never)
    }

    /// The entry for `date`: the list of `date`'s local day.
    static func entry(
        _ selection: TaskListSelection,
        showCompleted: Bool = false,
        checkboxes: Bool = false,
        file: SnapshotRead<TasksSnapshot>,
        meta: SnapshotRead<WidgetMeta>,
        at date: Date,
        zone: TimeZone = .current
    ) -> TasksEntry {
        let day = TaskDates.key(date, zone: zone)
        let completionDay = selection == .tab(.today)
            ? TaskDates.calendar(in: zone).dateInterval(of: .day, for: date)
            : nil
        let resolved = WidgetState<TasksSnapshot>.resolve(
            file,
            meta: meta,
            module: .tasks,
            coversToday: { $0.covers(day, matchingCompletionDay: completionDay) },
            // An empty list is content: it draws the page's empty copy and
            // still links into this vault.
            isEmpty: { _ in false }
        )
        let state: WidgetState<TasksPage>
        switch resolved {
        case let .content(file):
            let list = file.list(selection, on: day)
            let showContent = meta.value?.showContent == true
            let stale = TasksEntry(date: date, list: selection, state: .stale)
            var scope: TaskListScope?
            switch selection {
            case .tab:
                guard list != nil else { return stale }
            case let .project(id):
                // A file from before #4924 lists no project: wait for the app.
                guard let projects = file.projects else { return stale }
                let omitted = list == nil && file.mayBeOmitted(selection)
                let project = projects.first { $0.id == id }
                scope = TaskListScope(
                    selection: selection, name: showContent ? project?.name : nil,
                    color: project?.color, isGone: list == nil && !omitted, isOmitted: omitted
                )
            case let .filter(id):
                guard let filters = file.filters else { return stale }
                let omitted = list == nil && file.mayBeOmitted(selection)
                scope = TaskListScope(
                    selection: selection, name: showContent ? filters.first { $0.id == id }?.name : nil,
                    color: nil, isGone: list == nil && !omitted, isOmitted: omitted
                )
            }
            state = .content(TasksPage(
                key: selection.key,
                today: day,
                list: list ?? .empty,
                tasks: file.tasks,
                vaultId: file.vaultId,
                showContent: showContent,
                scope: scope,
                showCompleted: showCompleted,
                checkboxes: checkboxes
            ))
        case .empty, .noSnapshot: state = .noSnapshot
        case .stale: state = .stale
        case let .moduleOff(module): state = .moduleOff(module)
        }
        return TasksEntry(date: date, list: selection, state: state)
    }

    /// The start of each local day after `now` that the file covers, then of
    /// the first one it does not, where the widget turns stale. Each start is
    /// found from noon of `now`'s day, never from the previous start, so a
    /// daylight-saving change that skips midnight (the day starts at 01:00)
    /// moves that day's start alone.
    static func midnights(after now: Date, days: [TasksSnapshot.Day], zone: TimeZone) -> [Date] {
        let calendar = TaskDates.calendar(in: zone)
        let covered = Set(days.map(\.date))
        let noon = calendar.startOfDay(for: now).addingTimeInterval(12 * 3600)
        var result: [Date] = []
        for offset in 1 ... days.count + 1 {
            guard let day = calendar.date(byAdding: .day, value: offset, to: noon) else { break }
            let start = calendar.startOfDay(for: day)
            result.append(start)
            if !covered.contains(TaskDates.key(start, zone: zone)) { break }
        }
        return result
    }
}
