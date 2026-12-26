import Foundation
import MemryCore

// #4935. Where a widget checkbox's action is applied when
// `ToggleTaskIntent.perform()` runs in this process, which its `.main` target
// makes it do on iOS 26.5 and 27 alike (#4933): through the shell's host when
// the shell holds the vault, so the Tasks page refreshes; otherwise through
// the last vault opened headlessly (#4934), which is replayed, exported to
// `tasks.json` and let go. With no vault to open, or one whose first sync has
// not completed, the action waits in the outbox for the next foreground. The
// system cancels `perform()` 30 s after the tap (#4933), so the route returns
// at its deadline; an action whose drain had started still applies, and the
// rest stay pending. The widget already draws the tap from the patched file.

/// A vault opened for widget actions while the shell holds none, kept until
/// ``end()``.
@MainActor
protocol WidgetActionSession: Sendable {
    /// The vault's action host, over the session's handle.
    var host: WidgetActionHost { get }
    /// Rewrites `tasks.json` from the vault.
    func export() async
    /// Lets the vault go. It stays open while the shell holds it.
    func end()
}

@MainActor
struct WidgetActionRoute {
    /// From the start of `perform()`. A cold launch takes 3 to 6 s before it
    /// on the simulator (#4933), so the system's 30 s from the tap is not
    /// reached.
    static let deadline = Duration.seconds(12)

    /// The open vault's host, nil when the shell holds no vault.
    let shell: @MainActor () -> WidgetActionHost?
    /// The headless open, nil when there is no vault to open.
    let session: @MainActor () async -> (any WidgetActionSession)?
    let sleep: @Sendable (Duration) async throws -> Void

    static let live = WidgetActionRoute(
        shell: { WidgetActionHost.current },
        session: { await HeadlessWidgetActions.open() },
        sleep: { try await Task.sleep(for: $0) }
    )

    /// Applies the pending actions, or returns at the deadline.
    ///
    /// - Returns: whether the work ended before the deadline.
    @discardableResult
    func run() async -> Bool {
        let work = Task { await apply() }
        let ended = await Self.first(work, deadline: Self.deadline, sleep: sleep)
        if !ended {
            work.cancel()
            Log.storage.notice("a widget action reached its deadline, it waits in the outbox unless its drain started")
        }
        return ended
    }

    /// The headless path pulls first, as the shell's open does, so a tap is
    /// checked against what other devices changed since. Cancelled at the
    /// deadline before its drain, it applies nothing and lets the vault go. A
    /// drain under way at the deadline still applies, and the export follows:
    /// a repeating task's next occurrence reaches the widget only through it.
    private func apply() async {
        if let host = shell() {
            await host.applyWhenOpen()
            return
        }
        guard let session = await session() else {
            Log.storage.info("no vault to apply a widget action to, it waits in the outbox")
            return
        }
        guard !Task.isCancelled else { return session.end() }
        let host = session.host
        let drained = await host.open()
        if drained.removed > 0 {
            if Task.isCancelled { Log.storage.notice("a widget action was applied late, past its deadline") }
            await session.export()
        }
        // The pass sending the write started in the drain; it runs on after
        // `perform()` returns and holds the vault until it ends.
        Task {
            await host.pushing?.value
            session.end()
        }
    }

    /// Whether `work` ends before `deadline` passes.
    private static func first(
        _ work: Task<Void, Never>, deadline: Duration, sleep: @escaping @Sendable (Duration) async throws -> Void
    ) async -> Bool {
        let once = Once()
        let timer = Task {
            do { try await sleep(deadline) } catch { return }
            once.finish(false)
        }
        let ended = await withCheckedContinuation { (done: CheckedContinuation<Bool, Never>) in
            if let ended = once.ended { return done.resume(returning: ended) }
            once.continuation = done
            Task {
                await work.value
                once.finish(true)
            }
        }
        timer.cancel()
        return ended
    }

    /// Resumes the race's continuation once, for whichever side ends first.
    @MainActor
    private final class Once {
        private(set) var ended: Bool?
        var continuation: CheckedContinuation<Bool, Never>?
        func finish(_ ended: Bool) {
            guard self.ended == nil else { return }
            self.ended = ended
            continuation?.resume(returning: ended)
            continuation = nil
        }
    }
}

/// The last vault, opened with no shell for one widget action.
@MainActor
struct HeadlessWidgetActions: WidgetActionSession {
    let host: WidgetActionHost
    private let vault: Vault
    private let secureStore: any SecureStore
    private let files: WidgetSnapshotStore
    /// The store's generation before the vault opened. A clear since then
    /// (sign-out, revocation, vault switch) means the snapshot no longer
    /// describes this vault, so nothing is written over it.
    private let generation: UInt64
    private let executor: CoreExecutor
    private let exporters: [any WidgetSnapshotExporter]
    private let release: @MainActor () -> Void

    static func open() async -> HeadlessWidgetActions? {
        let generation = WidgetSnapshotStore.shared.generation
        guard let opened = await AppComposition.shared.startup.backgroundVault() else { return nil }
        return await open(
            opened.vault, filler: opened.filler, secureStore: opened.secureStore, generation: generation,
            release: opened.end
        )
    }

    /// Nil, with the vault let go, while its first sync has not completed: a
    /// tap is checked against a synced vault, so it waits for the shell's
    /// open, which runs that sync first.
    static func open(
        _ vault: Vault,
        filler: (any VaultFilling)?,
        secureStore: any SecureStore,
        generation: UInt64,
        release: @escaping @MainActor () -> Void,
        files: WidgetSnapshotStore = .shared,
        executor: CoreExecutor = .shared,
        exporters: [any WidgetSnapshotExporter] = [TasksWidgetExporter()]
    ) async -> HeadlessWidgetActions? {
        if let filler {
            do {
                guard try await filler.isFirstSyncComplete() else {
                    Log.storage.info("the vault's first sync has not completed, it is not opened in the background")
                    release()
                    return nil
                }
            } catch {
                Log.sync.error("the first sync state was not read", .code(ErrorMapping.userFacing(error).code))
                release()
                return nil
            }
        }
        do {
            let host = try WidgetActionHost(
                vaultId: vault.id(),
                tasks: vault.tasks(store: secureStore),
                filler: filler,
                outbox: WidgetOutbox(files),
                executor: executor,
                hold: .application(named: "widget-action")
            )
            return HeadlessWidgetActions(
                host: host, vault: vault, secureStore: secureStore, files: files, generation: generation,
                executor: executor, exporters: exporters, release: release
            )
        } catch {
            Log.storage.error("the widget outbox has no host", .code(ErrorMapping.userFacing(error).code))
            release()
            return nil
        }
    }

    func export() async {
        guard files.generation == generation else {
            Log.storage.notice("the widget snapshot was cleared since the vault opened, nothing is written")
            return
        }
        let exportExecutor = executor === CoreExecutor.shared ? CoreExecutor.background : executor
        await WidgetSnapshotWriter(
            vault: vault, secureStore: secureStore, exporters: exporters, files: files, executor: exportExecutor
        ).write()
    }

    func end() { release() }
}
