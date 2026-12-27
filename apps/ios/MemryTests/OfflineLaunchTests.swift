import Foundation
import MemryCore
import Synchronization
import Testing
import UIKit

@testable import Memry

// #5524. The offline launch, split out of `VaultSelectionTests.swift` at its
// length ceiling by #4934. Its fixtures (`ScriptedOpener`, `isolatedSnapshot`,
// `summary`) stay there.

/// A registry that answers what it is told, and can be told again: the
/// network coming back between two reads.
private final class SwitchableRegistry: VaultRegistry, @unchecked Sendable {
    private let answer: Mutex<Result<[VaultSummary], any Error>>

    init(_ answer: Result<[VaultSummary], any Error>) {
        self.answer = Mutex(answer)
    }

    func answer(_ next: Result<[VaultSummary], any Error>) {
        answer.withLock { $0 = next }
    }

    func vaults() async throws -> [VaultSummary] { try answer.withLock { $0 }.get() }

    /// Stands in for `CoreVaultRegistry` opening a sealed name with the
    /// master key.
    func named(_ row: VaultSummary) -> VaultSummary {
        var named = row
        if row.encryptedName == "sealed-personal" { named.name = "Personal" }
        return named
    }
}

private let offline = ApiError.Transport(source: .Offline)

/// #5524. A relaunch with no network opens the vault this device already holds.
@MainActor
@Suite("#5524 offline launch")
struct OfflineLaunchTests {
    private let personal = VaultSummary(
        id: "b", name: "Personal", encryptedName: "sealed-personal", nameNonce: "nonce"
    )

