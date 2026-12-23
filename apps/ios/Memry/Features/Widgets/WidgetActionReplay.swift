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
//
// A limit of the stamps: the core merges a task field by field and keeps this
// device's `modifiedAt` while it holds an unsent edit of the task. A complete
// and reopen made on another device after the tap then leaves `modifiedAt`
// older than the tap, and a complete tap applied after that pull completes
// the task again. The window is a widget tap, an unsent local edit of the same
// task, and a remote complete-and-reopen, all before the app opens the vault.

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
    ///
    /// `own` is the stamp the caller's own last replay of the task left
    /// (`stamp(checkedBy:of:)` read after it). That write is not a change
    /// since the tap: a reopen tapped while the complete before it waited for
    /// the core queue is stamped earlier than the completion it reopens.
    static func replay(_ action: WidgetAction, on tasks: any TasksProtocol, own: String? = nil) throws -> Outcome {
        guard let task = try tasks.get(id: action.taskId), task.archivedAt == nil else { return .dropped(.missing) }
        let stamp = stamp(checkedBy: action.kind, of: task)
        let changed = stamp != own && isAfter(stamp, action.createdAt)
        switch action.kind {
        case .completeTask:
            guard !task.isDone else { return .dropped(.alreadyThere) }
            if changed { return .dropped(.changedSinceTap) }
            if try hasOpenSubtasks(task.id, tasks) { return .dropped(.openSubtasks) }
            return try .applied(tasks.complete(id: task.id, localNow: action.localNow).change)
        case .reopenTask:
            guard task.isDone else { return .dropped(.alreadyThere) }
            // Only a completion after the tap counts: the tap reopened the
            // completion the widget drew, and an edit since keeps it done.
            if changed { return .dropped(.changedSinceTap) }
            return try .applied(tasks.uncomplete(id: task.id))
        }
    }

    /// The stamp a tap of `kind` is checked against: a complete tap the
    /// task's last edit, a reopen tap its completion.
    static func stamp(checkedBy kind: WidgetAction.Kind, of task: TaskItem) -> String? {
        switch kind {
        case .completeTask: task.modifiedAt
        case .reopenTask: task.completedAt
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
