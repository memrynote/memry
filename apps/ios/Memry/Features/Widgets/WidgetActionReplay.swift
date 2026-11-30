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
// its file) changes nothing the second time.

enum WidgetActionReplay {
    /// Why an action was dropped without a write.
    enum Drop: Equatable, Sendable {
        /// The task is gone: deleted on another device, or archived.
        case missing
        /// The task is already in the state the action asks for.
        case alreadyThere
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
            if try hasOpenSubtasks(task.id, tasks) { return .dropped(.openSubtasks) }
            return try .applied(tasks.complete(id: task.id, localNow: action.localNow).change)
        case .reopenTask:
            guard task.isDone else { return .dropped(.alreadyThere) }
            return try .applied(tasks.uncomplete(id: task.id))
        }
    }

    private static func hasOpenSubtasks(_ id: String, _ tasks: any TasksProtocol) throws -> Bool {
        guard let entry = try tasks.tree().first(where: { $0.id == id }) else { return false }
        return try entry.childIds.contains { child in
            try tasks.get(id: child).map { !$0.isDone && $0.archivedAt == nil } ?? false
        }
    }
}