    @Test("an offline relaunch opens the last vault, named, with a notice over it")
    func offlineRelaunchOpensTheLastVault() async throws {
        let suite = "offline-launch-\(UUID().uuidString)"
        let registry = SwitchableRegistry(.success([summary("a", "Work"), personal]))
        let first = VaultSelectionViewModel(
            registry: registry,
            opener: SharedVaultOpener(inner: ScriptedOpener()),
            snapshot: LaunchSnapshot(defaults: try #require(UserDefaults(suiteName: suite)))
        )
        await first.load()
        await first.open(personal)

        // The relaunch: a fresh snapshot over the same defaults, no network.
        registry.answer(.failure(offline))
        let opener = ScriptedOpener()
        let relaunch = VaultSelectionViewModel(
            registry: registry,
            opener: SharedVaultOpener(inner: opener),
            snapshot: LaunchSnapshot(defaults: try #require(UserDefaults(suiteName: suite)))
        )
        await relaunch.load()

        #expect(opener.openedVaultIds == ["b"])
        #expect(relaunch.vault != nil)
        guard case let .opened(opened) = relaunch.phase else {
            Issue.record("an offline relaunch rendered as \(relaunch.phase)")
            return
        }
        #expect(opened.id == "b")
        #expect(VaultLabel(opened) == .named("Personal"))
        #expect(relaunch.registryNotice?.code == ErrorMapping.userFacing(offline).code)
        #expect(relaunch.registryNotice?.recourse == .retryLater)

        // The network comes back: the notice goes, the vault stays.
        registry.answer(.success([summary("a", "Work"), personal]))
        await relaunch.registryReachable()
        #expect(relaunch.registryNotice == nil)
        #expect(relaunch.phase == .opened(opened))
        #expect(relaunch.isSwitchable)
    }

    @Test("the snapshot keeps the sealed name, never the opened one")
    func theSnapshotHoldsNoPlaintextName() throws {
        let suite = "offline-launch-\(UUID().uuidString)"
        let defaults = try #require(UserDefaults(suiteName: suite))
        LaunchSnapshot(defaults: defaults).vaultOpened(personal)
        let stored = try #require(defaults.data(forKey: "launchSnapshot.v1"))
        #expect(String(bytes: stored, encoding: .utf8)?.contains("Personal") == false)
        let reread = LaunchSnapshot(defaults: defaults).lastVaultSummary
        #expect(reread?.encryptedName == "sealed-personal")
        #expect(reread?.name == nil)
    }

    @Test("offline with no vault on this device asks for a connection, and opens nothing")
    func offlineWithNoVaultAsksForAConnection() async {
        let opener = ScriptedOpener()
        let selection = VaultSelectionViewModel(
            registry: SwitchableRegistry(.failure(offline)),
            opener: SharedVaultOpener(inner: opener),
            snapshot: isolatedSnapshot()
        )
        await selection.load()
        #expect(selection.phase == .offline)
        #expect(selection.vault == nil)
        #expect(selection.registryNotice == nil)
        #expect(opener.openedVaultIds.isEmpty)
    }

    private func relaunch(
        _ registry: any VaultRegistry,
        snapshot: LaunchSnapshot = isolatedSnapshot(),
        opener: ScriptedOpener = ScriptedOpener()
    ) -> VaultSelectionViewModel {
        snapshot.vaultOpened(personal)
        return VaultSelectionViewModel(registry: registry, opener: SharedVaultOpener(inner: opener), snapshot: snapshot)
    }

    @Test("only a network or server fault opens the vault; a refusal keeps its own screen")
    func onlyTransportAndServerFaultsFallBack() async {
        let faults: [any Error] = [
            offline,
            ApiError.Transport(source: .Timeout(elapsedMs: 30_000)),
            ApiError.Transport(source: .Failed(what: "x")),
            ApiError.Status(status: 503, code: nil, message: "x"),
            ApiError.Status(status: 408, code: nil, message: "x"),
            ApiError.RateLimited(retryAfterS: 60, message: "x")
        ]
        for fault in faults {
            let opener = ScriptedOpener()
            let selection = relaunch(SwitchableRegistry(.failure(fault)), opener: opener)
            await selection.load()
            #expect(opener.openedVaultIds == ["b"], "\(ErrorMapping.userFacing(fault).code)")
            #expect(selection.registryNotice != nil)
        }
        let refusals: [any Error] = [
            ApiError.Unauthorized(code: "x", message: "x"),
            ApiError.DeviceRevoked(message: "x"),
            ApiError.DeviceLimitReached(message: "x"),
            ApiError.UpgradeRequired(minVersion: "9", message: "x"),
            ApiError.Transport(source: .Tls(what: "x"))
        ]
        for refusal in refusals {
            let opener = ScriptedOpener()
            let selection = relaunch(SwitchableRegistry(.failure(refusal)), opener: opener)
            await selection.load()
            let code = ErrorMapping.userFacing(refusal).code
            #expect(selection.phase == .unreadable(ErrorMapping.userFacing(refusal)), "\(code)")
            #expect(opener.openedVaultIds.isEmpty, "\(code)")
            #expect(selection.vault == nil)
        }
    }

    @Test("Try again while the server is still away keeps the vault and updates the notice")
    func retryWhileStillAway() async {
        let registry = SwitchableRegistry(.failure(offline))
        let selection = relaunch(registry)
        await selection.load()
        registry.answer(.failure(ApiError.Status(status: 503, code: nil, message: "x")))
        await selection.registryReachable()
        #expect(selection.registryNotice?.code == "api.statusServerFault")
        #expect(selection.phase == .opened(VaultSummary(
            id: "b", name: "Personal", encryptedName: "sealed-personal", nameNonce: "nonce"
        )))
        registry.answer(.success([personal]))
        await selection.registryReachable()
        #expect(selection.registryNotice == nil)
    }

    @Test("reconnecting prunes the snapshot and refreshes the vault's name")
    func reconnectReconciles() async {
        let snapshot = isolatedSnapshot()
        snapshot.vaultOpened(VaultSummary(id: "gone", name: nil))
        snapshot.setStack("k", Data([1]))
        let registry = SwitchableRegistry(.failure(offline))
        let selection = relaunch(registry, snapshot: snapshot)
        await selection.load()

        let renamed = VaultSummary(id: "b", name: "Renamed", encryptedName: "sealed-2", nameNonce: "n2")
        registry.answer(.success([summary("a", "Work"), renamed]))
        await selection.registryReachable()

        #expect(selection.phase == .opened(renamed))
        #expect(snapshot.lastVaultSummary?.encryptedName == "sealed-2")
        snapshot.vaultOpened(VaultSummary(id: "gone", name: nil))
        #expect(snapshot.stack("k") == nil)
    }

    @Test("reconnecting to an account that no longer lists the open vault shows the list flow")
    func reconnectAfterTheVaultWasRemoved() async {
        let registry = SwitchableRegistry(.failure(offline))
        let opener = ScriptedOpener()
        let selection = relaunch(registry, opener: opener)
        await selection.load()

        registry.answer(.success([summary("a", "Work")]))
        await selection.registryReachable()

        #expect(selection.phase == .opened(summary("a", "Work")))
        #expect(selection.registryNotice == nil)
        #expect(opener.openedVaultIds == ["b", "a"])
        #expect(selection.removedVault?.summary.id == "b")

        selection.dismissRemovedVaultNotice()
        #expect(selection.removedVault == nil)
    }

    @Test("an open vault the account no longer lists takes its widget snapshot with it")
    func aRemovedVaultClearsTheWidgetSnapshot() async throws {
        let group = try TemporaryGroup()
        let registry = SwitchableRegistry(.failure(offline))
        let selection = relaunch(registry)
        selection.widgetSnapshots = group.store
        await selection.load()
        try group.store.write(sampleMeta(vaultId: "b"))
        let started = group.store.generation

        registry.answer(.success([summary("a", "Work")]))
        await selection.registryReachable()

        #expect(selection.phase == .opened(summary("a", "Work")))
        #expect(!FileManager.default.fileExists(atPath: group.folder.path))
        #expect(group.store.generation != started, "a run started under the removed vault could still land")
    }

    @Test("reconnecting keeps the widget snapshot of a vault the account still lists")
    func reconnectingKeepsTheWidgetSnapshot() async throws {
        let group = try TemporaryGroup()
        let registry = SwitchableRegistry(.failure(offline))
        let selection = relaunch(registry)
        selection.widgetSnapshots = group.store
        await selection.load()
        try group.store.write(sampleMeta(vaultId: "b"))

        registry.answer(.success([personal]))
        await selection.registryReachable()

        #expect(group.store.read(WidgetMeta.self).value == sampleMeta(vaultId: "b"))
    }

    @Test("a refusal during a re-read keeps the vault and the offline notice")
    func aRefusalDuringAReRead() async {
        let registry = SwitchableRegistry(.failure(offline))
        let selection = relaunch(registry)
        await selection.load()
        let notice = selection.registryNotice
        for refusal: any Error in [
            ApiError.Unauthorized(code: "x", message: "x"),
            ApiError.UpgradeRequired(minVersion: "9", message: "x"),
            ApiError.Transport(source: .Tls(what: "x"))
        ] {
            registry.answer(.failure(refusal))
            await selection.registryReachable()
            #expect(selection.registryNotice == notice, "\(ErrorMapping.userFacing(refusal).code)")
            #expect(selection.vault != nil)
        }
    }

    @Test("a vault that joins the account during the re-read starts syncing")
    func aVaultThatAttachesGetsAFiller() async {
        let attached = Mutex(false)
        let mint = CountingMint()
        let snapshot = isolatedSnapshot()
        snapshot.vaultOpened(personal)
        let registry = SwitchableRegistry(.failure(offline))
        let selection = VaultSelectionViewModel(
            registry: registry, opener: SharedVaultOpener(inner: ScriptedOpener()), mint: mint, snapshot: snapshot,
            syncable: { _ in attached.withLock { $0 } }
        )
        await selection.load()
        #expect(selection.filler == nil)

        attached.withLock { $0 = true }
        registry.answer(.success([personal]))
        await selection.registryReachable()
        #expect(selection.filler != nil)
        #expect(mint.minted.withLock { $0 } == 1)
    }

    @Test("a trigger while a re-read is out waits for it instead of reading again")
    func reReadsCoalesce() async {
        let registry = GatedRegistry()
        let selection = relaunch(registry)
        let launch = Task { await selection.load() }
        await registry.nextCall()
        registry.release(.failure(offline))
        await launch.value

        let first = Task { await selection.registryReachable() }
        await registry.nextCall()
        #expect(selection.isRecheckingRegistry)
        await selection.registryReachable()
        #expect(registry.pending == 1)
        registry.release(.success([personal]))
        await first.value
        #expect(!selection.isRecheckingRegistry)
        #expect(selection.registryNotice == nil)
    }

    @Test(
        "the foreground and a sync pass that got through re-read the registry",
        .timeLimit(.minutes(1)),
        arguments: [UIApplication.didBecomeActiveNotification, Notification.Name.vaultSyncPassSucceeded]
    )
    func triggersReRead(_ trigger: Notification.Name) async throws {
        let registry = GatedRegistry()
        let selection = relaunch(registry)
        let launch = Task { await selection.load() }
        await registry.nextCall()
        registry.release(.failure(offline))
        await launch.value

        let center = NotificationCenter()
        let watch = Task { await selection.watchRegistryTriggers(center) }
        // The watch subscribes on its own task; post until it hears one.
        while registry.pending == 0 {
            center.post(name: trigger, object: nil)
            try await Task.sleep(for: .milliseconds(10))
        }
        registry.release(.success([personal]))
        while selection.registryNotice != nil { await Task.yield() }
        watch.cancel()
        await watch.value
        #expect(selection.phase == .opened(personal))
    }

    /// Reloading from an opened vault swaps the view to the list, whose `.task`
    /// loads again. Two loads meant two reads and two opens per reload.
    @Test("a load while one is out reads and opens nothing more")
    func loadsDoNotOverlap() async {
        let registry = GatedRegistry()
        let opener = ScriptedOpener()
        let gated = VaultSelectionViewModel(
            registry: registry, opener: SharedVaultOpener(inner: opener), snapshot: isolatedSnapshot()
        )
        let first = Task { await gated.load() }
        await registry.nextCall()
        await gated.load()
        #expect(registry.pending == 1)
        registry.release(.success([personal]))
        await first.value
        #expect(opener.openedVaultIds == ["b"])
        #expect(gated.phase == .opened(personal))
    }

    /// The ABA: a read started for one screen must not touch the screen a
    /// reload put in its place, even one that looks the same afterwards.
    @Test("a stale read does not clear the notice of a screen that replaced it")
    func aStaleReadIsDropped() async {
        let registry = GatedRegistry()
        let opener = ScriptedOpener()
        let selection = relaunch(registry, opener: opener)
        let launch = Task { await selection.load() }
        await registry.nextCall()
        registry.release(.failure(offline))
        await launch.value
        #expect(selection.registryNotice != nil)

        let stale = Task { await selection.registryReachable() }
        await registry.nextCall()
        let reload = Task { await selection.load() }
        registry.release(.success([personal]))
        await stale.value

        #expect(selection.phase == .loading)
        #expect(selection.registryNotice != nil)

        await registry.nextCall()
        registry.release(.failure(offline))
        await reload.value
        #expect(selection.registryNotice != nil)
        #expect(opener.openedVaultIds == ["b", "b"])
    }

    @Test("#8099: offline relaunch suppresses duplicate first-sync outage notice and retries once registry recovers")
    func offlineRelaunchSuppressesCollidingFirstSyncOutageAndRetriesOnReconnect() async throws {
        let attached = Mutex(false)
        let filler = SwitchableFirstSyncFiller(answer: .failure(SyncError.Api(source: .Transport(source: .Offline))))
        let mint = FixedFirstSyncMint(made: filler)
        let snapshot = isolatedSnapshot()
        snapshot.vaultOpened(personal)
        let registry = SwitchableRegistry(.failure(offline))
        let selection = VaultSelectionViewModel(
            registry: registry,
            opener: SharedVaultOpener(inner: ScriptedOpener()),
            mint: mint,
            snapshot: snapshot,
            syncable: { _ in attached.withLock { $0 } }
        )

        // Step 1: local vault opens offline before attachment, then attaches via Try again.
        await selection.load()
        #expect(selection.filler == nil)
        attached.withLock { $0 = true }
        registry.answer(.success([personal]))
        await selection.registryReachable()
        #expect(selection.registryNotice == nil)
        #expect(selection.filler != nil)

        // Step 2: app terminates before firstSync finishes and relaunches offline.
        registry.answer(.failure(offline))
        let relaunch = VaultSelectionViewModel(
            registry: registry,
            opener: SharedVaultOpener(inner: ScriptedOpener()),
            mint: mint,
            snapshot: snapshot,
            syncable: { _ in attached.withLock { $0 } }
        )
        await relaunch.load()
        #expect(relaunch.vault != nil)
        let notice = try #require(relaunch.registryNotice)
        let registryOutage = VaultFillViewModel.isTransientOutage(notice)
        #expect(registryOutage)
        let relaunchFiller = try #require(relaunch.filler)

        // First sync fails offline while RegistryNotice already explains the outage:
        // only RegistryNotice is shown (no competing "Continue setting up" banner).
        let fill = VaultFillViewModel(filler: relaunchFiller, registryOutage: registryOutage)
        await fill.begin()
        #expect(filler.attempts == 1)
        guard case let .failed(fillError) = fill.phase else {
            Issue.record("expected offline first sync failure, got \(fill.phase)")
            return
        }
        #expect(fillError.code == "transport.offline")
        #expect(fill.banner == .none)

        // Still failing with 503 on Try again keeps the single RegistryNotice and does not spam firstSync.
        registry.answer(.failure(ApiError.Status(status: 503, code: nil, message: "down")))
        await relaunch.registryReachable()
        let stillOutage = relaunch.registryNotice.map(VaultFillViewModel.isTransientOutage) ?? false
        #expect(stillOutage)
        await fill.setRegistryOutage(stillOutage)
        #expect(fill.banner == .none)
        #expect(filler.attempts == 1)

        // Connectivity returns and the single Try again succeeds: RegistryNotice clears
        // and VaultFillViewModel automatically resumes firstSync to completion.
        registry.answer(.success([personal]))
        filler.answer(.success(.applied(1)))
        await relaunch.registryReachable()
        #expect(relaunch.registryNotice == nil)
        await fill.setRegistryOutage(false)
        #expect(filler.attempts == 2)
        #expect(fill.phase == .filled)
        #expect(fill.banner == .none)
    }

    @Test("#8099: non-outage first-sync failure stays visible during a registry outage and does not auto-retry")
    func nonOutageFirstSyncFailureRemainsVisibleDuringRegistryOutage() async {
        let filler = SwitchableFirstSyncFiller(answer: .failure(SyncError.Locked))
        let fill = VaultFillViewModel(filler: filler, registryOutage: true)

        await fill.begin()
        guard case let .failure(shown) = fill.banner else {
            Issue.record("distinct non-outage failure was hidden during registry outage")
            return
        }
        #expect(shown.code == ErrorMapping.locked.code)
        #expect(filler.attempts == 1)

        // Clearing the registry outage must not auto-retry a non-outage failure.
        await fill.setRegistryOutage(false)
        #expect(filler.attempts == 1)
        #expect(fill.banner == .failure(shown))
    }

    @Test("#8099: outage clearing while firstSync is in flight auto-retries a stale transient failure once")
    func outageClearingMidFillRetriesTransientFailureOnce() async throws {
        let filler = GatedFirstSyncFiller()
        let fill = VaultFillViewModel(filler: filler, registryOutage: true)

        let started = Task { await fill.begin() }
        await filler.waitForAttempt(1)
        // Connectivity returns and RegistryNotice clears before the stale offline firstSync returns.
        await fill.setRegistryOutage(false)
        filler.release(.failure(SyncError.Api(source: .Transport(source: .Offline))))

        // Stale transient failure auto-retries once and finishes cleanly.
        await filler.waitForAttempt(2)
        filler.release(.success(.applied(2)))
        await started.value

        #expect(filler.attempts == 2)
        #expect(fill.phase == .filled)
        #expect(fill.banner == .none)
    }

    @Test("#8099: outage clearing while firstSync is in flight does not auto-retry a non-outage failure")
    func outageClearingMidFillDoesNotRetryNonOutageFailure() async throws {
        let filler = GatedFirstSyncFiller()
        let fill = VaultFillViewModel(filler: filler, registryOutage: true)

        let started = Task { await fill.begin() }
        await filler.waitForAttempt(1)
        await fill.setRegistryOutage(false)
        filler.release(.failure(SyncError.Locked))
        await started.value

        #expect(filler.attempts == 1)
        guard case let .failure(shown) = fill.banner else {
            Issue.record("expected non-outage failure banner after mid-fill clear")
            return
        }
        #expect(shown.code == ErrorMapping.locked.code)
    }
}

