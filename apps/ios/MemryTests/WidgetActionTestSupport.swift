import Foundation
import MemryCore
import os

@testable import Memry

// #4932. What the widget action tests share: a tap, a host over a test vault,
// and a sync pass that runs what other devices changed.

let tapLocalNow = "2026-01-14T09:00:00"

func widgetTap(
    _ kind: WidgetAction.Kind,
    _ taskId: String,
    vaultId: String = "vault-test",
    at seconds: TimeInterval = 0,
    localNow: String = tapLocalNow
) -> WidgetAction {
    WidgetAction(
        vaultId: vaultId, createdAt: tapClock().addingTimeInterval(seconds), kind: kind,
        taskId: taskId, localNow: localNow
    )
}

/// Now, in whole milliseconds as an outbox file keeps it. The core stamps
/// `modifiedAt` and `completedAt` from the system clock, so taps are real time.
func tapClock() -> Date {
    Date(timeIntervalSince1970: (Date().timeIntervalSince1970 * 1000).rounded(.down) / 1000)
}

/// A sync pass that runs `pull` (what other devices changed) and counts.
final class ScriptedPasses: VaultFilling, @unchecked Sendable {
    private(set) var passes = 0
    private let pull: () throws -> Void
    private let firstSyncComplete: Bool

    init(firstSyncComplete: Bool = true, pull: @escaping () throws -> Void = {}) {
        self.firstSyncComplete = firstSyncComplete
        self.pull = pull
    }

    func syncNow() async throws -> SyncPassSummary {
        passes += 1
        try pull()
        return SyncPassSummary(pulled: 0, deleted: 0, bodies: 0, pushed: 0, rejected: 0, pending: 0)
    }

    func isFirstSyncComplete() async throws -> Bool { firstSyncComplete }
    func firstSync(
        progress: @escaping @MainActor @Sendable (SyncProgress) -> Void
    ) async throws -> FirstSyncSummary { .none }
    func pullNoteBody(noteId: String) async throws -> BodyFetchSummary {
        BodyFetchSummary(updates: 0, baselines: 0, stopped: false)
    }
}

@MainActor
func actionHost(
    _ vault: TasksTestVault,
    _ group: TemporaryGroup,
    filler: (any VaultFilling)? = nil,
    executor: CoreExecutor = CoreExecutor(label: "widget-action-replay-tests"),
    hold: ExchangeHold = .none,
    now: @escaping @Sendable () -> Date = { Date().addingTimeInterval(60) }
) -> WidgetActionHost {
    WidgetActionHost(
        vaultId: "vault-test",
        tasks: vault.tasks,
        filler: filler,
        outbox: WidgetOutbox(group.store),
        executor: executor,
        hold: hold,
        now: now
    )
}

/// Holds `executor`'s queue until the returned closure runs.
func block(_ executor: CoreExecutor) async -> @Sendable () -> Void {
    let gate = DispatchSemaphore(value: 0)
    await withCheckedContinuation { (entered: CheckedContinuation<Void, Never>) in
        Task.detached { try? await executor.run { entered.resume(); gate.wait() } }
    }
    return { gate.signal() }
}

/// Holds whoever waits until ``release()``; later waiters pass at once.
@MainActor
final class WidgetTestGate {
    private var released = false
    private var waiters: [CheckedContinuation<Void, Never>] = []

    func wait() async {
        guard !released else { return }
        await withCheckedContinuation { waiters.append($0) }
    }

    func release() {
        released = true
        waiters.forEach { $0.resume() }
        waiters = []
    }
}

/// A sync pass that waits for `gate`, then counts.
final class GatedPasses: VaultFilling, @unchecked Sendable {
    let gate: WidgetTestGate
    /// Released when the first pass starts.
    let entered = WidgetTestGate()
    private let count = OSAllocatedUnfairLock(initialState: 0)
    var passes: Int { count.withLock { $0 } }

    init(gate: WidgetTestGate) {
        self.gate = gate
    }

    func syncNow() async throws -> SyncPassSummary {
        await entered.release()
        await gate.wait()
        count.withLock { $0 += 1 }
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
