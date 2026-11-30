import Foundation
import MemryCore
import Testing

@testable import Memry

// #4932. Replaying widget actions on a real vault through the real core: the
// write is the Tasks page's own, an action applied twice completes once, a
// task gone or changed since the tap gets a defined answer, and the host
// applies each task's last tap after the vault's first pull, for the open
// vault only, keeping what failed and sending what it wrote.

private let localNow = "2026-01-14T09:00:00"

private func action(
    _ kind: WidgetAction.Kind,
    _ taskId: String,
    vaultId: String = "vault-test",
    at seconds: TimeInterval = 0,
    localNow: String = localNow
) -> WidgetAction {
    WidgetAction(
        vaultId: vaultId, createdAt: tapClock().addingTimeInterval(seconds), kind: kind,
        taskId: taskId, localNow: localNow
    )
}

/// Now, in whole milliseconds as an outbox file keeps it. The core stamps
/// `modifiedAt` and `completedAt` from the system clock, so taps are real time.
private func tapClock() -> Date {
    Date(timeIntervalSince1970: (Date().timeIntervalSince1970 * 1000).rounded(.down) / 1000)
}

private let daily = RepeatRule(
    frequency: "daily", interval: 1, daysOfWeek: nil, monthlyType: nil, dayOfMonth: nil, weekOfMonth: nil,
    dayOfWeekForMonth: nil, endType: "never", endDate: nil, endCount: nil, completedCount: 0, createdAt: nil
)

/// A sync pass that runs `pull` (what other devices changed) and counts.
private final class ScriptedPasses: VaultFilling, @unchecked Sendable {
    private(set) var passes = 0
    private let pull: () throws -> Void

    init(pull: @escaping () throws -> Void = {}) {
        self.pull = pull
    }

    func syncNow() async throws -> SyncPassSummary {
        passes += 1
        try pull()
        return SyncPassSummary(pulled: 0, deleted: 0, bodies: 0, pushed: 0, rejected: 0, pending: 0)
    }

    func isFirstSyncComplete() async throws -> Bool { true }
    func firstSync(
        progress: @escaping @MainActor @Sendable (SyncProgress) -> Void
    ) async throws -> FirstSyncSummary { .none }
    func pullNoteBody(noteId: String) async throws -> BodyFetchSummary {
        BodyFetchSummary(updates: 0, baselines: 0, stopped: false)
    }
}

@MainActor
private func host(
    _ vault: TasksTestVault, _ group: TemporaryGroup, filler: (any VaultFilling)? = nil
) -> WidgetActionHost {
    WidgetActionHost(
        vaultId: "vault-test",
        tasks: vault.tasks,
        filler: filler,
        outbox: WidgetOutbox(group.store),
        executor: CoreExecutor(label: "widget-action-replay-tests"),
        now: { Date().addingTimeInterval(60) }
    )
}

@MainActor
@Suite("Widget action replay")
struct WidgetActionReplayTests {
    @Test("complete writes through the core with the tap's clock, and the same action again changes nothing")
    func completeOnce() throws {
        let vault = try TasksTestVault()
        let id = try vault.task("Call", project: vault.project(), due: "2026-01-14")
        let tap = action(.completeTask, id)

        let first = try WidgetActionReplay.replay(tap, on: vault.tasks)
        let completedAt = try vault.tasks.get(id: id)?.completedAt
        let second = try WidgetActionReplay.replay(tap, on: vault.tasks)

        guard case let .applied(change) = first else { Issue.record("not applied: \(first)"); return }
        #expect(change.changed.map(\.taskId) == [id])
        #expect(second == .dropped(.alreadyThere))
        #expect(try vault.tasks.get(id: id)?.isDone == true)
        #expect(completedAt != nil)
        #expect(try vault.tasks.get(id: id)?.completedAt == completedAt)
    }

    @Test("a repeating task replayed twice gets one next occurrence")
    func repeatingOnce() throws {
        let vault = try TasksTestVault()
        let project = try vault.project()
        let id = try vault.task("Water plants", project: project, due: "2026-01-14")
        _ = try vault.tasks.setRepeat(id: id, rule: daily, repeatFrom: nil)
        let tap = action(.completeTask, id)

        _ = try WidgetActionReplay.replay(tap, on: vault.tasks)
        _ = try WidgetActionReplay.replay(tap, on: vault.tasks)

        let series = try vault.tasks.tree().compactMap { try vault.tasks.get(id: $0.id) }
            .filter { $0.title == "Water plants" }
        #expect(series.count == 2)
        #expect(series.filter(\.isDone).map(\.id) == [id])
        #expect(series.first { !$0.isDone }?.dueDate == "2026-01-15")
    }