/// A registry whose reads wait to be answered, one at a time in the order
/// they started, so a test decides which read ends when.
private final class GatedRegistry: VaultRegistry, @unchecked Sendable {
    private let waiting = Mutex<[CheckedContinuation<Result<[VaultSummary], any Error>, Never>]>([])
    private let arrivals: AsyncStream<Void>
    private let arrive: AsyncStream<Void>.Continuation
    private var arrivalIterator: AsyncStream<Void>.AsyncIterator

    init() {
        (arrivals, arrive) = AsyncStream.makeStream(of: Void.self)
        arrivalIterator = arrivals.makeAsyncIterator()
    }

    func vaults() async throws -> [VaultSummary] {
        let answer = await withCheckedContinuation { continuation in
            waiting.withLock { $0.append(continuation) }
            arrive.yield()
        }
        return try answer.get()
    }

    var pending: Int { waiting.withLock { $0.count } }

    /// Returns once a read is waiting.
    func nextCall() async { _ = await arrivalIterator.next() }

    func release(_ answer: Result<[VaultSummary], any Error>) {
        waiting.withLock { $0.removeFirst() }.resume(returning: answer)
    }
}

private final class CountingMint: VaultFillerMinting, @unchecked Sendable {
    let minted = Mutex(0)

    func filler(for vault: Vault, named name: String) async throws -> any VaultFilling {
        minted.withLock { $0 += 1 }
        return IdleFiller()
    }
}

