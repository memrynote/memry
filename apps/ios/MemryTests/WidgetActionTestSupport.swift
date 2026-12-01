import Foundation
import MemryCore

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
func actionHost(
    _ vault: TasksTestVault,
    _ group: TemporaryGroup,
    filler: (any VaultFilling)? = nil,
    executor: CoreExecutor = CoreExecutor(label: "widget-action-replay-tests")
) -> WidgetActionHost {
    WidgetActionHost(
        vaultId: "vault-test",
        tasks: vault.tasks,
        filler: filler,
        outbox: WidgetOutbox(group.store),
        executor: executor,
        now: { Date().addingTimeInterval(60) }
    )
}
