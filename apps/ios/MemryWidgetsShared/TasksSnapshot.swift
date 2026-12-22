import Foundation

// #4923. `tasks.json`: the Tasks widget's lists, written by the app from the
// core's Tasks-page answer (`Tasks.view`) with the page's own list rules. The
// widget never filters, sorts or counts tasks: it draws these lists. #4924
// adds a list per live project and per saved filter.
//
// A shipped format (see `WidgetSnapshotStore`): fields are added
// optional-with-default; any other change bumps `schema`.

/// A list a Tasks widget shows. The raw values are the `list` parameter's
/// stored values and the Tasks page's tab names: they never change.
enum TaskListKey: String, CaseIterable, Sendable {
    case today, tomorrow, next7, all

    /// The page's tab title.
    var title: String {
        switch self {
        case .today: TasksCopy.tabToday
        case .tomorrow: TasksCopy.tabTomorrow
        case .next7: TasksCopy.tabNext7
        case .all: TasksCopy.tabAll
        }
    }

    /// Whether the list depends on the day (`TasksSnapshot.days`), or not
    /// (`TasksSnapshot.lists`).
    var isDaily: Bool { self != .all }

    /// What the page says when the list holds no task.
    var emptyTitle: String {
        switch self {
        case .today: TasksCopy.todayEmptyTitle
        case .tomorrow: TasksCopy.tomorrowEmptyTitle
        case .next7: TasksCopy.next7EmptyTitle
        case .all: TasksCopy.allEmptyTitle
        }
    }

    var link: AppLink.TasksTabName {
        switch self {
        case .today: .today
        case .tomorrow: .tomorrow
        case .next7: .next7
        case .all: .all
        }
    }
}

struct TasksSnapshot: WidgetSnapshotFile, Equatable {
    static let fileName = "tasks.json"
    static let supportedSchema = 1
    /// Most rows a list carries: the extra large widget's two columns.
    static let rowLimit = 12
    /// Days the file covers, starting with the day it was written.
    static let dayCount = 7
    static let projectLimit = 32
    static let filterLimit = 12
    static let byteLimit: Int? = 8 * 1024 * 1024

    /// A section header the page draws over an open row.
    struct Header: Codable, Equatable, Sendable {
        /// The index in `rows` the header sits over.
        var row: Int
        var title: String
        /// The Overdue header, drawn in the overdue tone.
        var isOverdue: Bool
        /// The title is vault text (a project, status, folder or note name).
        /// Absent with the content switch off.
        var isContent: Bool
    }

    /// One list as the page shows it.
    struct List: Codable, Equatable, Sendable {
        /// Open task ids in the page's order, at most `rowLimit`.
        var rows: [String]
        /// How many leading `rows` sit under the Overdue header.
        var overdue: Int
        /// The page's section headers over `rows`, top to bottom.
        var headers: [Header] = []
        var openCount: Int
        /// Done task ids, at most `rowLimit - rows.count`: a widget draws the
        /// done rows after the open ones and never more than `rowLimit` in all.
        var done: [String]
        var doneCount: Int
        /// Open and done rows, as Today's progress counts them.
        var total: Int

        static let empty = List(rows: [], overdue: 0, openCount: 0, done: [], doneCount: 0, total: 0)
    }

    /// The lists of one local day.
    struct Day: Codable, Equatable, Sendable {
        /// `YYYY-MM-DD`.
        var date: String
        /// Keyed by `TaskListKey` raw value (`today`, `tomorrow`, `next7`) and
        /// `filter:<id>`.
        var lists: [String: List]
        /// The UTC interval that Today's Done rows were counted in.
        /// Older files have UTC-based counts and no interval.
        var completionDay: CompletionDay?
    }

    struct CompletionDay: Codable, Equatable, Sendable {
        let start: Date
        let end: Date

        init(_ interval: DateInterval) {
            start = interval.start
            end = interval.end
        }
    }

    /// One task a list refers to.
    struct Row: Codable, Equatable, Sendable {
        /// Absent with "Show Content in Widgets" off.
        var title: String?
        /// 0 none .. 4 urgent.
        var priority: Int
        var dueDate: String?
        var dueTime: String?
        var isDone: Bool
        var isRepeating: Bool
        var hasOpenSubtasks: Bool
        var projectId: String
        var projectColor: String?
        /// A subtask's path, top-down. Absent with the content switch off.
        var path: [String]?
    }

    /// #4924. A live project a widget can list.
    struct Project: Codable, Equatable, Sendable {
        var id: String
        /// Absent with the content switch off.
        var name: String?
        var color: String?
    }

    /// #4924. A saved filter a widget can list.
    struct Filter: Codable, Equatable, Sendable {
        var id: String
        /// Absent with the content switch off.
        var name: String?
    }

    var schema = TasksSnapshot.supportedSchema
    var vaultId: String
    var writtenAt: Date
    /// Seven days from the day of the write. Each day also holds one list per
    /// saved filter, keyed `filter:<id>`, because a filter can depend on the
    /// day. Empty with Tasks turned off.
    var days: [Day]
    /// Day-independent lists: `all`, and one per live project keyed
    /// `project:<id>`. Empty with Tasks turned off.
    var lists: [String: List]
    /// Keyed by task id.
    var tasks: [String: Row]
    /// #4924. Live projects in the app's order. Absent in a file written
    /// before projects were listed.
    var projects: [Project]?
    /// #4924. Saved filters in the app's order; absent like `projects`.
    var filters: [Filter]?
    /// Absent in older files, whose catalogs were complete.
    var projectsArePartial: Bool?
    var filtersArePartial: Bool?
    /// Installed selections confirmed to be archived in this vault. When
    /// present, even empty, other absent choices may belong to another vault.
    var missingInstalledLists: [String]?

    func mayBeOmitted(_ selection: TaskListSelection) -> Bool {
        switch selection {
        case .tab: return false
        case .project: return missingInstalledLists.map { !$0.contains(selection.id) } ?? (projectsArePartial == true)
        case .filter: return missingInstalledLists.map { !$0.contains(selection.id) } ?? (filtersArePartial == true)
        }
    }

    /// The list `key` on the local day `date`, or nil when the file does not
    /// cover that day.
    func list(_ key: TaskListKey, on date: String) -> List? {
        list(.tab(key), on: date)
    }

    /// The list `selection` names on the local day `date`, or nil when the
    /// file does not cover that day or holds no such list.
    func list(_ selection: TaskListSelection, on date: String) -> List? {
        guard let day = days.first(where: { $0.date == date }) else { return nil }
        switch selection {
        case let .tab(key): return key.isDaily ? day.lists[key.rawValue] : lists[key.rawValue]
        case .project: return lists[selection.id]
        case .filter: return day.lists[selection.id]
        }
    }

    func covers(_ date: String, matchingCompletionDay interval: DateInterval?) -> Bool {
        guard let day = days.first(where: { $0.date == date }) else { return false }
        if let interval, let saved = day.completionDay { return CompletionDay(interval) == saved }
        return true
    }
}
