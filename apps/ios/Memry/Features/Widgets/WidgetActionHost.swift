import Foundation
import MemryCore

// #4932. Applies the open vault's widget outbox: one host per opened vault,
// made beside the snapshot writer. It applies nothing until `open()` has run
// the vault's first sync pass, so a tap is checked against what other devices
// changed since. Then it runs before every snapshot write (the writer's
// `prepare`, so a file written from the vault never undoes an action the
// widget already draws), when the scene becomes active, and when
// `ToggleTaskIntent.perform()` runs in the app. It owns the sync pass that
// sends what it applied, so it works with no Tasks screen built. A background
// launch (#4935) can hold two hosts of one vault, the shell's and the widget
// action's headless one: they drain one at a time and share what they wrote.

@MainActor
final class WidgetActionHost {
    /// The open vault's host. Nil until a vault opens.
    static weak var current: WidgetActionHost?

    /// Posted after a run changed the vault; the object is the vault id. The
    /// vault's `TasksStore` re-reads.
    static let applied = Notification.Name("WidgetActionHost.applied")

    /// What one drain did: actions written to the vault, and action files
    /// removed (applied, dropped, superseded or expired). Any removal changes
    /// what the next snapshot draws.
    struct Drained: Equatable {
        var applied = 0
        var removed = 0
    }

    /// What every host of one vault over one outbox shares in this process.
    @MainActor
    private final class Queue {
        var run: Task<Drained, Never>?
        var requested = false
        /// Actions settled whose file could not be removed: never applied
        /// again by this process.
        var settled: Set<String> = []
        /// Per task, the stamp the last replay left, which the next tap of
        /// the other kind is checked against (`WidgetActionReplay.stamp`). A
        /// tap made while that replay waited for the core queue is older than
        /// its write and must not read it as a change since the tap.
        var own: [String: String] = [:]
    }

    /// Lives while a host of its vault and outbox does.
    private static let queues = NSMapTable<NSString, Queue>.strongToWeakObjects()

    let vaultId: String
    /// Asks the snapshot writer for a write; set by the vault's scope.
    var requestWrite: (@MainActor () -> Void)?
    /// The pass that sends what the last drain applied, for tests to await.
    private(set) var pushing: Task<Void, Never>?

    private let tasks: any TasksProtocol
    private let filler: (any VaultFilling)?
    private let outbox: WidgetOutbox
    private let executor: CoreExecutor
    private let hold: ExchangeHold
    private let now: @Sendable () -> Date
    private let queue: Queue

    private var opening = false
    private var pulled = false
    private var pulledWaiters: [CheckedContinuation<Void, Never>] = []

    init(
        vaultId: String,
        tasks: any TasksProtocol,
        filler: (any VaultFilling)? = nil,
        outbox: WidgetOutbox = WidgetOutbox(),
        executor: CoreExecutor = .shared,
        hold: ExchangeHold = .none,
        now: @escaping @Sendable () -> Date = { Date() }
    ) {
        self.vaultId = vaultId
        self.tasks = tasks
        self.filler = filler
        self.outbox = outbox
        self.executor = executor
        self.hold = hold
        self.now = now
        let key = "\(outbox.folder?.path ?? "")|\(vaultId)" as NSString
        if let shared = Self.queues.object(forKey: key) {
            queue = shared
        } else {
            queue = Queue()
            Self.queues.setObject(queue, forKey: key)
        }
    }

    /// The vault opened and its first sync is not running: one sync pass,
    /// then the outbox. A pass that fails (offline) still lets the outbox
    /// apply against what this device has. With no action of this vault
    /// pending there is nothing to check and no pass. Runs once per host. A
    /// caller cancelled during the pass (a widget action past its deadline,
    /// #4935) applies nothing: the actions wait for the next open.
    ///
    /// - Parameter passed: a sync pass of this vault just ran (a background
    ///   refresh wake, #4936); it stands for the open's pass.
    @discardableResult
    func open(passed: Bool = false) async -> Drained {
        guard !opening else { return Drained() }
        opening = true
        if !passed, let filler, outbox.pending(now: now()).contains(where: { $0.vaultId == vaultId }) {
            do {
                _ = try await filler.syncNow()
            } catch {
                Log.sync.error("the pass before the widget outbox failed", .code(ErrorMapping.userFacing(error).code))
            }
        }
        pulled = true
        let waiters = pulledWaiters
        pulledWaiters = []
        waiters.forEach { $0.resume() }
        guard !Task.isCancelled else { return Drained() }
        return await apply()
    }