private final class IdleFiller: VaultFilling, @unchecked Sendable {
    func isFirstSyncComplete() async throws -> Bool { true }
    func firstSync(
        progress: @escaping @MainActor @Sendable (SyncProgress) -> Void
    ) async throws -> FirstSyncSummary { .none }
    func pullNoteBody(noteId: String) async throws -> BodyFetchSummary {
        BodyFetchSummary(updates: 0, baselines: 0, stopped: false)
    }
}

private final class FixedFirstSyncMint: VaultFillerMinting, @unchecked Sendable {
    let made: any VaultFilling
    init(made: any VaultFilling) { self.made = made }
    func filler(for vault: Vault, named name: String) async throws -> any VaultFilling { made }
}

private final class SwitchableFirstSyncFiller: VaultFilling, @unchecked Sendable {
    private let state: Mutex<(answer: Result<FirstSyncSummary, any Error>, attempts: Int)>

    init(answer: Result<FirstSyncSummary, any Error>) {
        state = Mutex((answer, 0))
    }

    var attempts: Int { state.withLock { $0.attempts } }

    func answer(_ next: Result<FirstSyncSummary, any Error>) {
        state.withLock { $0.answer = next }
    }

    func isFirstSyncComplete() async throws -> Bool { false }

    func firstSync(
        progress: @escaping @MainActor @Sendable (SyncProgress) -> Void
    ) async throws -> FirstSyncSummary {
        let current = state.withLock { value -> Result<FirstSyncSummary, any Error> in
            value.attempts += 1
            return value.answer
        }
        return try current.get()
    }

