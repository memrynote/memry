import Foundation
import MemryCore
import Testing

@testable import Memry

// #4932. Replaying widget actions on a real vault through the real core: the
// write is the Tasks page's own, an action applied twice completes once, a
// task gone or changed since the tap gets a defined answer, and the host
// applies the outbox in order, for the open vault only, keeping what failed.

private let localNow = "2026-01-14T09:00:00"

private func action(
    _ kind: WidgetAction.Kind,
    _ taskId: String,
    vaultId: String = "vault-test",
    at seconds: TimeInterval = 0,
    localNow: String = localNow
) -> WidgetAction {
    WidgetAction(
        vaultId: vaultId, createdAt: TasksTestVault.referenceNow.addingTimeInterval(seconds), kind: kind,
        taskId: taskId, localNow: localNow
    )
}

private let daily = RepeatRule(
    frequency: "daily", interval: 1, daysOfWeek: nil, monthlyType: nil, dayOfMonth: nil, weekOfMonth: nil,
    dayOfWeekForMonth: nil, endType: "never", endDate: nil, endCount: nil, completedCount: 0, createdAt: nil
)

@MainActor
private func host(_ vault: TasksTestVault, _ group: TemporaryGroup) -> WidgetActionHost {
    WidgetActionHost(
        vaultId: "vault-test",
        tasks: vault.tasks,
        outbox: WidgetOutbox(group.store),
        executor: CoreExecutor(label: "widget-action-replay-tests"),
        now: { TasksTestVault.referenceNow.addingTimeInterval(60) }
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

    @Test("the host applies check, uncheck, check in order and empties the outbox")
    func hostOrder() async throws {
        let vault = try TasksTestVault()
        let id = try vault.task("Call", project: vault.project())
        let group = try TemporaryGroup()
        let outbox = WidgetOutbox(group.store)
        try outbox.append(action(.completeTask, id, at: 0))
        try outbox.append(action(.reopenTask, id, at: 0.1))
        try outbox.append(action(.completeTask, id, at: 0.2))

        let changed = await host(vault, group).drain()

        #expect(changed == 3)
        #expect(try vault.tasks.get(id: id)?.isDone == true)
        #expect(outbox.pending().isEmpty)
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

        let changed = await host(vault, group).drain()

        #expect(changed == 0)
        #expect(try vault.tasks.get(id: id)?.completedAt == completedAt)
        #expect(WidgetOutbox(group.store).pending().isEmpty)
    }

    @Test("a failing core call keeps its action and holds that task's later ones; other tasks still apply")
    func failureKeepsAction() async throws {
        let vault = try TasksTestVault()
        let project = try vault.project()
        let broken = try vault.task("Call", project: project)
        let other = try vault.task("Draft", project: project)
        let group = try TemporaryGroup()
        let outbox = WidgetOutbox(group.store)
        // The core refuses a malformed local clock.
        let failing = action(.completeTask, broken, at: 0, localNow: "not a time")
        try outbox.append(failing)
        let later = action(.reopenTask, broken, at: 1)
        try outbox.append(later)
        try outbox.append(action(.completeTask, other, at: 2))

        let changed = await host(vault, group).drain()

        #expect(changed == 1)
        #expect(try vault.tasks.get(id: other)?.isDone == true)
        #expect(try vault.tasks.get(id: broken)?.isDone == false)
        #expect(outbox.pending().map(\.id) == [failing.id, later.id])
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

        let changed = await host(vault, group).drain()

        #expect(changed == 0)
        #expect(try vault.tasks.get(id: mine)?.isDone == false)
        #expect(try vault.tasks.get(id: old)?.isDone == false)
        #expect(outbox.pending() == [foreign])
    }
}