    /// The intent's call (#4935): applies once the open's pass is done, so a
    /// tap made while the vault opens is applied in this run. Before `open()`
    /// starts (the vault's first sync) it applies nothing; that open will.
    @discardableResult
    func applyWhenOpen() async -> Drained {
        if opening, !pulled {
            await withCheckedContinuation { pulledWaiters.append($0) }
        }
        return await apply()
    }

    /// Drains, and asks for a snapshot write when a file went.
    @discardableResult
    func apply() async -> Drained {
        let drained = await drain()
        if drained.removed > 0 { requestWrite?() }
        return drained
    }

    /// Applies every pending action of this vault, and nothing before
    /// `open()` pulled. Calls made while a run is going share it and one
    /// further run.
    @discardableResult
    func drain() async -> Drained {
        guard pulled else { return Drained() }
        let queue = queue
        queue.requested = true
        if let run = queue.run { return await run.value }
        let task = Task {
            var total = Drained()
            while queue.requested {
                queue.requested = false
                let once = await runOnce()
                total.applied += once.applied
                total.removed += once.removed
            }
            queue.run = nil
            return total
        }
        queue.run = task
        return await task.value
    }

    /// A task's pending actions collapse to its last tap, the state the
    /// widget drew last; the earlier ones are superseded. A failed core call
    /// keeps every action of its task for the next run.
    private func runOnce() async -> Drained {
        var drained = Drained()
        var live: [WidgetAction] = []
        for action in outbox.pending(now: now()) where action.vaultId == vaultId {
            if queue.settled.contains(action.id) {
                drained.removed += remove([action])
            } else if now().timeIntervalSince(action.createdAt) > WidgetOutbox.maxAge {
                Log.storage.error("a widget action expired unapplied")
                drained.removed += remove([action])
            } else {
                live.append(action)
            }
        }
        let last = Dictionary(live.map { ($0.taskId, $0.id) }, uniquingKeysWith: { _, later in later })
        for action in live where last[action.taskId] == action.id {
            let (tasks, own) = (tasks, queue.own[action.taskId])
            do {
                let (outcome, stamp) = try await executor.run {
                    let outcome = try WidgetActionReplay.replay(action, on: tasks, own: own)
                    guard case .applied = outcome else { return (outcome, own) }
                    let other: WidgetAction.Kind = action.kind == .completeTask ? .reopenTask : .completeTask
                    return try (outcome, tasks.get(id: action.taskId).flatMap {
                        WidgetActionReplay.stamp(checkedBy: other, of: $0)
                    })
                }
                queue.own[action.taskId] = stamp
                if case let .applied(change) = outcome {
                    TasksTelemetry.track(change)
                    drained.applied += 1
                } else if case let .dropped(reason) = outcome {
                    Self.logDrop(reason)
                }
            } catch {
                Log.storage.error("a widget action was not applied", .code(ErrorMapping.userFacing(error).code))
                continue
            }
            drained.removed += remove(live.filter { $0.taskId == action.taskId })
        }
        if drained.applied > 0 {
            NotificationCenter.default.post(name: Self.applied, object: vaultId)
            push()
        }
        return drained
    }

    /// Sends the applied writes now rather than at the next pass. The core
    /// runs one pass per vault at a time, so these queue behind any other.
    /// The hold keeps a backgrounded app running until the pass ends.
    private func push() {
        guard let filler else { return }
        let previous = pushing
        let end = hold.begin()
        Log.sync.info("a sync pass started for widget actions")
        pushing = Task {
            await previous?.value
            do {
                _ = try await filler.syncNow()
            } catch {
                Log.sync.error("the pass after a widget action failed", .code(ErrorMapping.userFacing(error).code))
            }
            end()
        }
    }

    private static func logDrop(_ reason: WidgetActionReplay.Drop) {
        switch reason {
        case .missing: Log.storage.info("a widget action was dropped: the task is gone")
        case .alreadyThere: Log.storage.info("a widget action was dropped: the task is already in that state")
        case .changedSinceTap: Log.storage.info("a widget action was dropped: the task changed since the tap")
        case .openSubtasks: Log.storage.info("a widget completion was dropped: the task has open subtasks")
        }
    }

    /// Removes the actions' files; returns how many went.
    private func remove(_ actions: [WidgetAction]) -> Int {
        var removed = 0
        for action in actions {
            do {
                try outbox.remove(action.id)
                removed += 1
            } catch {
                queue.settled.insert(action.id)
                Log.storage.fault("a settled widget action stayed", .code(ErrorMapping.userFacing(error).code))
            }
        }
        return removed
    }
}