    @Test("reopen reopens a done task and leaves an open one alone")
    func reopen() throws {
        let vault = try TasksTestVault()
        let id = try vault.task("Call", project: vault.project())
        #expect(try WidgetActionReplay.replay(action(.reopenTask, id), on: vault.tasks) == .dropped(.alreadyThere))
        _ = try vault.tasks.complete(id: id, localNow: localNow)

        let outcome = try WidgetActionReplay.replay(action(.reopenTask, id), on: vault.tasks)

        guard case .applied = outcome else { Issue.record("not applied: \(outcome)"); return }
        #expect(try vault.tasks.get(id: id)?.isDone == false)
    }

    @Test("P1: a task completed and reopened since a complete tap is dropped and stays open")
    func changedSinceCompleteTap() throws {
        let vault = try TasksTestVault()
        let id = try vault.task("Call", project: vault.project())
        let tap = action(.completeTask, id, at: -1)
        _ = try vault.tasks.complete(id: id, localNow: localNow)
        _ = try vault.tasks.uncomplete(id: id)

        let outcome = try WidgetActionReplay.replay(tap, on: vault.tasks)

        #expect(outcome == .dropped(.changedSinceTap))
        #expect(try vault.tasks.get(id: id)?.isDone == false)
    }

    @Test("a task completed since a reopen tap is dropped and stays done; an older completion reopens")
    func changedSinceReopenTap() throws {
        let vault = try TasksTestVault()
        let project = try vault.project()
        let later = try vault.task("Call", project: project)
        let earlier = try vault.task("Draft", project: project)
        _ = try vault.tasks.complete(id: earlier, localNow: localNow)
        let reopenLater = action(.reopenTask, later, at: -1)
        let reopenEarlier = action(.reopenTask, earlier)
        _ = try vault.tasks.complete(id: later, localNow: localNow)
        _ = try vault.tasks.setTitle(id: earlier, title: "Draft v2")

        #expect(try WidgetActionReplay.replay(reopenLater, on: vault.tasks) == .dropped(.changedSinceTap))
        #expect(try vault.tasks.get(id: later)?.isDone == true)
        guard case .applied = try WidgetActionReplay.replay(reopenEarlier, on: vault.tasks) else {
            Issue.record("an edit after the tap is not a completion after it")
            return
        }
    }

    @Test("a task deleted since the tap is dropped and stays deleted")
    func deleted() throws {
        let vault = try TasksTestVault()
        let id = try vault.task("Call", project: vault.project())
        _ = try vault.tasks.delete(id: id, promoteSubtasks: false)

        #expect(try WidgetActionReplay.replay(action(.completeTask, id), on: vault.tasks) == .dropped(.missing))
        #expect(try WidgetActionReplay.replay(action(.reopenTask, id), on: vault.tasks) == .dropped(.missing))
        #expect(try vault.tasks.get(id: id) == nil)
    }

    @Test("a task that gained an open subtask since the tap is not completed, nor is its subtask")
    func gainedOpenSubtask() throws {
        let vault = try TasksTestVault()
        let project = try vault.project()
        let parent = try vault.task("Plan trip", project: project)
        let child = try vault.task("Book flight", project: project, parent: parent)

        let outcome = try WidgetActionReplay.replay(action(.completeTask, parent), on: vault.tasks)

        #expect(outcome == .dropped(.openSubtasks))
        #expect(try vault.tasks.get(id: parent)?.isDone == false)
        #expect(try vault.tasks.get(id: child)?.isDone == false)
    }

    @Test("check, uncheck, check applies the last tap once and empties the outbox")
    func hostOrder() async throws {
        let vault = try TasksTestVault()
        let id = try vault.task("Call", project: vault.project())
        let group = try TemporaryGroup()
        let outbox = WidgetOutbox(group.store)
        try outbox.append(action(.completeTask, id, at: 0))
        try outbox.append(action(.reopenTask, id, at: 0.1))
        try outbox.append(action(.completeTask, id, at: 0.2))

        let drained = await host(vault, group).open()

        #expect(drained == .init(applied: 1, removed: 3))
        #expect(try vault.tasks.get(id: id)?.isDone == true)
        #expect(outbox.pending().isEmpty)
    }

    @Test("check then uncheck leaves the task open and writes nothing")
    func checkUncheck() async throws {
        let vault = try TasksTestVault()
        let id = try vault.task("Call", project: vault.project())
        let group = try TemporaryGroup()
        let outbox = WidgetOutbox(group.store)
        try outbox.append(action(.completeTask, id, at: 0))
        try outbox.append(action(.reopenTask, id, at: 0.1))
        let modifiedAt = try vault.tasks.get(id: id)?.modifiedAt

        let drained = await host(vault, group).open()

        #expect(drained == .init(applied: 0, removed: 2))
        #expect(try vault.tasks.get(id: id)?.modifiedAt == modifiedAt)
        #expect(outbox.pending().isEmpty)
    }

