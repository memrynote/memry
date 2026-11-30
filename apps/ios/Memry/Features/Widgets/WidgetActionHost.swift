import Foundation
import MemryCore

// #4932. Applies the open vault's widget outbox: one host per opened vault,
// made beside the snapshot writer. It runs when the vault opens and before
// every snapshot write (the writer's `prepare`, so a file written from the
// vault never undoes an action the widget already draws), when the scene
// becomes active, and when `ToggleTaskIntent.perform()` runs in the app.

@MainActor
final class WidgetActionHost {
    /// The open vault's host. Nil until a vault opens.
    static weak var current: WidgetActionHost?

    /// Posted after a run changed the vault; the object is the vault id. The
    /// vault's `TasksStore` refreshes and schedules a sync pass.
    static let applied = Notification.Name("WidgetActionHost.applied")

    /// An action older than this is dropped: the user has long seen the
    /// widget redraw from the vault.
    static let maxAge: TimeInterval = 7 * 24 * 3600

    let vaultId: String
    private let tasks: any TasksProtocol
    private let outbox: WidgetOutbox
    private let executor: CoreExecutor
    private let now: @Sendable () -> Date

    private var run: Task<Int, Never>?
    private var requested = false
    /// Actions applied whose file could not be removed: never applied again
    /// by this process.
    private var applied: Set<String> = []

    init(
        vaultId: String,
        tasks: any TasksProtocol,
        outbox: WidgetOutbox = WidgetOutbox(),
        executor: CoreExecutor = .shared,
        now: @escaping @Sendable () -> Date = { Date() }
    ) {
        self.vaultId = vaultId
        self.tasks = tasks
        self.outbox = outbox
        self.executor = executor
        self.now = now
    }

    /// The intent's hook: applies the outbox and, when the vault changed,
    /// rewrites the snapshot.
    static func applyPending() async {
        guard let host = current, await host.drain() > 0 else { return }
        WidgetSnapshotWriter.current?.request()
    }

    /// Applies every pending action of this vault, oldest first, and returns
    /// how many wrote to the vault. Calls made while a run is going share it
    /// and one further run.
    @discardableResult
    func drain() async -> Int {
        requested = true
        if let run { return await run.value }
        let task = Task {
            var total = 0
            while requested {
                requested = false
                total += await runOnce()
            }
            run = nil
            return total
        }
        run = task
        return await task.value
    }

    private func runOnce() async -> Int {
        var changed = 0
        // A task whose action failed keeps its later actions too, so check,
        // uncheck, check never lands out of order.
        var held: Set<String> = []
        for action in outbox.pending() where action.vaultId == vaultId {
            if applied.contains(action.id) {
                remove(action)
                continue
            }
            if now().timeIntervalSince(action.createdAt) > Self.maxAge {
                Log.storage.error("a widget action expired unapplied")
                remove(action)
                continue
            }
            guard !held.contains(action.taskId) else { continue }
            let tasks = tasks
            do {
                switch try await executor.run({ try WidgetActionReplay.replay(action, on: tasks) }) {
                case let .applied(change):
                    TasksTelemetry.track(change)
                    changed += 1
                case .dropped(.openSubtasks):
                    Log.storage.info("a widget completion was dropped: the task has open subtasks")
                case .dropped:
                    break
                }
            } catch {
                Log.storage.error("a widget action was not applied", .code(ErrorMapping.userFacing(error).code))
                held.insert(action.taskId)
                continue
            }
            if !remove(action) { applied.insert(action.id) }
        }
        if changed > 0 { NotificationCenter.default.post(name: Self.applied, object: vaultId) }
        return changed
    }

    @discardableResult
    private func remove(_ action: WidgetAction) -> Bool {
        do {
            try outbox.remove(action.id)
            return true
        } catch {
            Log.storage.fault("an applied widget action stayed", .code(ErrorMapping.userFacing(error).code))
            return false
        }
    }
}
