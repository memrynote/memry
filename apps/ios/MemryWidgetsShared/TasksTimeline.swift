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

/// The Tasks widget's configuration. `list` is a `TaskListKey` raw value; an
/// unset or unknown value is Today (see `QuickActionIntents.swift` for why
/// parameters are strings).
struct TasksConfigurationIntent: WidgetConfigurationIntent {
    static let title: LocalizedStringResource = "Tasks"
    static let description = IntentDescription("Choose the list.")

    @Parameter(title: "List", optionsProvider: TaskListOptions())
    var list: String?

    var listKey: TaskListKey { list.flatMap(TaskListKey.init(rawValue:)) ?? .today }
}

/// The edit sheet's picker: the four lists by raw value, shown by title.
struct TaskListOptions: DynamicOptionsProvider {
    func results() async throws -> ItemCollection<String> {
        ItemCollection {
            ItemSection(items: TaskListKey.allCases.map { key in
                IntentItem(key.rawValue, title: LocalizedStringResource(stringLiteral: key.title))
            })
        }
    }
}

/// What one entry draws: one list on one local day.
struct TasksPage: Equatable {
    let key: TaskListKey
    /// The entry's local day, `YYYY-MM-DD`, which due labels are relative to.
    let today: String
    let list: TasksSnapshot.List
    let tasks: [String: TasksSnapshot.Row]
    let vaultId: String
    /// "Show Content in Widgets": off draws counts only.
    let showContent: Bool

    /// No task in the list, open or done.
    var isEmpty: Bool { list.openCount == 0 && list.doneCount == 0 }

    /// What the list says with no open task left but some done.
    var noOpenTitle: String { key == .today ? TasksCopy.allCaughtUp : key.emptyTitle }

    /// The open rows the file holds, in order.
    var openRows: [(id: String, row: TasksSnapshot.Row)] {
        list.rows.compactMap { id in tasks[id].map { (id, $0) } }
    }
}

struct TasksEntry: TimelineEntry {
    let date: Date
    let key: TaskListKey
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
        _ key: TaskListKey,
        file: SnapshotRead<TasksSnapshot>,
        meta: SnapshotRead<WidgetMeta>,
        now: Date,
        zone: TimeZone = .current
    ) -> Timeline<TasksEntry> {
        let first = entry(key, file: file, meta: meta, at: now, zone: zone)
        // Only a list for today rolls over; the other states wait for the app.
        guard first.state.rollsOver, let days = file.value?.days else {
            return Timeline(entries: [first], policy: .never)
        }
        let later = midnights(after: now, days: days, zone: zone).map {
            entry(key, file: file, meta: meta, at: $0, zone: zone)
        }
        return Timeline(entries: [first] + later, policy: .never)
    }

    /// The entry for `date`: the list of `date`'s local day.
    static func entry(
        _ key: TaskListKey,
        file: SnapshotRead<TasksSnapshot>,
        meta: SnapshotRead<WidgetMeta>,
        at date: Date,
        zone: TimeZone = .current
    ) -> TasksEntry {
        let day = TaskDates.key(date, zone: zone)
        let resolved = WidgetState<TasksSnapshot>.resolve(
            file,
            meta: meta,
            module: .tasks,
            coversToday: { $0.list(key, on: day) != nil },
            // An empty list is content: it draws the page's empty copy and
            // still links into this vault.
            isEmpty: { _ in false }
        )
        let state: WidgetState<TasksPage>
        switch resolved {
        case let .content(file):
            guard let list = file.list(key, on: day) else { return TasksEntry(date: date, key: key, state: .stale) }
            state = .content(TasksPage(
                key: key,
                today: day,
                list: list,
                tasks: file.tasks,
                vaultId: file.vaultId,
                showContent: meta.value?.showContent ?? false
            ))
        case .empty, .noSnapshot: state = .noSnapshot
        case .stale: state = .stale
        case let .moduleOff(module): state = .moduleOff(module)
        }
        return TasksEntry(date: date, key: key, state: state)
    }

    /// The start of each local day after `now` that the file covers, then of
    /// the first one it does not, where the widget turns stale. Each start is
    /// found from noon of `now`'s day, never from the previous start, so a
    /// daylight-saving change that skips midnight (the day starts at 01:00)
    /// moves that day's start alone.
    static func midnights(after now: Date, days: [TasksSnapshot.Day], zone: TimeZone) -> [Date] {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = zone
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
