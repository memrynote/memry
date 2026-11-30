import Foundation
import MemryCore

// #4932. What a widget action does to the vault. The one owner of that
// answer: the action host runs it for each pending action, and a later
// in-app route (#4935) runs the same function. It writes through the same
// core calls the Tasks page makes, so sync, the CRDT clocks and a task line
// in a note see a normal local edit.
//
// The state the action asks for is checked against the vault first, so an
// action applied twice (the app stopped between the write and the removal of
// its file) changes nothing the second time. A task changed since the tap
// keeps that change.

enum WidgetActionReplay {
    /// Why an action was dropped without a write.
    enum Drop: Equatable, Sendable {
        /// The task is gone: deleted on another device, or archived.
        case missing
        /// The task is already in the state the action asks for.
        case alreadyThere
        /// The task changed after the tap: completed again since a reopen
        /// tap, or edited since a complete tap. The later change was made on
        /// purpose, here or on another device, and a widget tap up to a week
        /// old must not undo it.
        case changedSinceTap
        /// The task gained an open subtask after the tap. The app asks what
        /// to do with subtasks and a widget cannot, so nothing is completed;
        /// the next snapshot draws the task open again.
        case openSubtasks
    }

    enum Outcome: Equatable, Sendable {
        case applied(TaskChange)
        case dropped(Drop)
    }

    /// Applies `action` to the vault `tasks` writes. A throw is a core call
    /// that failed: the action stays for the next replay.
    static func replay(_ action: WidgetAction, on tasks: any TasksProtocol) throws -> Outcome {
        guard let task = try tasks.get(id: action.taskId), task.archivedAt == nil else { return .dropped(.missing) }
        switch action.kind {
        case .completeTask:
            guard !task.isDone else { return .dropped(.alreadyThere) }
            if isAfter(task.modifiedAt, action.createdAt) { return .dropped(.changedSinceTap) }
            if try hasOpenSubtasks(task.id, tasks) { return .dropped(.openSubtasks) }
            return try .applied(tasks.complete(id: task.id, localNow: action.localNow).change)
        case .reopenTask:
            guard task.isDone else { return .dropped(.alreadyThere) }
            // Only a completion after the tap counts: the tap reopened the
            // completion the widget drew, and an edit since keeps it done.
            if isAfter(task.completedAt, action.createdAt) { return .dropped(.changedSinceTap) }
            return try .applied(tasks.uncomplete(id: task.id))
        }
    }

    /// Whether the core's stamp (UTC ISO 8601, as `iso(now_ms)` and desktop's
    /// `toISOString()` write it) is later than the tap. A stamp that does not
    /// parse counts as later: dropping a tap loses nothing the vault holds,
    /// and applying it could undo a change.
    private static func isAfter(_ stamp: String?, _ tap: Date) -> Bool {
        guard let stamp else { return false }
        guard let date = (try? Date(stamp, strategy: milliseconds)) ?? (try? Date(stamp, strategy: .iso8601))
        else { return true }
        return date > tap
    }

    private static let milliseconds = Date.ISO8601FormatStyle(includingFractionalSeconds: true)

    private static func hasOpenSubtasks(_ id: String, _ tasks: any TasksProtocol) throws -> Bool {
        guard let entry = try tasks.tree().first(where: { $0.id == id }) else { return false }
        return try entry.childIds.contains { child in
            try tasks.get(id: child).map { !$0.isDone && $0.archivedAt == nil } ?? false
        }
    }
}