    func pullNoteBody(noteId: String) async throws -> BodyFetchSummary {
        BodyFetchSummary(updates: 0, baselines: 0, stopped: false)
    }
}

private final class GatedFirstSyncFiller: VaultFilling, @unchecked Sendable {
    private let state = Mutex<(attempts: Int, waiting: CheckedContinuation<Result<FirstSyncSummary, any Error>, Never>?)>((0, nil))

    var attempts: Int { state.withLock { $0.attempts } }

    func waitForAttempt(_ expected: Int) async {
        for _ in 0..<200 {
            let ready = state.withLock { $0.attempts >= expected && $0.waiting != nil }
            if ready { return }
            try? await Task.sleep(for: .milliseconds(10))
        }
    }

    func release(_ result: Result<FirstSyncSummary, any Error>) {
        state.withLock { current -> CheckedContinuation<Result<FirstSyncSummary, any Error>, Never>? in
            let next = current.waiting
            current.waiting = nil
            return next
        }?.resume(returning: result)
    }

    func isFirstSyncComplete() async throws -> Bool { false }

    func firstSync(
        progress: @escaping @MainActor @Sendable (SyncProgress) -> Void
    ) async throws -> FirstSyncSummary {
        let result = await withCheckedContinuation { continuation in
            state.withLock { current in
                current.attempts += 1
                current.waiting = continuation
            }
        }
        return try result.get()
    }

    func pullNoteBody(noteId: String) async throws -> BodyFetchSummary {
        BodyFetchSummary(updates: 0, baselines: 0, stopped: false)
    }
}