    @Test("nothing applies before the first pull; then a change the pull brought drops the tap")
    func drainAfterFirstPull() async throws {
        let vault = try TasksTestVault()
        let id = try vault.task("Call", project: vault.project())
        let group = try TemporaryGroup()
        let outbox = WidgetOutbox(group.store)
        try outbox.append(action(.completeTask, id, at: -1))
        // Another device completed and reopened the task after the tap.
        let passes = ScriptedPasses {
            _ = try vault.tasks.complete(id: id, localNow: localNow)
            _ = try vault.tasks.uncomplete(id: id)
        }
        let host = host(vault, group, filler: passes)

        let early = await host.drain()
        #expect(early == .init())
        #expect(outbox.pending().count == 1)

        let drained = await host.open()

        #expect(passes.passes == 1)
        #expect(drained == .init(applied: 0, removed: 1))
        #expect(try vault.tasks.get(id: id)?.isDone == false)
        #expect(outbox.pending().isEmpty)
    }

    @Test("a drain that only dropped an action still asks for a snapshot write")
    func droppedRequestsWrite() async throws {
        let vault = try TasksTestVault()
        let id = try vault.task("Call", project: vault.project())
        let group = try TemporaryGroup()
        let host = host(vault, group)
        var writes = 0
        host.requestWrite = { writes += 1 }
        await host.open()
        #expect(writes == 0)
        _ = try vault.tasks.delete(id: id, promoteSubtasks: false)
        try WidgetOutbox(group.store).append(action(.completeTask, id))

        let drained = await host.apply()

        #expect(drained == .init(applied: 0, removed: 1))
        #expect(writes == 1)
    }

    @Test("an applied action is sent by the host's own sync pass, with no Tasks screen")
    func appliedIsPushed() async throws {
        let vault = try TasksTestVault()
        let id = try vault.task("Call", project: vault.project())
        let group = try TemporaryGroup()
        try WidgetOutbox(group.store).append(action(.completeTask, id))
        let passes = ScriptedPasses()
        let host = host(vault, group, filler: passes)

        let drained = await host.open()
        await host.pushing?.value

        #expect(drained.applied == 1)
        #expect(passes.passes == 2)
    }

    @Test("an action applied before the app stopped is dropped on the next run, not applied again")
    func appliedBeforeStop() async throws {
        let vault = try TasksTestVault()
        let id = try vault.task("Call", project: vault.project())
        let group = try TemporaryGroup()
        let tap = action(.completeTask, id)
        try WidgetOutbox(group.store).append(tap)
        _ = try WidgetActionReplay.replay(tap, on: vault.tasks)
        let completedAt = try vault.tasks.get(id: id)?.completedAt

        let drained = await host(vault, group).open()

        #expect(drained == .init(applied: 0, removed: 1))
        #expect(try vault.tasks.get(id: id)?.completedAt == completedAt)
        #expect(WidgetOutbox(group.store).pending().isEmpty)
    }

    @Test("a failing core call keeps every action of its task; other tasks still apply")
    func failureKeepsAction() async throws {
        let vault = try TasksTestVault()
        let project = try vault.project()
        let broken = try vault.task("Call", project: project)
        let other = try vault.task("Draft", project: project)
        let group = try TemporaryGroup()
        let outbox = WidgetOutbox(group.store)
        let earlier = action(.reopenTask, broken, at: 0)
        try outbox.append(earlier)
        // The core refuses a malformed local clock.
        let failing = action(.completeTask, broken, at: 1, localNow: "not a time")
        try outbox.append(failing)
        try outbox.append(action(.completeTask, other, at: 2))

        let drained = await host(vault, group).open()

        #expect(drained == .init(applied: 1, removed: 1))
        #expect(try vault.tasks.get(id: other)?.isDone == true)
        #expect(try vault.tasks.get(id: broken)?.isDone == false)
        #expect(outbox.pending().map(\.id) == [earlier.id, failing.id])
    }

    @Test("the host leaves another vault's actions alone and drops one older than seven days")
    func otherVaultAndExpired() async throws {
        let vault = try TasksTestVault()
        let project = try vault.project()
        let mine = try vault.task("Call", project: project)
        let old = try vault.task("Old", project: project)
        let group = try TemporaryGroup()
        let outbox = WidgetOutbox(group.store)
        let foreign = action(.completeTask, mine, vaultId: "vault-other")
        try outbox.append(foreign)
        try outbox.append(action(.completeTask, old, at: -8 * 24 * 3600))

        let drained = await host(vault, group).open()

        #expect(drained == .init(applied: 0, removed: 1))
        #expect(try vault.tasks.get(id: mine)?.isDone == false)
        #expect(try vault.tasks.get(id: old)?.isDone == false)
        #expect(outbox.pending().map(\.id) == [foreign.id])
    }
}
